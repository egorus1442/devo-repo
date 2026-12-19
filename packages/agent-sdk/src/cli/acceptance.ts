import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareExact, compareFields, listFiles, type CompareResult } from '../compare.js';
import { createFiles } from '../files.js';
import { createLlm, LlmUnavailableError } from '../llm.js';
import type { AgentDefinition, AgentManifest, ChatMessage } from '../types.js';

export interface CaseConfig {
  title?: string;
  compare?: 'exact' | 'fields' | 'llm_judge';
  fields?: string[];
  criteria?: string[];
  /** Ответы на раунды `needs_input` в приёмке (если не заданы — нажимается «Продолжить с тем, что есть»). */
  replies?: Array<Record<string, unknown>>;
}

export interface AcceptanceCase {
  id: string;
  passed: boolean;
  reason: string;
}

export interface AcceptanceReport {
  passed: boolean;
  cases: AcceptanceCase[];
}

const JUDGE_RUNS = 2;
const POLL_MS = 100;

function readJson<T>(file: string): T | null {
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

/** Собирает multipart: значения из input.json + файлы из input/ (по имени из input.json или по порядку файловых полей). */
function buildForm(manifest: AgentManifest, inputDir: string): FormData {
  const values = readJson<Record<string, unknown>>(path.join(inputDir, 'input.json')) ?? {};
  const files = listFiles(inputDir).filter((f) => f !== 'input.json');
  const fileFields = Object.entries(manifest.input.properties)
    .filter(([, f]) => f.format === 'file')
    .map(([k]) => k);
  const fileArrayFields = Object.entries(manifest.input.properties)
    .filter(([, f]) => f.type === 'array' && f.items?.format === 'file')
    .map(([k]) => k);
  const form = new FormData();
  const used = new Set<string>();
  const attach = (field: string, name: string) => {
    form.append(field, new Blob([readFileSync(path.join(inputDir, name))]), name);
    used.add(name);
  };

  for (const [key, value] of Object.entries(values)) {
    if (fileFields.includes(key) && typeof value === 'string' && files.includes(value)) attach(key, value);
    else if (fileArrayFields.includes(key) && Array.isArray(value) && value.every((v) => typeof v === 'string' && files.includes(v))) {
      for (const name of value as string[]) attach(key, name);
    } else form.append(key, typeof value === 'string' ? value : JSON.stringify(value));
  }
  const freeFields = fileFields.filter((f) => !(f in values));
  for (const name of files.filter((f) => !used.has(f))) {
    const field = freeFields.shift();
    if (!field) break;
    attach(field, name);
  }
  return form;
}

async function describeDir(dir: string, output: Record<string, unknown> | null): Promise<string> {
  const parts: string[] = [];
  if (output) parts.push(`output.json:\n${JSON.stringify(output, null, 2)}`);
  const files = createFiles(dir, dir);
  for (const name of listFiles(dir)) {
    if (name === 'output.json') continue;
    const ext = path.extname(name).toLowerCase();
    try {
      let text: string;
      if (['.docx', '.pdf', '.txt', '.md', '.json', '.html'].includes(ext)) text = await files.readText(name);
      else if (['.xlsx', '.csv'].includes(ext)) text = JSON.stringify(await files.readTable(name));
      else text = `(бинарный файл, ${statSync(path.join(dir, name)).size} байт)`;
      parts.push(`Файл ${name}:\n${text}`);
    } catch (err) {
      parts.push(`Файл ${name}: не удалось прочитать (${(err as Error).message})`);
    }
  }
  return parts.join('\n\n') || '(пусто)';
}

function parseVerdict(text: string): { pass: boolean; reason: string } {
  const match = /\{[\s\S]*\}/.exec(text);
  if (!match) throw new Error(`судья ответил не JSON: ${text.slice(0, 120)}`);
  const parsed = JSON.parse(match[0]) as { pass?: unknown; reason?: unknown };
  return { pass: parsed.pass === true, reason: String(parsed.reason ?? '') };
}

async function judge(
  title: string,
  criteria: string[],
  expectedText: string,
  actualText: string,
): Promise<CompareResult> {
  const llm = createLlm();
  if (!llm.available) {
    return { passed: false, reason: 'llm_judge: LLM-шлюз недоступен (не задан OFFICE_LLM_URL); задайте OFFICE_LLM_URL и OFFICE_AGENT_TOKEN в .env.local' };
  }
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content:
        'Ты проверяешь результат работы агента по критериям приёмки. Ответь строго JSON-объектом {"pass": boolean, "reason": "краткое пояснение по-русски"}.',
    },
    {
      role: 'user',
      content: `Пример: ${title}\n\nКритерии:\n${criteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}\n\nОжидаемый результат (эталон):\n${expectedText}\n\nФактический результат:\n${actualText}`,
    },
  ];
  const reasons: string[] = [];
  for (let i = 1; i <= JUDGE_RUNS; i++) {
    try {
      const verdict = parseVerdict(await llm.chat(messages, { temperature: 0, json: true }));
      reasons.push(`прогон ${i}: ${verdict.pass ? 'pass' : 'fail'} — ${verdict.reason}`);
      if (!verdict.pass) return { passed: false, reason: `судья отклонил (${reasons.join('; ')})` };
    } catch (err) {
      const prefix = err instanceof LlmUnavailableError ? 'LLM-шлюз недоступен' : 'ошибка судьи';
      return { passed: false, reason: `llm_judge: ${prefix}: ${(err as Error).message}` };
    }
  }
  return { passed: true, reason: `судья одобрил ${JUDGE_RUNS} из ${JUDGE_RUNS} (${reasons.join('; ')})` };
}

interface RunResult {
  status: string;
  output: Record<string, unknown> | null;
  error: string | null;
  runId: string;
}

async function runExample(
  baseUrl: string,
  manifest: AgentManifest,
  inputDir: string,
  replies: Array<Record<string, unknown>> = [],
): Promise<RunResult> {
  const post = await fetch(`${baseUrl}/runs`, { method: 'POST', body: buildForm(manifest, inputDir) });
  if (!post.ok) throw new Error(`POST /runs вернул ${post.status}: ${await post.text()}`);
  const { runId } = (await post.json()) as { runId: string };
  const deadline = Date.now() + ((manifest.limits?.runTimeoutSec ?? 300) + 15) * 1000;
  let replyIndex = 0;
  while (Date.now() < deadline) {
    const run = (await (await fetch(`${baseUrl}/runs/${runId}`)).json()) as Omit<RunResult, 'runId'>;
    if (run.status === 'done' || run.status === 'failed') return { ...run, runId };
    if (run.status === 'needs_input') {
      const preset = replies[replyIndex++];
      const body = preset
        ? 'answers' in preset || 'skipped' in preset
          ? preset
          : { answers: preset }
        : { answers: {}, skipped: true };
      const replyRes = await fetch(`${baseUrl}/runs/${runId}/reply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!replyRes.ok) {
        throw new Error(`POST /runs/${runId}/reply вернул ${replyRes.status}: ${await replyRes.text()}`);
      }
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  throw new Error('прогон не завершился вовремя');
}

export async function runAcceptance(agentDir: string, definition: AgentDefinition): Promise<AcceptanceReport> {
  const examplesDir = path.join(agentDir, 'requirements', 'examples');
  const ids = existsSync(examplesDir)
    ? readdirSync(examplesDir).filter((d) => statSync(path.join(examplesDir, d)).isDirectory()).sort()
    : [];
  if (ids.length === 0) {
    return { passed: false, cases: [{ id: '-', passed: false, reason: 'в requirements/examples/ нет ни одного примера' }] };
  }

  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'office-acceptance-'));
  const agent = await definition.start({
    port: 0,
    host: '127.0.0.1',
    dataDir,
    manifestPath: path.join(agentDir, 'agent.json'),
    uiDir: path.join(dataDir, 'no-ui'),
  });
  const cases: AcceptanceCase[] = [];
  try {
    for (const id of ids) {
      const dir = path.join(examplesDir, id);
      const config = readJson<CaseConfig>(path.join(dir, 'case.json'));
      if (!config) {
        cases.push({ id, passed: false, reason: 'нет case.json' });
        continue;
      }
      const compare = config.compare ?? 'exact';
      try {
        const run = await runExample(agent.url, agent.manifest, path.join(dir, 'input'), config.replies);
        if (run.status !== 'done') {
          cases.push({ id, passed: false, reason: `прогон завершился ошибкой: ${run.error ?? run.status}` });
          continue;
        }
        const expectedDir = path.join(dir, 'expected');
        const outputDir = path.join(dataDir, 'runs', run.runId, 'output');
        let result: CompareResult;
        if (compare === 'exact') result = compareExact(expectedDir, outputDir, run.output);
        else if (compare === 'fields') {
          const expected = readJson<Record<string, unknown>>(path.join(expectedDir, 'output.json'));
          result = expected
            ? compareFields(expected, run.output, config.fields ?? [])
            : { passed: false, reason: 'нет expected/output.json' };
        } else {
          const expectedOutput = readJson<Record<string, unknown>>(path.join(expectedDir, 'output.json'));
          result = await judge(
            config.title ?? id,
            config.criteria ?? [],
            await describeDir(expectedDir, expectedOutput),
            await describeDir(outputDir, run.output),
          );
        }
        cases.push({ id, ...result });
      } catch (err) {
        cases.push({ id, passed: false, reason: (err as Error).message });
      }
    }
  } finally {
    await agent.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
  return { passed: cases.every((c) => c.passed), cases };
}

export function writeReport(agentDir: string, report: AcceptanceReport): void {
  writeFileSync(path.join(agentDir, 'acceptance-report.json'), JSON.stringify(report, null, 2) + '\n');
}
