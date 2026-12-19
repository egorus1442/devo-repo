import type { AgentLlm, ChatMessage, LlmModel } from './types.js';

export interface JsonCallOptions {
  model: LlmModel;
  temperature: number;
  maxTokens?: number;
  requireComplete?: boolean;
  signal: AbortSignal;
  /** Сколько раз повторить вызов после кратковременного сбоя шлюза (503, обрыв соединения). */
  retries?: number;
}

interface Scan {
  /** Индекс закрывающей скобки первого объекта; -1, если ответ оборван. */
  end: number;
  closers: string;
  inString: boolean;
}

function scan(text: string, start: number): Scan {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if (ch === '}' || ch === ']') {
      stack.pop();
      if (stack.length === 0) return { end: i, closers: '', inString: false };
    }
  }
  return { end: -1, closers: [...stack].reverse().join(''), inString };
}

function tryParse(candidate: string): unknown {
  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
}

/**
 * Первый JSON-объект из текста (модель может обернуть его в ```json или пояснения).
 * Если ответ оборван по лимиту токенов, хвост отбрасывается до последней целой запятой и скобки закрываются:
 * неполные элементы потом отсеивает проверка формы в вызывающей фазе.
 */
export function extractJson(text: string, allowPartial = true): unknown {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let current = text;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const result = scan(current, start);
    if (result.end >= 0) return tryParse(current.slice(start, result.end + 1));
    if (!allowPartial) return null;
    const parsed = tryParse(current.slice(start) + (result.inString ? '"' : '') + result.closers);
    if (parsed) return parsed;
    const cut = current.lastIndexOf(',');
    if (cut <= start) return null;
    current = current.slice(0, cut);
  }
  return null;
}

export type JsonResult = { ok: true; value: Record<string, unknown> } | { ok: false; reason: string };

const RETRY_DELAY_MS = 600;

function failureReason(err: unknown, signal: AbortSignal): string {
  const name = (err as { name?: string } | null)?.name;
  if (name === 'TimeoutError' || name === 'AbortError' || signal.aborted) return 'модель не успела ответить';
  // Текст ошибки шлюза не пишем целиком: только код ответа.
  const status = /вернул (\d{3})/.exec(String((err as Error | null)?.message ?? ''))?.[1];
  return status ? `ошибка обращения к модели (HTTP ${status})` : 'ошибка обращения к модели';
}

/**
 * Вызов LLM с JSON-ответом. Уровень модели указывается явно (без него шлюз берёт `default`).
 * Любой сбой — `ok: false` с короткой причиной: вызывающая фаза уходит в запасной вариант.
 */
export async function chatJson(llm: AgentLlm, messages: ChatMessage[], opts: JsonCallOptions): Promise<JsonResult> {
  if (!llm.available) return { ok: false, reason: 'языковая модель недоступна' };
  const { retries = 0, ...chatOpts } = opts;
  let dropTemperature = false;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const reqOpts = dropTemperature ? { ...chatOpts, temperature: undefined } : chatOpts;
      const text = await llm.chat(messages, { ...reqOpts, json: true });
      const parsed = extractJson(text, !opts.requireComplete);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        if (opts.requireComplete && attempt < retries && !opts.signal.aborted) continue;
        return { ok: false, reason: 'ответ модели не удалось разобрать' };
      }
      return { ok: true, value: parsed as Record<string, unknown> };
    } catch (err) {
      const msg = String((err as Error | null)?.message ?? '');
      if (
        !dropTemperature &&
        !opts.signal.aborted &&
        (msg.includes('unsupported_parameter_combination') || msg.includes('Compatible model providers are temporarily unavailable'))
      ) {
        dropTemperature = true;
        attempt -= 1;
        continue;
      }
      const reason = failureReason(err, opts.signal);
      if (attempt >= retries || opts.signal.aborted) return { ok: false, reason };
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
  }
}

export function asString(value: unknown, max = 600): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

export function asStringArray(value: unknown, maxItems = 50, maxLen = 300): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => asString(v, maxLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

export function asIntArray(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const out: number[] = [];
  for (const v of value) {
    const n = typeof v === 'number' ? v : Number(String(v).replace(/[^\d]/g, ''));
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  return out;
}
