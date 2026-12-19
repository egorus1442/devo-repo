import { describe, it, expect } from 'vitest';
import { createTestContext } from '../src/testing.js';
import { validateManifest } from '../src/manifest.js';
import type { DocumentSpec } from '../src/documents/document.js';

describe('Панель инструментов', () => {
  it('формирует PDF и DOCX из одного документа с таблицей, диаграммой и колонтитулами', async () => {
    const ctx = createTestContext();
    const spec: DocumentSpec = {
      style: { textColor: '#343434', orientation: 'landscape' },
      header: { text: 'Компания' },
      footer: { pageNumbers: true },
      toc: true,
      content: [
        { type: 'heading', text: 'Отчёт' },
        { type: 'table', data: [[{ text: 'Данные', colSpan: 2 }], ['Итого', 25]] },
        { type: 'chart', chart: 'bar', data: { labels: ['А', 'Б'], series: [{ name: 'Дни', values: [1, 2] }] } },
      ],
    };
    const pdf = await ctx.documents.pdf(spec);
    expect(pdf.toString('ascii', 0, 4)).toBe('%PDF');
    const docx = await ctx.documents.docx(spec);
    await ctx.files.write('report.docx', docx);
    expect(await ctx.documents.read('report.docx')).toContain('Итого');
  });
  it('сохраняет старые манифесты и проверяет новые декларации', () => {
    const manifest = {
      schemaVersion: 1,
      slug: 'test-app',
      name: 'Test',
      description: 'Test',
      input: { type: 'object', properties: {} },
      output: { type: 'object', properties: {} },
    };
    expect(validateManifest(manifest)).toEqual([]);
    expect(validateManifest({ ...manifest, capabilities: ['audio', 'documents.pdf'] })).toEqual([]);
    expect(validateManifest({ ...manifest, capabilities: ['missing'] })).not.toEqual([]);
  });
});
