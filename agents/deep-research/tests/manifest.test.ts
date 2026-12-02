import { validateManifest } from '@office/agent-sdk';
import { describe, expect, it } from 'vitest';
import manifest from '../agent.json';

describe('манифест агента', () => {
  it('проходит схему SDK', () => {
    expect(validateManifest(manifest)).toEqual([]);
  });

  it('обязательна только тема; глубина — enum с умолчанием, языки необязательны', () => {
    expect(manifest.input.required).toEqual(['topic']);
    expect(manifest.input.properties.topic.format).toBe('textarea');
    expect(manifest.input.properties.depth.enum).toContain(manifest.input.properties.depth.default);
    expect(manifest.input.properties.depth.default).toBe('Краткая сводка и подробный отчёт');
    expect(manifest.input.properties.languages.type).toBe('string');
  });

  it('не выдаёт журнал поиска, журнал вопросов и «что не удалось найти»', () => {
    const keys = Object.keys(manifest.output.properties);
    for (const removed of ['queries', 'notFound', 'researchLog']) expect(keys).not.toContain(removed);
    expect(keys.slice(0, 2)).toEqual(['report', 'reportPdf']);
    expect(JSON.stringify(manifest)).not.toMatch(/Журнал|Что не удалось найти/);
  });

  it('объявляет файлы отчёта и секреты поиска', () => {
    expect(manifest.output.properties.report.format).toBe('file');
    expect(manifest.output.properties.reportPdf.format).toBe('file');
    expect(manifest.secrets.map((s) => s.key)).toEqual(['SEARCH_API_KEY', 'SEARCH_API_KEY_2']);
    expect(manifest.limits.runTimeoutSec).toBe(300);
  });
});
