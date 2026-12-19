import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import ts from 'typescript';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentContext } from '../src/types.js';
import { createTestContext } from '../src/testing.js';

const sdk = join(import.meta.dirname, '..');
const docs = join(sdk, 'docs/tools');
const manifest = JSON.parse(readFileSync(join(sdk, 'schema/agent.schema.json'), 'utf8'));
const ids: string[] = manifest.properties.capabilities.items.enum;
const guides = ids.map(id => {
  const text = readFileSync(join(docs, id + '.md'), 'utf8').replace(/\r\n/g, '\n');
  const blocks = [...text.matchAll(/^```ts\n([\s\S]*?)^```$/gm)].map(m => m[1]!);
  return { id, text, blocks };
});
type Example = (ctx: AgentContext) => Promise<unknown>;
const examples = new Map<string, Example>();
const folder = mkdtempSync(join(sdk, '.guide-test-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
afterEach(() => vi.unstubAllGlobals());

// Компилируем ровно те блоки, которые читают разработчик и администратор.
beforeAll(async () => {
  const sources = guides.map(({ id, blocks }) => {
    const file = join(folder, id + '.mts');
    const functions = blocks.map((code, i) =>
      'export async function example' + i + '(ctx: AgentContext) {\n' + code + '\n}');
    writeFileSync(file, "import type { AgentContext } from '../src/types.js';\n" + functions.join('\n'));
    return file;
  });
  const config = ts.readConfigFile(join(sdk, 'tsconfig.json'), ts.sys.readFile);
  const project = ts.parseJsonConfigFileContent(config.config, ts.sys, sdk);
  const program = ts.createProgram([...project.fileNames, ...sources], {
    ...project.options, rootDir: sdk, outDir: undefined, declaration: false,
  });
  const errors = ts.getPreEmitDiagnostics(program);
  if (errors.length) throw new Error(ts.formatDiagnostics(errors, {
    getCurrentDirectory: () => sdk, getCanonicalFileName: s => s, getNewLine: () => '\n',
  }));
  for (const [i, file] of sources.entries()) {
    const source = program.getSourceFile(file)!;
    if (program.emit(source).emitSkipped) throw new Error('Не удалось собрать ' + file);
    const compiled = await import(/* @vite-ignore */ file.replace(/\.mts$/, '.mjs'));
    const guide = guides[i]!;
    guide.blocks.forEach((_, n) => examples.set(guide.id + '/' + n, compiled['example' + n]));
  }
}, 30000);

async function fixture() {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('В примере запрещена внешняя сеть'); }));
  const ctx = createTestContext({ inputFiles: {
    'brief.md': 'Доставка книг', 'notes.txt': '', 'sales.csv': 'count,price\n8,150\n',
    'label.png': await sharp({ create: { width: 40, height: 20, channels: 3, background: '#334455' } }).png().toBuffer(),
  } });
  // Сервисы изолированы. Для расчёта выполняется только фиксированный тестовый Python.
  const text = 'Количество: 8\nЦена: 150';
  ctx.documents.ocr = async () => ({ text, pages: [{ page: 1, text }], failedPages: [], durationMs: 1, cost: 0 });
  ctx.audio.enabled = true;
  ctx.audio.transcribe = async () => ({
    text: 'Привет. Спасибо.', durationSec: 4, noSpeech: false, unclearCount: 0,
    segments: [{ start: 0, end: 1, text: 'Привет.', speaker: 1 }, { start: 2, end: 4, text: 'Спасибо.', speaker: 2 }],
  });
  ctx.web.available = async () => true;
  ctx.web.search = async () => ['a', 'b'].map(id => ({ url: 'https://example.org/' + id, title: id, snippet: id }));
  ctx.web.extract = async ({ urls }) => [{ url: urls[0]!, text: 'Первая страница' }];
  ctx.embeddings.embed = async texts => {
    expect(texts.length).toBeLessThanOrEqual(32);
    return texts.map(() => Array(1536).fill(0));
  };
  Object.defineProperty(ctx.llm, 'available', { value: true });
  ctx.llm.chat = async (messages, options) => {
    if (!options?.json) return 'Оплата';
    if (JSON.stringify(messages).includes('этикетку')) return '{"order":"ABC"}';
    return JSON.stringify({
      title: 'Итог', formula: 'count * price',
      code: "rows = INPUT.get('tableRows', [INPUT['parameters']])\nRESULT = {'total': sum(int(r['count']) * int(r['price']) for r in rows), 'rows': len(rows)}",
    });
  };
  return ctx;
}

describe('Документация SDK', () => {
  it('покрывает весь каталог и содержит проверяемые блоки TypeScript', () => {
    expect(readdirSync(docs).sort()).toEqual(ids.map(id => id + '.md').sort());
    for (const { id, text, blocks } of guides) {
      expect(text).toContain('`' + id + '`');
      for (const section of ['Вход', 'Результат', 'Примеры', 'Ошибки и ограничения', 'Совместное использование', 'Как проверить']) {
        expect(text, id).toContain('## ' + section);
      }
      expect(blocks.length, id).toBeGreaterThanOrEqual(2);
      expect(text.match(/^```/gm)?.length).toBe(2 * blocks.length);
    }
  });

  for (const { id, blocks } of guides) {
    blocks.forEach((_, index) => {
      const key = id + '/' + index;
      it(key, async () => {
        const ctx = await fixture();
        const result = await examples.get(key)!(ctx);
        expect(result).toBeDefined();
        expect(fetch).not.toHaveBeenCalled();
        if (typeof result === 'string' && /\.(pdf|docx|txt|md)$/.test(result)) {
          expect((await ctx.files.readText(result)).trim()).not.toBe('');
        }
        if (key === 'ocr/2') expect(await ctx.files.readText('order.pdf')).toContain('1200');
        if (id === 'compute') expect(result).toMatchObject({ total: 1200 });
        if (key === 'embeddings/1') expect(result).toBe(35);
        if (key === 'web/1') expect(result).toMatchObject([{ snippetOnly: false }, { snippetOnly: true }]);
        if (key === 'rag/0') expect(result).toMatchObject({ file: 'brief.md' });
        if (key === 'audio/1') expect(await ctx.files.readText('meeting.txt')).toContain('Спикер 2');
      });
    });
  }

  it('при пропуске страницы не запускает расчёт и выпуск PDF', async () => {
    const ctx = await fixture();
    ctx.documents.ocr = async () => ({ text: '', pages: [{ page: 1, text: '', error: 'Ошибка' }], failedPages: [1], cost: null, durationMs: 10 });
    const calculate = vi.spyOn(ctx.compute, 'calculate');
    const pdf = vi.spyOn(ctx.documents, 'pdf');
    await expect(examples.get('ocr/2')!(ctx)).rejects.toThrow('Проверьте пропуски OCR');
    expect(calculate).not.toHaveBeenCalled();
    expect(pdf).not.toHaveBeenCalled();
  });
});
