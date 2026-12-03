import { describe, expect, it } from 'vitest';
import { normalizeInput } from '../src/input';
import { finalizePlan } from '../src/plan';
import { reportBlocks } from '../src/report/blocks';
import { renderDocx } from '../src/report/docx';
import { buildReport, MAX_SUMMARY_CHARS } from '../src/report/model';
import { renderPdf } from '../src/report/pdf';
import { SourceRegistry } from '../src/sources';
import { fallbackSynthesis, validateSynthesis } from '../src/synthesis';
import type { QueryLogEntry } from '../src/types';
import { createTestContext } from '@office/agent-sdk/testing';

function scenario(count: number) {
  const settings = normalizeInput({ topic: 'Защита кабелей на дне моря' });
  const plan = finalizePlan(null, settings, 'языковая модель недоступна');
  const registry = new SourceRegistry();
  const cited: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const s = registry.add({ url: `https://example${i}.org/page`, title: `Источник ${i}`, snippet: 'текст' }, { group: 'web', lang: 'ru', question: 0 })!;
    cited.push(s.id);
  }
  const sources = registry.all();
  const synthesis = validateSynthesis(
    {
      summary: { found: 'Найдено.', keyFindings: [{ text: 'Вывод', sources: cited.slice(0, 1) }, { text: 'Без ссылки', sources: [999] }] },
      sections: [
        { title: 'Раздел А', paragraphs: [{ text: 'Абзац со ссылкой [S1] и [S77]', sources: cited.slice(0, 2) }, { text: 'Выдумка', sources: [] }] },
        { title: 'Пустой', paragraphs: [{ text: 'нет ссылок', sources: [5000] }] },
        { title: 'Раздел Б', paragraphs: [], table: { title: 'Таблица', columns: ['A', 'B'], rows: [['1', '2', 'лишнее']], sources: cited.slice(0, 1) } },
      ],
      reliability: [{ id: cited[0], level: 'высокая', reason: 'причина' }],
      manualSearch: ['каталоги выставок.'],
    },
    sources,
  );
  const queries: QueryLogEntry[] = plan.questions.map((q, i) => ({ composed: i + 1, sentOrder: i + 1, text: q.text, lang: q.lang, group: q.group, service: 'Сервис 1 · Tavily', status: 'ok', found: 1, note: '' }));
  const report = buildReport({ settings, plan, synthesis, sources, queries, notices: ['Поисковые сервисы не ответили: 3 из 20 вопросов без ответа.'], domainsByGroup: {}, date: new Date('2026-12-02T10:00:00Z') });
  return { report, synthesis, sources };
}

describe('validateSynthesis', () => {
  it('удаляет утверждения без валидных источников и пустые разделы, сдвигает надёжность не больше чем на ступень', () => {
    const { synthesis } = scenario(3);
    expect(synthesis.sections.map((s) => s.title)).toEqual(['Раздел А', 'Раздел Б']);
    expect(synthesis.sections[0]!.paragraphs).toHaveLength(1);
    expect(synthesis.keyFindings).toHaveLength(1);
    expect(synthesis.sections[1]!.tables[0]!.rows[0]).toEqual(['1', '2']);
    // example0.org — неизвестный сайт («низкая»); модель просит «высокая», но сдвиг только на одну ступень
    expect(synthesis.ratings.get(1)!.level).toBe('средняя');
  });

  it('отбрасывает разделы с заголовками удалённых разделов и не знает поля gaps', () => {
    const { sources } = scenario(2);
    const synthesis = validateSynthesis(
      {
        summary: { found: 'Итог.', keyFindings: [] },
        sections: [
          { title: 'Что не удалось найти', paragraphs: [{ text: 'Нет данных', sources: [1] }] },
          { title: 'Журнал поисковых вопросов', paragraphs: [{ text: 'Вопросы', sources: [1] }] },
          { title: 'Обнаружение', paragraphs: [{ text: 'Радары', sources: [1] }] },
        ],
        gaps: ['Нет цен'],
        manualSearch: ['реестр закупок'],
      },
      sources,
    );
    expect(synthesis.sections.map((x) => x.title)).toEqual(['Обнаружение']);
    expect(synthesis).not.toHaveProperty('gaps');
    expect(synthesis.manualSearch).toEqual(['реестр закупок']);
  });

  it('запасное сведение: дубли фактов объединены, у всех абзацев есть источник', () => {
    const { sources } = scenario(2);
    const fb = fallbackSynthesis(sources, [
      { text: 'Один и тот же факт', sources: [1], question: 0 },
      { text: 'один и тот же факт!', sources: [2], question: 1 },
    ]);
    expect(fb.simplified).toBe(true);
    expect(fb.sections.flatMap((s) => s.paragraphs)).toHaveLength(1);
  });
});

describe('buildReport', () => {
  it('нумерует процитированные источники, чистит номера в тексте и ставит «данных мало»', () => {
    const { report } = scenario(3);
    expect(report.sources.map((s) => s.n)).toEqual([1, 2]);
    expect(report.sources.every((s) => s.url.startsWith('https://') && ['высокая', 'средняя', 'низкая'].includes(s.reliability))).toBe(true);
    expect(report.sections[0]!.paragraphs[0]).toEqual({ text: 'Абзац со ссылкой [1] и', refs: [1, 2] });
    expect(report.summary.lowData).toBe(true);
    expect(report.summary.found).toContain('Открытых данных по теме мало');
    expect(report.summary.sections).not.toContain('Что не удалось найти');
    expect(report.summary.notices).toEqual(['Поисковые сервисы не ответили: 3 из 20 вопросов без ответа.']);
    expect(report).not.toHaveProperty('notFound');
    expect(report).not.toHaveProperty('queries');
  });

  it('совет сведения «где искать дальше» попадает в дополнительные источники без дублей', () => {
    const { report } = scenario(3);
    expect(report.suggestions).toContain('каталоги выставок');
    expect(report.suggestions.filter((s) => s === 'каталоги выставок')).toHaveLength(1);
    expect(report.suggestions.length).toBeLessThanOrEqual(14);
    expect(report.suggestions.join('\n')).not.toMatch(/\[S\d/);
  });

  it('если вопросы не отправлялись, сводка говорит «Поиск не выполнялся», а не «данных мало»', () => {
    const { synthesis, sources } = scenario(3);
    const settings = normalizeInput({ topic: 'Защита кабелей на дне моря' });
    const plan = finalizePlan(null, settings);
    const queries: QueryLogEntry[] = plan.questions.map((q, i) => ({ composed: i + 1, sentOrder: 0, text: q.text, lang: q.lang, group: q.group, service: '', status: 'skipped', found: 0, note: '' }));
    const report = buildReport({ settings, plan, synthesis, sources, queries, notices: ['Поиск не выполнялся: поисковый сервис не подключён.'], domainsByGroup: {}, date: new Date() });
    expect(report.summary.found).toContain('Поиск не выполнялся');
    expect(report.summary.found).not.toContain('Открытых данных по теме мало');
  });

  it('ограничения запуска: не больше трёх, до 200 символов, без ссылок вида [S<n>]', () => {
    const { synthesis, sources } = scenario(3);
    const settings = normalizeInput({ topic: 'Защита кабелей на дне моря' });
    const notices = ['А', 'Б', 'В', 'Г', 'Д'];
    const report = buildReport({ settings, plan: finalizePlan(null, settings), synthesis, sources, queries: [], notices, domainsByGroup: {}, date: new Date() });
    expect(report.summary.notices).toHaveLength(3);
    const long = buildReport({ settings, plan: finalizePlan(null, settings), synthesis, sources, queries: [], notices: [`Г ${'длинно '.repeat(60)}`], domainsByGroup: {}, date: new Date() });
    expect(long.summary.notices[0]!.length).toBeLessThanOrEqual(200);
  });

  it('не портит данные в тексте: «S400», «[2022]» остаются, убираются только ссылки вида [S<n>]', () => {
    const { sources } = scenario(2);
    const synthesis = validateSynthesis(
      { summary: { found: 'Итог.', keyFindings: [] }, sections: [{ title: 'Раздел', paragraphs: [{ text: 'Комплекс S400 в отчёте [2022] [S2] [S999]', sources: [1] }] }] },
      sources,
    );
    const settings = normalizeInput({ topic: 'Тема из слов' });
    const report = buildReport({ settings, plan: finalizePlan(null, settings), synthesis, sources, queries: [], notices: [], domainsByGroup: {}, date: new Date() });
    expect(report.sections[0]!.paragraphs[0]!.text).toBe('Комплекс S400 в отчёте [2022]');
  });

  it('длина краткой сводки ограничена, лишние выводы отбрасываются', () => {
    const { report, sources } = scenario(12);
    const long = validateSynthesis(
      {
        summary: { found: 'Итог.', keyFindings: Array.from({ length: 6 }, (_, i) => ({ text: `Вывод ${i} ${'слово '.repeat(70)}`, sources: [1] })) },
        sections: [{ title: 'Раздел', paragraphs: [{ text: 'Текст', sources: [1] }] }],
      },
      sources,
    );
    const capped = buildReport({ settings: normalizeInput({ topic: 'Тема из слов' }), plan: finalizePlan(null, normalizeInput({ topic: 'Тема из слов' })), synthesis: long, sources, queries: [], notices: ['Первое ограничение.', 'Второе ограничение.'], domainsByGroup: {}, date: new Date() });
    const size = capped.summary.found.length + capped.summary.notices.join(' ').length + capped.summary.searched.length + capped.summary.findings.reduce((n, f) => n + f.text.length, 0);
    expect(size).toBeLessThanOrEqual(MAX_SUMMARY_CHARS);
    expect(capped.summary.notices).toEqual(['Первое ограничение.', 'Второе ограничение.']);
    expect(capped.summary.findings.length).toBeLessThan(6);
    expect(report.sources.length).toBe(2);
  });
});

describe('рендер docx и pdf', () => {
  it('оба файла содержат одинаковые разделы, сводка идёт раньше подробной части, ссылки на месте', async () => {
    const { report } = scenario(3);
    const blocks = reportBlocks(report);
    expect(blocks.findIndex((b) => b.kind === 'pageBreak')).toBeGreaterThan(blocks.findIndex((b) => b.kind === 'heading' && b.text === 'Краткая сводка'));
    const ctx = createTestContext();
    await ctx.files.write('r.docx', await renderDocx(blocks, { title: report.title }));
    await ctx.files.write('r.pdf', await renderPdf(blocks, { title: report.title }));
    const docx = await ctx.files.readText('r.docx');
    const pdf = await ctx.files.readText('r.pdf');
    const norm = (s: string) => s.replace(/\s+/g, ' ');
    for (const heading of ['Краткая сводка', 'Раздел А', 'Раздел Б', 'Где искали', 'Предлагаемые дополнительные источники', 'Источники']) {
      expect(norm(docx)).toContain(heading);
      expect(norm(pdf)).toContain(heading);
    }
    // удалённые разделы не выводятся ни в блоках, ни в файлах
    for (const removed of ['Что не удалось найти', 'Журнал поисковых вопросов']) {
      expect(blocks.some((b) => b.kind === 'heading' && b.text === removed)).toBe(false);
      expect(norm(docx)).not.toContain(removed);
      expect(norm(pdf)).not.toContain(removed);
    }
    // ограничения запуска — в начале сводки, до разделов отчёта
    for (const text of [norm(docx), norm(pdf)]) {
      expect(text).toContain('Ограничения запуска');
      expect(text.indexOf('Ограничения запуска')).toBeLessThan(text.indexOf('Разделы отчёта'));
    }
    expect(norm(docx).lastIndexOf('Раздел А')).toBeGreaterThan(norm(docx).indexOf('Главные выводы'));
    expect(pdf).toContain('https://example0.org/page');
    expect(norm(docx)).toContain('Надёжность');
  });
});
