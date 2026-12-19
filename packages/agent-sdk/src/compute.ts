import type { ChatMessage, TableRow, AgentContext } from './types.js';
import { asString, chatJson } from './calcJson.js';

export interface Calculation {
  task: string;
  parameters?: Record<string, unknown>;
  tableAttachment?: string;
}

export class CalculationError extends Error {
  constructor(
    message: string,
    readonly timedOut: boolean,
    readonly script?: { title: string; formula: string; code: string },
  ) {
    super(message);
  }
}

const URL_RE = /https?:\/\/\S+|www\.\S+/gi;
function stripUrls(text: string, maxLen: number): string {
  return text.replace(URL_RE, '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

const MAX_TABLE_ROWS = 50_000;
const PYTHON_TIMEOUT_MS = 20_000;
const CALC_SYSTEM_PROMPT = [
  'Ты — инженер-вычислитель модуля точных расчётов Python.',
  'Напиши самодостаточный скрипт Python 3 для точного расчёта по математической постановке.',
  'Правила скрипта:',
  '1. Входные данные уже загружены в глобальный словарь INPUT: параметры в INPUT.get("parameters", {}), строки таблицы (если передана) в INPUT.get("tableRows", []).',
  '2. Используй стандартные модули math, statistics, decimal, fractions. Библиотеки numpy и scipy подключай ТОЛЬКО через try/except ImportError с чистым Python-фолбэком.',
  '3. Не используй сеть, внешние файлы, subprocess и input().',
  '4. Запиши итоговый JSON-сериализуемый словарь с ключевыми числами и единицами измерения в глобальную переменную RESULT = { ... } (числа приводи к float/int).',
  'Верни строго JSON: {"title": "Краткое название расчёта", "formula": "формула расчёта", "code": "полный Python-код"}.',
].join('\n');

function cleanPythonCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  const fenced = /^```(?:python|py)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  return (fenced ? fenced[1]! : trimmed).trim();
}

function buildCalcMessages(
  args: Calculation,
  tableInfo?: { columns: string[]; total: number; sample: TableRow[] },
  prevError?: { code: string; stderr: string },
): ChatMessage[] {
  const lines = [`Математическая задача: ${args.task}`, `Параметры INPUT["parameters"]: ${JSON.stringify(args.parameters)}`];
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

export async function calculate(
  input: Calculation,
  deps: Pick<AgentContext, 'llm' | 'signal' | 'files'> & {
    tools: Pick<AgentContext['tools'], 'runPython'>;
    /** null оставляет длину ответа на усмотрение провайдера. */
    maxTokens?: number | null;
    requireComplete?: boolean;
  },
) {
  if (!input.task?.trim()) throw new Error('Не задана математическая постановка для расчёта');
  const args = { ...input, parameters: input.parameters ?? {} };
  let tableRows: TableRow[] | undefined;
  let tableInfo: { columns: string[]; total: number; sample: TableRow[] } | undefined;
  if (args.tableAttachment) {
    try {
      const full = await deps.files.readTable(args.tableAttachment);
      tableRows = full.slice(0, MAX_TABLE_ROWS);
      const colSet = new Set<string>();
      for (const r of tableRows.slice(0, 20)) for (const k of Object.keys(r)) colSet.add(k);
      tableInfo = { columns: [...colSet], total: tableRows.length, sample: tableRows.slice(0, 5) };
    } catch {
      throw new Error(`Не удалось прочитать таблицу ${args.tableAttachment}`);
    }
  }

  const generation = {
    model: 'smart' as const,
    temperature: 0.1,
    maxTokens: deps.maxTokens === null ? undefined : deps.maxTokens ?? 2_200,
    requireComplete: deps.requireComplete,
    retries: deps.requireComplete ? 1 : 0,
    signal: deps.signal,
  };
  const gen1 = await chatJson(deps.llm, buildCalcMessages(args, tableInfo), generation);
  if (!gen1.ok) throw new Error(`Сбой генерации скрипта: ${gen1.reason}`);

  let title = stripUrls(asString(gen1.value.title, 160), 160) || 'Инженерный расчёт';
  let formula = asString(gen1.value.formula, 1000);
  let code = cleanPythonCode(gen1.value.code);
  if (!code) throw new Error('Модель вернула пустой Python-скрипт');

  const pyInput: Record<string, unknown> = { parameters: args.parameters, ...(tableRows ? { tableRows } : {}) };
  let pyRes = await deps.tools.runPython({ code, input: pyInput, timeoutMs: PYTHON_TIMEOUT_MS, signal: deps.signal });

  if ((!pyRes.ok || pyRes.result === undefined) && !deps.signal.aborted) {
    const errText = pyRes.stderr.trim() || 'Скрипт не записал итоговый словарь в переменную RESULT';
    const gen2 = await chatJson(deps.llm, buildCalcMessages(args, tableInfo, { code, stderr: errText }), generation);
    if (gen2.ok) {
      const nextCode = cleanPythonCode(gen2.value.code);
      if (nextCode) {
        title = stripUrls(asString(gen2.value.title, 160), 160) || title;
        code = nextCode;
        formula = asString(gen2.value.formula, 1000);
        pyRes = await deps.tools.runPython({ code, input: pyInput, timeoutMs: PYTHON_TIMEOUT_MS, signal: deps.signal });
      }
    }
  }

  if (!pyRes.ok || pyRes.result === undefined) {
    const reason = (pyRes.stderr.trim() || 'нет результата RESULT').slice(0, 240);
    throw new CalculationError('Ошибка расчёта Python: ' + reason, Boolean(pyRes.timedOut), { title, formula, code });
  }

  const data: Record<string, unknown> =
    pyRes.result && typeof pyRes.result === 'object' && !Array.isArray(pyRes.result)
      ? (pyRes.result as Record<string, unknown>)
      : { result: pyRes.result };
  return { title, formula, code, data };
}
