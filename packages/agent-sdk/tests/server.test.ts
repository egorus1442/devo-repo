import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startAgent } from '../src/server.js';
import type { RunningAgent } from '../src/types.js';
import { baseManifest, startTestAgent, waitRun } from './helpers.js';

let agent: RunningAgent & { dataDir: string };
afterEach(async () => {
  await agent?.close();
  delete process.env.MY_KEY;
});

async function post(fields: Record<string, string>, file?: { field: string; name: string; data: string }, headers = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  if (file) form.append(file.field, new Blob([file.data]), file.name);
  return fetch(`${agent.url}/runs`, { method: 'POST', body: form, headers });
}

async function waitStatus(url: string, id: string, statuses: string[]): Promise<any> {
  for (let i = 0; i < 150; i++) {
    const run = (await (await fetch(`${url}/runs/${id}`)).json()) as { status: string };
    if (statuses.includes(run.status)) return run;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`прогон не перешёл в одно из состояний: ${statuses.join(', ')}`);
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

    const inlineFile = await fetch(`${agent.url}/runs/${runId}/files/out.txt?inline=1`);
    expect(await inlineFile.text()).toBe('T:содержимое:Анна:5');
    expect(inlineFile.headers.get('content-disposition')).toContain('inline');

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

  it('ошибка handler → failed с текстом ошибки и маскированием секретов', async () => {
    process.env.MY_KEY = 'secret-token-value-123';
    agent = await startTestAgent(async (_input, ctx) => {
      const secret = ctx.secrets.get('MY_KEY');
      throw new Error(`сломалось на ключе ${secret}`);
    });
    const { runId } = (await (await post({ text: 'T' })).json()) as { runId: string };
    const run = await waitRun(agent.url, runId);
    expect(run.status).toBe('failed');
    expect(run.error).toContain('сломалось на ключе [скрыто]');
    expect(run.error).not.toContain('secret-token-value-123');
  });

  it('таймаут из limits.runTimeoutSec', async () => {
    agent = await startTestAgent(() => new Promise(() => undefined), { limits: { runTimeoutSec: 1 } });
    const { runId } = (await (await post({ text: 'T' })).json()) as { runId: string };
    const run = await waitRun(agent.url, runId);
    expect(run.status).toBe('failed');
    expect(run.error).toContain('Превышено время');
  });

  it('пауза needs_input и продолжение через POST /runs/:id/reply (включая вложение и паузу таймера)', async () => {
    agent = await startTestAgent(
      async (input, ctx) => {
        ctx.progress(20, 'Анализирую вводные');
        const reply = await ctx.askQuestions(
          [
            { id: 'dates', question: 'Окно дат?', options: ['Октябрь', 'Ноябрь'], required: true },
            { id: 'extra', question: 'Доп. детали?' },
          ],
          { prompt: 'Уточните 2 детали перед расчётом' },
        );
        const note = reply.files?.[0] ? await ctx.files.readText(reply.files[0]) : '';
        return {
          result: `${input.text}|${reply.answers.dates}|${reply.skipped}|${note}`,
        };
      },
      { limits: { runTimeoutSec: 1 } },
    );

    const { runId } = (await (await post({ text: 'Запрос' })).json()) as { runId: string };
    const paused = await waitStatus(agent.url, runId, ['needs_input']);
    expect(paused.status).toBe('needs_input');
    expect(paused.questionPrompt).toBe('Уточните 2 детали перед расчётом');
    expect(paused.questions).toHaveLength(2);
    expect(paused.questions[0].id).toBe('dates');

    // Ожидание ответа пользователя дольше runTimeoutSec (1 с) не должно ронять прогон по таймауту.
    await new Promise((r) => setTimeout(r, 1150));
    const stillWaiting = (await (await fetch(`${agent.url}/runs/${runId}`)).json()) as { status: string };
    expect(stillWaiting.status).toBe('needs_input');

    // Обязательный вопрос без skipped → 400.
    const badReply = await fetch(`${agent.url}/runs/${runId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: { extra: 'только необязательное' } }),
    });
    expect(badReply.status).toBe(400);

    // Multipart с ответами и дополнительным файлом.
    const replyForm = new FormData();
    replyForm.append('answers', JSON.stringify({ dates: 'Октябрь' }));
    replyForm.append('photo', new Blob(['доп-снимок']), 'note.txt');
    const okReply = await fetch(`${agent.url}/runs/${runId}/reply`, {
      method: 'POST',
      body: replyForm,
    });
    expect(okReply.status).toBe(202);

    const finished = await waitRun(agent.url, runId);
    expect(finished.status).toBe('done');
    expect(finished.output).toEqual({ result: 'Запрос|Октябрь|false|доп-снимок' });
    expect(finished.answers).toEqual({ dates: 'Октябрь' });
    expect(finished.questions).toEqual([]);

    // Повторный reply завершённого прогона → 409.
    const conflict = await fetch(`${agent.url}/runs/${runId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: {} }),
    });
    expect(conflict.status).toBe(409);
  });

  it('кнопка «Продолжить с тем, что есть» (skipped: true) и продолжение после перезапуска агента', async () => {
    agent = await startTestAgent(async (input, ctx) => {
      const reply = await ctx.askQuestions([{ id: 'q1', question: 'Маркировка узла?', required: true }]);
      return { result: reply.skipped ? `${input.text}:без уточнений` : `${input.text}:${reply.answers.q1}` };
    });

    // 1. Пропуск вопросов в живом прогоне.
    const { runId: skippedId } = (await (await post({ text: 'А' })).json()) as { runId: string };
    await waitStatus(agent.url, skippedId, ['needs_input']);
    const skipRes = await fetch(`${agent.url}/runs/${skippedId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: {}, skipped: true }),
    });
    expect(skipRes.status).toBe(202);
    expect((await waitRun(agent.url, skippedId)).output).toEqual({ result: 'А:без уточнений' });

    // 2. Продолжение прогона в needs_input после перезапуска сервера на том же dataDir.
    const { runId: restartId } = (await (await post({ text: 'Б' })).json()) as { runId: string };
    await waitStatus(agent.url, restartId, ['needs_input']);
    const savedDataDir = agent.dataDir;
    await agent.close();

    const restarted = await startAgent(
      async (input, ctx) => {
        const reply = await ctx.askQuestions([{ id: 'q1', question: 'Маркировка узла?', required: true }]);
        return { result: `${input.text}:${reply.answers.q1}` };
      },
      { port: 0, host: '127.0.0.1', dataDir: savedDataDir, manifest: baseManifest, uiDir: path.join(savedDataDir, 'ui') },
    );
    agent = Object.assign(restarted, { dataDir: savedDataDir });

    const restoredRun = (await (await fetch(`${agent.url}/runs/${restartId}`)).json()) as { status: string };
    expect(restoredRun.status).toBe('needs_input');

    const resumeRes = await fetch(`${agent.url}/runs/${restartId}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: { q1: 'МК-42' } }),
    });
    expect(resumeRes.status).toBe(202);
    expect((await waitRun(agent.url, restartId)).output).toEqual({ result: 'Б:МК-42' });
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
