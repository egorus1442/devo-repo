import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { RunningAgent } from '../src/types.js';
import { startTestAgent, waitRun } from './helpers.js';

let agent: RunningAgent & { dataDir: string };
afterEach(async () => {
  await agent?.close();
});

async function post(fields: Record<string, string>, file?: { field: string; name: string; data: string }, headers = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  if (file) form.append(file.field, new Blob([file.data]), file.name);
  return fetch(`${agent.url}/runs`, { method: 'POST', body: form, headers });
}

describe('HTTP-сервер агента', () => {
  it('health и manifest', async () => {
    agent = await startTestAgent(async () => ({}));
    expect(await (await fetch(`${agent.url}/health`)).json()).toEqual({ ok: true });
    const manifest = (await (await fetch(`${agent.url}/manifest`)).json()) as { slug: string };
    expect(manifest.slug).toBe('test-agent');
  });

  it('прогон: multipart с файлом, прогресс, логи, пользователь, output и скачивание файла', async () => {
    agent = await startTestAgent(async (input, ctx) => {
      ctx.progress(30, 'читаю');
      ctx.log('строка лога');
      const text = await ctx.files.readText(input.file);
      const out = await ctx.files.write('out.txt', `${input.text}:${text}:${ctx.user.name}:${input.count + 1}`);
      return { result: text, out };
    });
    const res = await post({ text: 'T', count: '4' }, { field: 'file', name: 'in.txt', data: 'содержимое' }, {
      'x-office-user': encodeURIComponent(JSON.stringify({ id: 'u1', name: 'Анна' })),
    });
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };

    const run = await waitRun(agent.url, runId);
    expect(run.status).toBe('done');
    expect(run.output).toEqual({ result: 'содержимое', out: 'out.txt' });
    expect(run.logs).toContain('строка лога');
    expect(run.input).toEqual({ text: 'T', count: 4, file: 'in.txt' });
    expect(run.progress.percent).toBe(100);
    expect(run.files).toEqual(expect.arrayContaining(['out.txt', 'output.json']));

    const file = await fetch(`${agent.url}/runs/${runId}/files/out.txt`);
    expect(await file.text()).toBe('T:содержимое:Анна:5');
    expect(file.headers.get('content-disposition')).toContain('attachment');

    const runJson = JSON.parse(
      (await import('node:fs')).readFileSync(path.join(agent.dataDir, 'runs', runId, 'run.json'), 'utf8'),
    ) as { status: string };
    expect(runJson.status).toBe('done');
  });

  it('абсолютный путь к файлу в output превращается в имя файла', async () => {
    agent = await startTestAgent(async (_input, ctx) => {
      await ctx.files.write('a.txt', 'x');
      return { out: path.join(ctx.runId ? agent.dataDir : '', 'runs', ctx.runId, 'output', 'a.txt') };
    });
    const { runId } = (await (await post({ text: 'T' })).json()) as { runId: string };
    expect((await waitRun(agent.url, runId)).output).toEqual({ out: 'a.txt' });
  });

  it('ошибка handler → failed с текстом ошибки', async () => {
    agent = await startTestAgent(async () => {
      throw new Error('сломалось');
    });
    const { runId } = (await (await post({ text: 'T' })).json()) as { runId: string };
    const run = await waitRun(agent.url, runId);
    expect(run.status).toBe('failed');
    expect(run.error).toBe('сломалось');
  });

  it('таймаут из limits.runTimeoutSec', async () => {
    agent = await startTestAgent(() => new Promise(() => undefined), { limits: { runTimeoutSec: 1 } });
    const { runId } = (await (await post({ text: 'T' })).json()) as { runId: string };
    const run = await waitRun(agent.url, runId);
    expect(run.status).toBe('failed');
    expect(run.error).toContain('Превышено время');
  });

  it('400 без обязательного поля, прогон не остаётся в истории', async () => {
    agent = await startTestAgent(async () => ({}));
    const res = await post({ count: '1' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('text');
    expect(await (await fetch(`${agent.url}/runs`)).json()).toEqual([]);
  });

  it('GET /runs отдаёт не больше 50 последних, новые первыми', async () => {
    agent = await startTestAgent(async () => ({}));
    const ids: string[] = [];
    for (let i = 0; i < 52; i++) ids.push(((await (await post({ text: String(i) })).json()) as { runId: string }).runId);
    await waitRun(agent.url, ids[51]!);
    const list = (await (await fetch(`${agent.url}/runs`)).json()) as Array<{ id: string }>;
    expect(list).toHaveLength(50);
    expect(list[0]!.id).toBe(ids[51]);
  });

  it('JSON-тело тоже принимается; X-Office-User строкой', async () => {
    agent = await startTestAgent(async (input, ctx) => ({ result: `${input.text}/${ctx.user.id}` }));
    const res = await fetch(`${agent.url}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-office-user': 'ivan' },
      body: JSON.stringify({ text: 'hi' }),
    });
    const { runId } = (await res.json()) as { runId: string };
    expect((await waitRun(agent.url, runId)).output).toEqual({ result: 'hi/ivan' });
  });

  it('404 для неизвестного прогона и защита от выхода из каталога', async () => {
    agent = await startTestAgent(async () => ({}));
    expect((await fetch(`${agent.url}/runs/nope`)).status).toBe(404);
    const { runId } = (await (await post({ text: 'T' })).json()) as { runId: string };
    await waitRun(agent.url, runId);
    // ../run.json сводится к basename и не находится в output/: run.json недоступен.
    expect((await fetch(`${agent.url}/runs/${runId}/files/..%2Frun.json`)).status).toBe(404);
    expect((await fetch(`${agent.url}/runs/${runId}/files/missing.txt`)).status).toBe(404);
  });

  it('раздаёт статику ui/dist по /ui/', async () => {
    agent = await startTestAgent(async () => ({}));
    const uiDir = path.join(agent.dataDir, 'ui');
    mkdirSync(uiDir, { recursive: true });
    writeFileSync(path.join(uiDir, 'index.html'), '<h1>UI</h1>');
    expect(await (await fetch(`${agent.url}/ui/`)).text()).toBe('<h1>UI</h1>');
    expect((await fetch(`${agent.url}/ui/../etc/passwd`)).status).not.toBe(200);
    expect((await fetch(`${agent.url}/ui/missing.js`)).status).toBe(404);
  });

  it('секреты: только объявленные в манифесте', async () => {
    agent = await startTestAgent(async (_i, ctx) => ({
      result: (() => {
        try {
          ctx.secrets.get('OTHER');
          return 'bad';
        } catch (e) {
          return (e as Error).message;
        }
      })(),
    }));
    const { runId } = (await (await post({ text: 'T' })).json()) as { runId: string };
    expect(((await waitRun(agent.url, runId)).output as { result: string }).result).toContain('не объявлен');
  });
});
