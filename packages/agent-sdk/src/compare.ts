import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export interface CompareResult {
  passed: boolean;
  reason: string;
}

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.csv', '.tsv', '.json', '.html', '.xml', '.yml', '.yaml', '.log']);

/** Числа сравниваются с допуском на плавающую точку; остальное — строго. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(ao), ...Object.keys(bo)]);
  return [...keys].every((k) => deepEqual(ao[k], bo[k]));
}

/** Текст сравнивается без пробелов на концах строк и пустых строк в конце. */
export function normalizeText(text: string): string {
  return text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n+$/, '');
}

function show(value: unknown): string {
  const text = JSON.stringify(value);
  return text && text.length > 160 ? `${text.slice(0, 160)}…` : String(text);
}

export function listFiles(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).filter((f) => statSync(path.join(dir, f)).isFile()).sort() : [];
}

/** `fields`: совпадение перечисленных полей (пусто — всех полей ожидаемого output.json). */
export function compareFields(
  expected: Record<string, unknown>,
  actual: Record<string, unknown> | null,
  fields: string[],
): CompareResult {
  if (!actual) return { passed: false, reason: 'прогон не вернул output' };
  const keys = fields.length > 0 ? fields : Object.keys(expected);
  if (keys.length === 0) return { passed: false, reason: 'нет полей для сравнения: expected/output.json пуст' };
  const bad: string[] = [];
  for (const key of keys) {
    if (!(key in expected)) bad.push(`поле «${key}» отсутствует в expected/output.json`);
    else if (!deepEqual(expected[key], actual[key])) bad.push(`поле «${key}»: ожидалось ${show(expected[key])}, получено ${show(actual[key])}`);
  }
  return bad.length === 0
    ? { passed: true, reason: `совпали поля: ${keys.join(', ')}` }
    : { passed: false, reason: bad.join('; ') };
}

/** `exact`: каждый файл из expected/ совпадает с одноимённым выходным файлом; output.json — со значением output прогона. */
export function compareExact(
  expectedDir: string,
  outputDir: string,
  actual: Record<string, unknown> | null,
): CompareResult {
  const files = listFiles(expectedDir);
  if (files.length === 0) return { passed: false, reason: 'в expected/ нет файлов для сравнения' };
  const bad: string[] = [];
  for (const name of files) {
    const expectedBytes = readFileSync(path.join(expectedDir, name));
    if (name === 'output.json') {
      let expected: unknown;
      try {
        expected = JSON.parse(expectedBytes.toString('utf8'));
      } catch {
        bad.push('expected/output.json — не JSON');
        continue;
      }
      if (!deepEqual(expected, actual)) bad.push(`output.json отличается: ожидалось ${show(expected)}, получено ${show(actual)}`);
      continue;
    }
    const actualPath = path.join(outputDir, name);
    if (!existsSync(actualPath)) {
      bad.push(`агент не создал файл «${name}»`);
      continue;
    }
    const actualBytes = readFileSync(actualPath);
    const isText = TEXT_EXTENSIONS.has(path.extname(name).toLowerCase());
    const same = isText
      ? normalizeText(expectedBytes.toString('utf8')) === normalizeText(actualBytes.toString('utf8'))
      : expectedBytes.equals(actualBytes);
    if (!same) bad.push(`файл «${name}» отличается от ожидаемого`);
  }
  return bad.length === 0
    ? { passed: true, reason: `совпали файлы: ${files.join(', ')}` }
    : { passed: false, reason: bad.join('; ') };
}
