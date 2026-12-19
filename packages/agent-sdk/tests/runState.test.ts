import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestContext } from '../src/testing.js';

describe('ctx.state', () => {
  it('нет файла — null; запись и чтение в .state/ вне output/', async () => {
    const ctx = createTestContext();
    expect(await ctx.state.read('interview.json')).toBeNull();
    await ctx.state.write('interview.json', '{"round":1}');
    expect(await ctx.state.read('interview.json')).toBe('{"round":1}');
    expect(existsSync(path.join(ctx.runDir, '.state', 'interview.json'))).toBe(true);
    expect(readdirSync(path.join(ctx.runDir, 'output'))).toEqual([]);
    expect(readdirSync(path.join(ctx.runDir, '.state'))).toEqual(['interview.json']);
  });

  it('переживает новый контекст на той же папке прогона (перезапуск)', async () => {
    const first = createTestContext();
    await first.state.write('s.json', 'v1');
    const second = createTestContext({ runDir: first.runDir });
    expect(await second.state.read('s.json')).toBe('v1');
  });

  it('имена с путями и скрытые имена отклоняются', async () => {
    const ctx = createTestContext();
    await expect(ctx.state.write('../output/x.json', 'x')).resolves.toBeUndefined();
    expect(existsSync(path.join(ctx.runDir, 'output', 'x.json'))).toBe(false);
    await expect(ctx.state.write('.hidden', 'x')).rejects.toThrow(/Недопустимое имя/);
  });
});
