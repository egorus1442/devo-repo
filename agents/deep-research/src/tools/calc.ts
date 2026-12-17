import type { ChatMessage, TableRow } from '@office/agent-sdk';
import { asString, chatJson } from '../llmJson';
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
const MAX_TABLE_ROWS = 50_000;
const PYTHON_TIMEOUT_MS = 20_000;
const URL_RE = /https?:\/\/\S+|www\.\S+/gi;
const HYPOTHESIS_ID_RE = /^H[1-9]$/;

const CALC_SYSTEM_PROMPT = [
  'Ты — инженер-вычислитель модуля точных расчётов Python.',
  'Напиши самодостаточный скрипт Python 3 для точного расчёта по математической постановке.',
  'Правила скрипта:',
  '1. Входные данные уже загружены в глобальный словарь INPUT: параметры в INPUT.get("parameters", {}), строки таблицы (если передана) в INPUT.get("tableRows", []).',
  '2. Используй стандартные модули math, statistics, decimal, fractions. Библиотеки numpy и scipy подключай ТОЛЬКО через try/except ImportError с чистым Python-фолбэком.',
  '3. Не используй сеть, внешние файлы, subprocess и input().',
  '4. Запиши итоговый JSON-сериализуемый словарь с ключевыми числами и единицами измерения в глобальную переменную RESULT = { ... } (числа приводи к float/int).',
  'Верни строго JSON: {"title": "Краткое название расчёта", "code": "полный Python-код"}.',
].join('\n');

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

function cleanPythonCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  const fenced = /^```(?:python|py)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  return (fenced ? fenced[1]! : trimmed).trim();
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


function buildCalcMessages(
  args: CleanCalcArgs,
  tableInfo?: { columns: string[]; total: number; sample: TableRow[] },
  prevError?: { code: string; stderr: string },
): ChatMessage[] {
  const lines = [
    `Математическая задача: ${args.task}`,
    `Параметры INPUT["parameters"]: ${JSON.stringify(args.parameters)}`,
  ];
  if (tableInfo) {
    lines.push(
      `Таблица INPUT["tableRows"]: всего строк ${tableInfo.total}, колонки ${JSON.stringify(tableInfo.columns)}.`,
      `Пример первых строк: ${JSON.stringify(tableInfo.sample)}`,
    );
  }
  if (prevError) {
    lines.push(
      'Предыдущая версия скрипта завершилась ошибкой. Исправь код и верни рабочий JSON {"title", "code"}.',
      `Код с ошибкой:\n${prevError.code.slice(0, 3_000)}`,
      `Ошибка Python (stderr):\n${prevError.stderr.slice(0, 1_500)}`,
    );
  }
  return [
    { role: 'system', content: CALC_SYSTEM_PROMPT },
    { role: 'user', content: lines.join('\n') },
  ];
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

    let tableRows: TableRow[] | undefined;
    let tableInfo: { columns: string[]; total: number; sample: TableRow[] } | undefined;
    if (cleanArgs.tableAttachment) {
      try {
        const full = await toolCtx.ctx.files.readTable(cleanArgs.tableAttachment);
        tableRows = full.slice(0, MAX_TABLE_ROWS);
        const colSet = new Set<string>();
        for (const r of tableRows.slice(0, 20)) for (const k of Object.keys(r)) colSet.add(k);
        tableInfo = { columns: [...colSet], total: tableRows.length, sample: tableRows.slice(0, 5) };
      } catch (err) {
        return { status: 'error', summary: `Не удалось прочитать таблицу ${cleanArgs.tableAttachment}`, evidence: [], notes: [String(err)] };
      }
    }

    const gen1 = await chatJson(toolCtx.deps.llm, buildCalcMessages(cleanArgs, tableInfo), {
      model: 'smart',
      temperature: 0.1,
      maxTokens: 2_200,
      signal: toolCtx.signal,
    });
    if (!gen1.ok) return { status: 'error', summary: `Сбой генерации скрипта: ${gen1.reason}`, evidence: [] };

    let title = stripUrls(asString(gen1.value.title, 160), 160) || 'Инженерный расчёт';
    let code = cleanPythonCode(gen1.value.code);
    if (!code) return { status: 'error', summary: 'Модель вернула пустой Python-скрипт', evidence: [] };

    const pyInput: Record<string, unknown> = { parameters: cleanArgs.parameters, ...(tableRows ? { tableRows } : {}) };
    let pyRes = await toolCtx.ctx.tools.runPython({ code, input: pyInput, timeoutMs: PYTHON_TIMEOUT_MS, signal: toolCtx.signal });

    if ((!pyRes.ok || pyRes.result === undefined) && !toolCtx.signal.aborted) {
      const errText = pyRes.stderr.trim() || 'Скрипт не записал итоговый словарь в переменную RESULT';
      const gen2 = await chatJson(toolCtx.deps.llm, buildCalcMessages(cleanArgs, tableInfo, { code, stderr: errText }), {
        model: 'smart',
        temperature: 0.1,
        maxTokens: 2_200,
        signal: toolCtx.signal,
      });
      if (gen2.ok) {
        const nextCode = cleanPythonCode(gen2.value.code);
        if (nextCode) {
          title = stripUrls(asString(gen2.value.title, 160), 160) || title;
          code = nextCode;
          pyRes = await toolCtx.ctx.tools.runPython({ code, input: pyInput, timeoutMs: PYTHON_TIMEOUT_MS, signal: toolCtx.signal });
        }
      }
    }

    if (!pyRes.ok || pyRes.result === undefined) {
      const reason = (pyRes.stderr.trim() || 'нет результата RESULT').slice(0, 240);
      return { status: pyRes.timedOut ? 'timeout' : 'error', summary: `Ошибка расчёта Python: ${reason}`, evidence: [], notes: [reason] };
    }

    const data: Record<string, unknown> =
      pyRes.result && typeof pyRes.result === 'object' && !Array.isArray(pyRes.result)
        ? (pyRes.result as Record<string, unknown>)
        : { result: pyRes.result };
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
