import http from 'node:http';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentApi } from '../src/api.js';
import { RunProgress, RunStatusBadge } from '../src/blocks/RunProgress.js';
import { RunQuestions } from '../src/blocks/RunQuestions.js';
import type { RunView } from '../src/types.js';

const servers: http.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

function makeRun(patch: Partial<RunView> = {}): RunView {
  return {
    id: '00000000-0000-0000-0000-000000000001',
    status: 'needs_input',
    progress: { percent: 25, text: 'Уточните детали задачи' },
    logs: ['Шаг 1: первичный разбор'],
    output: null,
    error: null,
    questions: [
      { id: 'dates', question: 'В какой период произошло событие?', hint: 'Для архива погоды' },
      { id: 'voltage', question: 'Напряжение питания?', options: ['12 В', '24 В'] },
    ],
    questionPrompt: 'Ответьте на 2 вопроса, чтобы сузить расследование',
    createdAt: '2026-12-07T00:00:00Z',
    updatedAt: '2026-12-07T00:01:00Z',
    ...patch,
  };
}

describe('@office/office-ui: поддержка needs_input и уточняющих вопросов', () => {
  it('RunStatusBadge отображает статус needs_input как «ждёт ответа», не ломая остальные статусы', () => {
    expect(renderToStaticMarkup(createElement(RunStatusBadge, { status: 'needs_input' }))).toContain('ждёт ответа');
    expect(renderToStaticMarkup(createElement(RunStatusBadge, { status: 'running' }))).toContain('выполняется');
    expect(renderToStaticMarkup(createElement(RunStatusBadge, { status: 'done' }))).toContain('готово');
  });

  it('RunProgress показывает текст ожидания для needs_input без серого фильтра ошибки', () => {
    const html = renderToStaticMarkup(createElement(RunProgress, { run: makeRun({ progress: { percent: 25, text: '' } }) }));
    expect(html).toContain('Ожидает уточнений');
    expect(html).not.toContain('grayscale');
  });

  it('RunQuestions отрисовывает вопросы, варианты ответов и кнопку «Продолжить с тем, что есть»', () => {
    const html = renderToStaticMarkup(
      createElement(RunQuestions, {
        questions: makeRun().questions!,
        prompt: makeRun().questionPrompt,
        onSubmit: () => undefined,
        onSkip: () => undefined,
      }),
    );
    expect(html).toContain('Ответьте на 2 вопроса, чтобы сузить расследование');
    expect(html).toContain('В какой период произошло событие?');
    expect(html).toContain('Для архива погоды');
    expect(html).toContain('12 В');
    expect(html).toContain('24 В');
    expect(html).toContain('Отправить ответы');
    expect(html).toContain('Продолжить с тем, что есть');
  });

  it('RunQuestions скрывает кнопку пропуска, если среди вопросов есть обязательный', () => {
    const html = renderToStaticMarkup(
      createElement(RunQuestions, {
        questions: [{ id: 'q1', question: 'Координаты?', required: true }],
        onSubmit: () => undefined,
        onSkip: () => undefined,
      }),
    );
    expect(html).toContain('Отправить ответы');
    expect(html).not.toContain('Продолжить с тем, что есть');
  });

  it('AgentApi.replyRun отправляет JSON и multipart на POST /runs/:id/reply', async () => {
    const received: Array<{ url: string; contentType: string; body: string }> = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received.push({
          url: req.url ?? '',
          contentType: req.headers['content-type'] ?? '',
          body: Buffer.concat(chunks).toString('utf8'),
        });
        res.writeHead(202, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ runId: 'r1', status: 'running' }));
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;

    const api = new AgentApi(`http://127.0.0.1:${port}/`);
    await api.replyRun('run-123', { answers: { dates: '12 октября' }, comment: 'утро' });
    expect(received[0]!.url).toBe('/runs/run-123/reply');
    expect(received[0]!.contentType).toContain('application/json');
    expect(JSON.parse(received[0]!.body)).toEqual({
      answers: { dates: '12 октября' },
      skipped: false,
      comment: 'утро',
    });

    const file = new File(['снимок'], 'photo.txt', { type: 'text/plain' });
    await api.replyRun('run-123', { answers: { dates: '12 октября' }, files: [file] });
    expect(received[1]!.contentType).toContain('multipart/form-data');
    expect(received[1]!.body).toContain('photo.txt');
  });
});
