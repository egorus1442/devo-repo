import { validateManifest } from '@office/agent-sdk';
import { describe, expect, it } from 'vitest';
import manifest from '../agent.json';

describe('манифест агента', () => {
  it('проходит схему SDK', () => {
    expect(validateManifest(manifest)).toEqual([]);
  });

  it('обязательна только тема; поддержаны вложения файлов/фото, глубина с умолчанием и языки', () => {
    expect(manifest.input.required).toEqual(['topic']);
    expect(manifest.input.properties.topic.format).toBe('textarea');
    expect(manifest.input.properties.attachments.type).toBe('array');
    expect(manifest.input.properties.attachments.items?.format).toBe('file');
    expect(manifest.input.properties.depth.enum).toContain(manifest.input.properties.depth.default);
    expect(manifest.input.properties.depth.default).toBe('Краткая сводка и подробный отчёт');
    expect(manifest.input.properties.languages.type).toBe('string');
  });

  it('не выдаёт побочные таблицы поиска в manifest.output и не упоминает Serper', () => {
    const keys = Object.keys(manifest.output.properties);
    for (const removed of ['queries', 'notFound', 'researchLog', 'searchedWhere', 'sources', 'stats']) {
      expect(keys).not.toContain(removed);
    }
    expect(keys.slice(0, 2)).toEqual(['reportPdf', 'reportMd']);
    expect(keys).not.toContain('report');
    expect(JSON.stringify(manifest)).not.toMatch(/Журнал|Что не удалось найти|Serper|docx/i);
  });

  it('объявляет файлы отчёта (PDF и Markdown), ключи Tavily и таймаут 7200 секунд', () => {
    expect(manifest.output.properties.reportPdf.format).toBe('file');
    expect(manifest.output.properties.reportMd.format).toBe('file');
    expect(manifest.output.properties.markdown.type).toBe('string');
    expect(manifest.secrets.map((s) => s.key)).toEqual([
      'SEARCH_API_KEY',
      'SEARCH_API_KEY_2',
      'TELEGRAM_BOT_TOKEN',
      'TELEGRAM_ALLOWED_USERS',
    ]);
    expect(manifest.limits.runTimeoutSec).toBe(7200);
  });
});
