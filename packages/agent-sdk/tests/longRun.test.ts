import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type AgentManifest,
  PollJobError,
  PollJobTimeoutError,
  type RunningAgent,
  startAgent,
  validateManifest,
} from '../src/index.js';
import { createPollJob } from '../src/pollJob.js';

const tempDirs: string[] = [];
const agents: RunningAgent[] = [];

afterEach(async () => {
  while (agents.length > 0) {
    await agents.pop()!.close();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('longRun: schema, pollJob и продление по heartbeat', () => {
  it('допускает limits.runTimeoutSec до 14400 секунд в схеме манифеста', () => {
    const manifest: AgentManifest = {
      schemaVersion: 1,
      slug: 'long-agent',
      name: 'Долгий агент',
      description: 'Тест лимита 4 часа',
      input: { type: 'object', properties: { q: { type: 'string' } } },
      output: { type: 'object', properties: { answer: { type: 'string' } } },
      limits: { runTimeoutSec: 14400 },
    };
    expect(validateManifest(manifest)).toEqual([]);
  });

  it('pollJob проходит start -> pending -> done и обрабатывает ошибку и таймаут', async () => {
    let heartbeats = 0;
    const progressCalls: number[] = [];
    const pollJob = createPollJob({
      signal: new AbortController().signal,
      redact: (s) => s.replaceAll('SECRET_KEY', '***'),
      onHeartbeat: () => {
        heartbeats += 1;
      },
    });

    const res = await pollJob<string>({
      intervalMs: 25,
      start: async () => 'job-42',
      onProgress: (info) => progressCalls.push(info.attempt),
      check: async (jobId, _sig, attempt) => {
        expect(jobId).toBe('job-42');
        if (attempt < 3) return { status: 'pending', progressPercent: attempt * 30 };
        return { status: 'done', result: 'ok-42' };
      },
    });

    expect(res).toBe('ok-42');
    expect(progressCalls).toEqual([1, 2]);
    expect(heartbeats).toBeGreaterThanOrEqual(4);

    await expect(
      pollJob({
        intervalMs: 20,
        check: async () => ({ status: 'failed', error: 'bad SECRET_KEY' }),
      }),
    ).rejects.toThrowError(new PollJobError('Задача job завершилась ошибкой: bad ***'));

    await expect(
      pollJob({
        intervalMs: 30,
        timeoutMs: 70,
        check: async () => ({ status: 'pending' }),
      }),
    ).rejects.toBeInstanceOf(PollJobTimeoutError);
  });

  it('продлевает runTimeoutSec=1 по активности pollJob/progress (~1.4 с без обрыва)', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'sdk-longrun-'));
    tempDirs.push(dataDir);
    const manifest: AgentManifest = {
      schemaVersion: 1,
      slug: 'heartbeat-agent',
      name: 'Heartbeat',
      description: 'Тест продления активного прогона',
      input: { type: 'object', properties: {} },
      output: { type: 'object', properties: { result: { type: 'string' } } },
      limits: { runTimeoutSec: 1 },
    };

    const running = await startAgent(
      async (_input, ctx) => {
        const value = await ctx.tools.pollJob<string>({
          intervalMs: 350,
          check: async (_id, _sig, attempt) => {
            ctx.progress(attempt * 20, `тик ${attempt}`);
            return attempt >= 5 ? { status: 'done', result: 'survived-1.4s' } : { status: 'pending' };
          },
        });
        return { result: value };
      },
      { port: 0, host: '127.0.0.1', dataDir, manifest },
    );
    agents.push(running);

    const created = await fetch(`${running.url}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: {} }),
    }).then((r) => r.json() as Promise<{ runId: string; id?: string }>);
    const runId = created.runId ?? created.id!;

    let status = 'running';
    let output: Record<string, unknown> | null = null;
    for (let i = 0; i < 40 && status === 'running'; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      const rec = await fetch(`${running.url}/runs/${runId}`).then(
        (r) => r.json() as Promise<{ status: string; output: Record<string, unknown> | null }>,
      );
      status = rec.status;
      output = rec.output;
    }

    expect(status).toBe('done');
    expect(output).toEqual({ result: 'survived-1.4s' });
  });
});
