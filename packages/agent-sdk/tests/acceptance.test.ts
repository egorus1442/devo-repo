import http from 'node:http';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runAcceptance } from '../src/cli/acceptance.js';
import { startAgent } from '../src/server.js';
import type { AgentDefinition, AgentHandler } from '../src/types.js';
import { baseManifest } from './helpers.js';

function definition(handler: AgentHandler): AgentDefinition {
  return { handler, start: (opts) => startAgent(handler, opts) };
}

function makeAgentDir(example: { case: object; input?: Record<string, string>; expected?: Record<string, string>; manifest?: object }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'office-acc-'));
  writeFileSync(path.join(dir, 'agent.json'), JSON.stringify(example.manifest ?? baseManifest));
  const ex = path.join(dir, 'requirements', 'examples', '01-case');
  mkdirSync(path.join(ex, 'input'), { recursive: true });
  mkdirSync(path.join(ex, 'expected'), { recursive: true });
  writeFileSync(path.join(ex, 'case.json'), JSON.stringify(example.case));
  for (const [n, d] of Object.entries(example.input ?? {})) writeFileSync(path.join(ex, 'input', n), d);
  for (const [n, d] of Object.entries(example.expected ?? {})) writeFileSync(path.join(ex, 'expected', n), d);
  return dir;
}

const echo = definition(async (input, ctx) => {
  const text = input.file ? await ctx.files.readText(input.file) : '';
  return { result: `${input.text}${text}`, out: await ctx.files.write('out.txt', `${input.text}${text}\n`) };
});

const servers: http.Server[] = [];
afterEach(() => {
  servers.splice(0).forEach((s) => s.close());
  delete process.env.OFFICE_LLM_URL;
  delete process.env.OFFICE_AGENT_TOKEN;
});

async function mockLlm(verdicts: boolean[], bodies: string[] = []): Promise<number> {
  let i = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (body += chunk));
    req.on('end', () => {
      bodies.push(body);
      const pass = verdicts[Math.min(i++, verdicts.length - 1)];
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ pass, reason: 'потому что' }) } }] }));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return (server.address() as { port: number }).port;
}

describe('runAcceptance', () => {
  it('fields: файл из input/ уходит в файловое поле, значения из input.json — в поля', async () => {
    const dir = makeAgentDir({
      case: { compare: 'fields', fields: ['result'] },
      input: { 'input.json': '{"text":"A-"}', 'n.txt': 'файл' },
      expected: { 'output.json': '{"result":"A-файл"}' },
    });
    const report = await runAcceptance(dir, echo);
    expect(report).toEqual({ passed: true, cases: [{ id: '01-case', passed: true, reason: expect.any(String) }] });
  });

  it('fields: файлы из массива в input.json уходят в поле-массив файлов, а не в одиночное файловое поле', async () => {
    const manifest = {
      ...baseManifest,
      input: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          materials: { type: 'array', items: { type: 'string', format: 'file' } },
          previous: { type: 'string', format: 'file' },
        },
      },
    };
    const reader = definition(async (input, ctx) => {
      const texts = await Promise.all((input.materials as string[]).map((n) => ctx.files.readText(n)));
      return { result: `${texts.join('+')}|${input.previous ?? 'нет'}` };
    });
    const dir = makeAgentDir({
      manifest,
      case: { compare: 'fields', fields: ['result'] },
      input: { 'input.json': '{"text":"x","materials":["a.txt","b.txt"]}', 'a.txt': 'A', 'b.txt': 'B' },
      expected: { 'output.json': '{"result":"A+B|нет"}' },
    });
    expect((await runAcceptance(dir, reader)).passed).toBe(true);
  });

  it('exact: сравнивает выходной файл', async () => {
    const dir = makeAgentDir({
      case: { compare: 'exact' },
      input: { 'input.json': '{"text":"A"}' },
      expected: { 'out.txt': 'A  \n\n' },
    });
    expect((await runAcceptance(dir, echo)).passed).toBe(true);
  });

  it('провал сравнения и ошибка прогона попадают в отчёт с причиной', async () => {
    const dir = makeAgentDir({
      case: { compare: 'fields', fields: ['result'] },
      input: { 'input.json': '{"text":"A"}' },
      expected: { 'output.json': '{"result":"B"}' },
    });
    const bad = await runAcceptance(dir, echo);
    expect(bad.passed).toBe(false);
    expect(bad.cases[0]!.reason).toContain('«result»');

    const failing = await runAcceptance(dir, definition(async () => { throw new Error('упал'); }));
    expect(failing.cases[0]!.reason).toContain('упал');
  });

  it('нет примеров — провал', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'office-acc-'));
    writeFileSync(path.join(dir, 'agent.json'), JSON.stringify(baseManifest));
    expect((await runAcceptance(dir, echo)).passed).toBe(false);
  });

  const judgeCase = () =>
    makeAgentDir({
      case: { compare: 'llm_judge', criteria: ['ответ содержит A'] },
      input: { 'input.json': '{"text":"A"}' },
      expected: { 'out.txt': 'A' },
    });

  it('llm_judge: проходит только если оба из двух прогонов дали pass', async () => {
    process.env.OFFICE_LLM_URL = `http://127.0.0.1:${await mockLlm([true, true])}`;
    expect((await runAcceptance(judgeCase(), echo)).passed).toBe(true);

    process.env.OFFICE_LLM_URL = `http://127.0.0.1:${await mockLlm([true, false])}`;
    const second = await runAcceptance(judgeCase(), echo);
    expect(second.passed).toBe(false);
    expect(second.cases[0]!.reason).toContain('судья отклонил');
  });

  it('llm_judge: судья получает длинный выход агента целиком', async () => {
    const bodies: string[] = [];
    process.env.OFFICE_LLM_URL = `http://127.0.0.1:${await mockLlm([true, true], bodies)}`;
    const long = `${'а'.repeat(20_000)}КОНЕЦ-ОТЧЁТА`;
    const dir = makeAgentDir({
      case: { compare: 'llm_judge', criteria: ['в конце есть маркер'] },
      input: { 'input.json': JSON.stringify({ text: long }) },
      expected: { 'out.txt': long },
    });
    expect((await runAcceptance(dir, echo)).passed).toBe(true);
    const prompt = JSON.parse(bodies[0]!).messages[1].content as string;
    expect(prompt.split('КОНЕЦ-ОТЧЁТА')).toHaveLength(4);
  });

  it('llm_judge: без LLM-шлюза — failed с понятной причиной', async () => {
    const report = await runAcceptance(judgeCase(), echo);
    expect(report.passed).toBe(false);
    expect(report.cases[0]!.reason).toContain('LLM-шлюз недоступен');

    process.env.OFFICE_LLM_URL = 'http://127.0.0.1:1';
    expect((await runAcceptance(judgeCase(), echo)).cases[0]!.reason).toContain('LLM-шлюз недоступен');
  });

  it('needs_input: автоматически продолжает приёмку без зависания и поддерживает replies в case.json', async () => {
    const interactive = definition(async (input, ctx) => {
      const reply = await ctx.askQuestions([{ id: 'detail', question: 'Уточнение?' }]);
      const suffix = reply.skipped ? 'skip' : reply.answers.detail;
      return { result: `${input.text}:${suffix}` };
    });

    const autoSkipDir = makeAgentDir({
      case: { compare: 'fields', fields: ['result'] },
      input: { 'input.json': '{"text":"X"}' },
      expected: { 'output.json': '{"result":"X:skip"}' },
    });
    expect((await runAcceptance(autoSkipDir, interactive)).passed).toBe(true);

    const withRepliesDir = makeAgentDir({
      case: { compare: 'fields', fields: ['result'], replies: [{ detail: 'уточнено' }] },
      input: { 'input.json': '{"text":"X"}' },
      expected: { 'output.json': '{"result":"X:уточнено"}' },
    });
    expect((await runAcceptance(withRepliesDir, interactive)).passed).toBe(true);
  });
});
