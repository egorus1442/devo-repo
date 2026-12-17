import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startAgent } from '../src/index.js';

describe('Telegram internal drain/activate endpoints', () => {
  const savedEnv = { ...process.env };
  const savedCwd = process.cwd();
  let tempDir: string | null = null;
  let closeAgent: (() => Promise<void>) | null = null;

  afterEach(async () => {
    await closeAgent?.();
    closeAgent = null;
    process.chdir(savedCwd);
    vi.restoreAllMocks();
    process.env = { ...savedEnv };
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it('stops getUpdates on /internal/drain, keeps /health alive, resumes on /internal/activate, and blocks external channel', async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'sdk-tg-drain-'));
    process.env.TELEGRAM_BOT_TOKEN = '123456:ABC-DEF_test_token';
    process.env.TELEGRAM_ALLOWED_USERS = '1001';
    process.env.OFFICE_AGENT_KIND = 'release';
    process.env.OFFICE_DATA_DIR = tempDir;
    process.env.DATA_DIR = tempDir;
    process.env.PORT = '0';

    const realFetch = globalThis.fetch;
    let getUpdatesCalls = 0;
    let activePolls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('api.telegram.org')) {
        return realFetch(input, init);
      }
      if (url.includes('/getUpdates')) {
        getUpdatesCalls += 1;
        activePolls += 1;
        return await new Promise<Response>((_resolve, reject) => {
          const onAbort = () => {
            activePolls -= 1;
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          };
          if (init?.signal?.aborted) {
            onAbort();
            return;
          }
          init?.signal?.addEventListener('abort', onAbort, { once: true });
        });
      }
      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const manifestPath = path.join(tempDir, 'agent.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: 1,
        slug: 'drain-test',
        name: 'Тестовый агент',
        description: 'Проверка drain/activate',
        input: {
          type: 'object',
          properties: { query: { type: 'string', title: 'Запрос' } },
          required: ['query'],
        },
        output: { type: 'object', properties: {} },
      }),
    );
    process.chdir(tempDir);

    const agent = await startAgent({
      port: 0,
      host: '127.0.0.1',
      dataDir: tempDir,
      handler: async () => ({ summary: 'ok' }),
      run: async () => ({ summary: 'ok' }),
    } as never);
    closeAgent = agent.close;

    await vi.waitFor(() => {
      expect(getUpdatesCalls).toBe(1);
      expect(activePolls).toBe(1);
    });

    const forbidden = await realFetch(`${agent.url}/internal/drain`, {
      method: 'POST',
      headers: { 'x-office-channel': 'telegram' },
    });
    expect(forbidden.status).toBe(403);
    expect(activePolls).toBe(1);

    const drainRes = await realFetch(`${agent.url}/internal/drain`, { method: 'POST' });
    expect(drainRes.status).toBe(200);
    expect(await drainRes.json()).toEqual({ ok: true, telegramPolling: false });
    expect(activePolls).toBe(0);

    await new Promise((r) => setTimeout(r, 40));
    expect(getUpdatesCalls).toBe(1);

    const healthRes = await realFetch(`${agent.url}/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ ok: true });

    const activateRes = await realFetch(`${agent.url}/internal/activate`, { method: 'POST' });
    expect(activateRes.status).toBe(200);
    expect(await activateRes.json()).toEqual({ ok: true, telegramPolling: true });

    await vi.waitFor(() => {
      expect(getUpdatesCalls).toBe(2);
      expect(activePolls).toBe(1);
    });
  });
});
