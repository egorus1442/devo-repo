import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareExact, compareFields, deepEqual, normalizeText } from '../src/compare.js';

function dirWith(files: Record<string, string | Buffer>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'office-cmp-'));
  mkdirSync(dir, { recursive: true });
  for (const [name, data] of Object.entries(files)) writeFileSync(path.join(dir, name), data);
  return dir;
}

describe('compareExact', () => {
  it('текст сравнивается без пробелов на концах строк', () => {
    const expected = dirWith({ 'r.txt': 'a  \nb\n\n' });
    const output = dirWith({ 'r.txt': 'a\nb' });
    expect(compareExact(expected, output, null).passed).toBe(true);
  });

  it('текст с отличием не проходит', () => {
    const r = compareExact(dirWith({ 'r.txt': 'a' }), dirWith({ 'r.txt': 'b' }), null);
    expect(r.passed).toBe(false);
    expect(r.reason).toContain('r.txt');
  });

  it('бинарные файлы — побайтно', () => {
    const a = Buffer.from([1, 2, 3]);
    expect(compareExact(dirWith({ 'x.bin': a }), dirWith({ 'x.bin': Buffer.from([1, 2, 3]) }), null).passed).toBe(true);
    expect(compareExact(dirWith({ 'x.bin': a }), dirWith({ 'x.bin': Buffer.from([1, 2, 4]) }), null).passed).toBe(false);
  });

  it('нет выходного файла и пустой expected — провал; output.json сверяется с output прогона', () => {
    expect(compareExact(dirWith({ 'r.txt': 'a' }), dirWith({}), null).reason).toContain('не создал');
    expect(compareExact(dirWith({}), dirWith({}), null).passed).toBe(false);
    expect(compareExact(dirWith({ 'output.json': '{"a":1}' }), dirWith({}), { a: 1 }).passed).toBe(true);
    expect(compareExact(dirWith({ 'output.json': '{"a":1}' }), dirWith({}), { a: 2 }).passed).toBe(false);
  });
});

describe('compareFields', () => {
  it('сравнивает только перечисленные поля', () => {
    const expected = { a: 1, b: [{ x: 1 }], c: 'не важно' };
    expect(compareFields(expected, { a: 1, b: [{ x: 1 }], c: 'другое' }, ['a', 'b']).passed).toBe(true);
    const bad = compareFields(expected, { a: 1, b: [{ x: 2 }] }, ['a', 'b']);
    expect(bad.passed).toBe(false);
    expect(bad.reason).toContain('«b»');
  });

  it('без списка полей сравнивает все поля expected; числа с допуском', () => {
    expect(compareFields({ a: 0.1 + 0.2 }, { a: 0.3 }, []).passed).toBe(true);
    expect(compareFields({ a: 1 }, { a: 1, extra: 2 }, []).passed).toBe(true);
    expect(compareFields({ a: 1 }, null, ['a']).passed).toBe(false);
    expect(compareFields({ a: 1 }, { a: 1 }, ['zzz']).passed).toBe(false);
  });
});

describe('утилиты', () => {
  it('deepEqual и normalizeText', () => {
    expect(deepEqual({ a: [1, 2] }, { a: [1, 2] })).toBe(true);
    expect(deepEqual([1], [1, 2])).toBe(false);
    expect(normalizeText('x \r\ny\t\n\n')).toBe('x\ny');
  });
});
