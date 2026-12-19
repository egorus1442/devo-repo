import { CalculationError } from '@office/agent-sdk';
import { asString } from '../llmJson';
import type { TaskSpec } from '../types';
import type { EvidenceItem, InvestigationState, ToolCallResult, ToolExecutionContext, ToolModule } from './types';

type CalcPrimitive = string | number | boolean | null;
type CalcParamValue = CalcPrimitive | CalcPrimitive[];

export type CleanCalcArgs = {
  task: string;
  parameters: Record<string, CalcParamValue>;
  tableAttachment?: string;
  hypothesisIds: string[];
};

const MAX_TASK_LEN = 900;
const URL_RE = /https?:\/\/\S+|www\.\S+/gi;
const HYPOTHESIS_ID_RE = /^H[1-9]$/;

function stripUrls(text: string, maxLen: number): string {
  return text.replace(URL_RE, '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function sanitizePrimitive(val: unknown): CalcPrimitive | undefined {
  if (val === null || typeof val === 'boolean') return val;
  if (typeof val === 'number') return Number.isFinite(val) ? val : undefined;
  if (typeof val === 'string') return stripUrls(val, 300);
  return undefined;
}

function sanitizeParameters(raw: unknown): Record<string, CalcParamValue> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, CalcParamValue> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>).slice(0, 60)) {
    const cleanKey = stripUrls(key, 80);
    if (!cleanKey) continue;
    if (Array.isArray(val)) {
      const arr: CalcPrimitive[] = [];
      for (const item of val.slice(0, 5_000)) {
        const prim = sanitizePrimitive(item);
        if (prim !== undefined) arr.push(prim);
      }
      out[cleanKey] = arr;
    } else {
      const prim = sanitizePrimitive(val);
      if (prim !== undefined) out[cleanKey] = prim;
    }
  }
  return out;
}

function summarizeResultData(data: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (v === null || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') {
      parts.push(`${k}=${String(v)}`);
    } else if (Array.isArray(v)) {
      const preview = v.slice(0, 4).map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ');
      parts.push(`${k}=[${preview}${v.length > 4 ? ', …' : ''}]`);
    } else if (typeof v === 'object') {
      parts.push(`${k}=${JSON.stringify(v).slice(0, 120)}`);
    }
    if (parts.join('; ').length >= 420) break;
  }
  return (parts.join('; ') || JSON.stringify(data)).slice(0, 480);
}


export const calcTool: ToolModule<Record<string, unknown>, CleanCalcArgs> = {
  id: 'calc',
  title: 'Модуль точных расчётов (Python)',
  // Две генерации скрипта smart-моделью (до 240 с каждая у SDK) + два запуска Python + ожидание очереди Python.
  defaultTimeoutMs: 600_000,
  promptCard: [
    '- `calc` — точные инженерные, физические, финансовые и табличные расчёты в изолированном Python 3.',
    '  `args`: `{"task": "строгая математическая постановка без имён собственных и URL", "parameters": {"v": 120}, "tableAttachment": "имя_таблицы.csv", "hypothesisIds": ["H1"]}`.',
    '  Передавай обезличенные формулы и числа; для приложенной таблицы укажи `tableAttachment` — модуль обсчитает все строки целиком.',
  ].join('\n'),

  isAvailable(tc: ToolExecutionContext): boolean {
    return tc.deps.llm.available && typeof tc.ctx.tools?.runPython === 'function';
  },

  blindInput(rawArgs: Record<string, unknown>, spec: TaskSpec, _state: InvestigationState): CleanCalcArgs {
    const task = stripUrls(asString(rawArgs?.task, MAX_TASK_LEN), MAX_TASK_LEN);
    const parameters = sanitizeParameters(rawArgs?.parameters);
    const rawTable = typeof rawArgs?.tableAttachment === 'string' ? rawArgs.tableAttachment.trim() : '';
    const tableNote = rawTable ? spec.attachments.find((a) => a.kind === 'table' && a.name === rawTable) : undefined;
    const rawHyps = Array.isArray(rawArgs?.hypothesisIds) ? rawArgs.hypothesisIds : [];
    const hypothesisIds = [...new Set(rawHyps.map((h) => asString(h, 10)).filter((h) => HYPOTHESIS_ID_RE.test(h)))];
    return { task, parameters, ...(tableNote ? { tableAttachment: tableNote.name } : {}), hypothesisIds };
  },

  async run(cleanArgs: CleanCalcArgs, toolCtx: ToolExecutionContext): Promise<ToolCallResult> {
    if (!cleanArgs.task) {
      return { status: 'empty', summary: 'Не задана математическая постановка для расчёта', evidence: [] };
    }

    let result;
    try {
      result = await toolCtx.ctx.compute.calculate(cleanArgs, {
        llm: toolCtx.deps.llm,
        signal: toolCtx.signal,
        maxTokens: null,
        requireComplete: true,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return {
        status: error instanceof CalculationError && error.timedOut ? 'timeout' : 'error',
        summary: reason, evidence: [], notes: [reason],
      };
    }
    const { data, title } = result;
    const id = toolCtx.nextEvidenceId('C');
    const summary = summarizeResultData(data);
    const item: EvidenceItem = {
      id,
      kind: 'calc',
      title,
      summary,
      data,
      ...(cleanArgs.hypothesisIds.length > 0 ? { hypothesisIds: cleanArgs.hypothesisIds } : {}),
    };
    return { status: 'ok', summary: `[${id}] ${title}: ${summary}`, evidence: [item] };
  },
};
