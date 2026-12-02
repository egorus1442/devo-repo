const MASK = '[скрыто]';

const PATTERNS: RegExp[] = [
  /tvly-[\w-]{8,}/gi,
  /Bearer\s+[\w.~+/=-]{8,}/gi,
  /\b(?:api[_-]?key|token|password|secret|пароль)\s*[:=]\s*["']?[^\s"',;]+/gi,
  /\bsk-[\w-]{16,}/g,
];

export interface Redactor {
  text(value: string): string;
  /** Рекурсивно очищает все строки в объекте/массиве (копия). */
  deep<T>(value: T): T;
}

/** Секреты короче 6 символов не маскируем по значению — иначе испортим обычный текст. */
export function createRedactor(secrets: string[]): Redactor {
  const values = [...new Set(secrets.filter((s) => s.length >= 6))].sort((a, b) => b.length - a.length);

  const text = (value: string): string => {
    let out = value;
    for (const secret of values) out = out.split(secret).join(MASK);
    for (const pattern of PATTERNS) out = out.replace(pattern, MASK);
    return out;
  };

  const deep = <T>(value: T): T => {
    if (typeof value === 'string') return text(value) as T;
    if (Array.isArray(value)) return value.map((v) => deep(v)) as T;
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deep(v)])) as T;
    }
    return value;
  };

  return { text, deep };
}
