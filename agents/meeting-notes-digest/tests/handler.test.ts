import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestContext } from '@office/agent-sdk/testing';
import { handler } from '../src/handler';

describe('handler', () => {
  it('возвращает текст обратно и сохраняет файл', async () => {
    const ctx = createTestContext();
    const out = await handler({ text: 'привет' }, ctx);
    expect(out.result).toBe('Получено: привет');
    expect(readFileSync(path.join(ctx.runDir, 'output', out.resultFile), 'utf8')).toBe(out.result);
  });

  it('учитывает входной файл', async () => {
    const ctx = createTestContext({ inputFiles: { 'note.txt': 'абвгд' } });
    const out = await handler({ text: 'x', file: 'note.txt' }, ctx);
    expect(out.result).toContain('5 символов');
  });
});
