import { createTestContext } from '@office/agent-sdk/testing';
import { describe, expect, it } from 'vitest';
import { normalizeInput } from '../src/input';
import { finalizePlan } from '../src/plan';
import { appendixSources, assembleReport, fallbackBody, leadOf, sanitizeReport, stripCitations } from '../src/report/compose';
import { diagramFromCode, parseDiagram } from '../src/report/diagrams';
import { parseInline, parseMarkdown } from '../src/report/markdown';
import { renderPdf } from '../src/report/pdf';
import { SourceRegistry } from '../src/sources';
import { fallbackReport } from '../src/synthesis';
import { synthMarkdown } from './helpers';

function sources(count: number) {
  const registry = new SourceRegistry();
  for (let i = 0; i < count; i += 1) {
    registry.add({ url: `https://example${i}.org/page`, title: `Источник ${i}`, snippet: 'текст' }, { group: 'web', lang: 'ru', question: 0 });
  }
  return registry.all();
}

const promptFor = (list: ReturnType<typeof sources>) => list.map((s) => `[S${s.id}] ${s.title} — ${s.url}`).join('\n');

describe('парсер Markdown', () => {
  it('разбирает заголовки, цитату, вложенные списки, таблицу, код и разделитель', () => {
    const blocks = parseMarkdown(
      [
        '# Заголовок',
        '> Коротко: **главное**.',
        '',
        '## Раздел',
        'Абзац со [ссылкой](https://a.org/x) и `кодом`,',
        'продолжение абзаца.',
        '',
        '- пункт 1',
        '  - вложенный',
        '- пункт 2',
        '',
        '1. первый',
        '2. второй',
        '',
        '| A | B |',
        '|:--|--:|',
        '| 1 | 2 |',
        '',
        '```flow',
        '{}',
        '```',
        '---',
      ].join('\n'),
    );
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'quote', 'heading', 'paragraph', 'list', 'list', 'table', 'code', 'hr']);
    const list = blocks[4] as Extract<(typeof blocks)[number], { type: 'list' }>;
    expect(list.items).toHaveLength(2);
    expect(list.items[0]!.children?.items).toHaveLength(1);
    const table = blocks[6] as Extract<(typeof blocks)[number], { type: 'table' }>;
    expect(table.align).toEqual(['left', 'right']);
    expect((blocks[7] as { lang: string }).lang).toBe('flow');
  });

  it('разбирает жирный, курсив, код и ссылки внутри строки, не ломая snake_case', () => {
    expect(parseInline('**жир** и *курс* и [т](https://x.org) и snake_case_name')).toEqual([
      { type: 'strong', children: [{ type: 'text', text: 'жир' }] },
      { type: 'text', text: ' и ' },
      { type: 'em', children: [{ type: 'text', text: 'курс' }] },
      { type: 'text', text: ' и ' },
      { type: 'link', href: 'https://x.org', children: [{ type: 'text', text: 'т' }] },
      { type: 'text', text: ' и snake_case_name' },
    ]);
  });
});

describe('диаграммы', () => {
  it('корректные chart и flow рисуются в SVG, подписи экранируются', () => {
    const flow = diagramFromCode('flow', '{"nodes":[{"id":"a","label":"Вход <x>"},{"id":"b","label":"Выход"}],"edges":[{"from":"a","to":"b"},{"from":"b","to":"a","label":"повтор"}]}');
    expect(flow?.svg).toMatch(/^<svg /);
    expect(flow?.svg).toContain('Вход &lt;x&gt;');
    for (const spec of [
      '{"type":"bar","labels":["A","B"],"series":[{"name":"s","values":[1,2]}]}',
      '{"type":"line","labels":["2023","2024"],"series":[{"name":"s","values":[1,3]}]}',
      '{"type":"pie","labels":["A","B"],"values":[30,70]}',
      '{"type":"timeline","items":[{"date":"2023","text":"старт"},{"date":"2024","text":"рост"}]}',
    ]) {
      expect(diagramFromCode('chart', spec)?.svg).toMatch(/^<svg /);
    }
  });

  it('некорректные блоки отбрасываются', () => {
    expect(parseDiagram('chart', 'не json')).toBeNull();
    expect(parseDiagram('chart', '{"type":"bar","labels":["A"],"series":[{"values":["много"]}]}')).toBeNull();
    expect(parseDiagram('flow', '{"nodes":[{"id":"a"}],"edges":[]}')).toBeNull();
    expect(parseDiagram('chart', '{"type":"radar","labels":["A"],"series":[{"values":[1]}]}')).toBeNull();
  });
});

describe('чистка отчёта модели', () => {
  it('убирает сноски, но не трогает годы, «S400» и ссылки', () => {
    expect(stripCitations('Факт [1]. Ещё [2, 3] и [S4]; комплекс S400 в [2022] году, [текст](https://a.org).')).toBe(
      'Факт. Ещё и; комплекс S400 в [2022] году, [текст](https://a.org).',
    );
  });

  it('оставляет только ссылки на найденные источники, выкидывает битые диаграммы и свой раздел «Источники»', () => {
    const list = sources(3);
    const clean = sanitizeReport(synthMarkdown(promptFor(list)), list, 'Запасной заголовок');
    expect(clean.title).toBe('Как защищаются от малых дронов');
    expect(clean.body).not.toMatch(/^# /m);
    expect(clean.body).not.toMatch(/\[\d+(, \d+)*\]|\[S\d+\]/);
    expect(clean.body).not.toContain('invented.example.com');
    expect(clean.body).toContain('Выдуманная ссылка не должна остаться');
    expect(clean.body).toContain('[открытом обзоре](https://example0.org/page)');
    expect(clean.body).not.toContain('Источники');
    expect(clean.body).not.toContain('много');
    expect(clean.body).toContain('Дальность, км');
    expect(clean.body).toContain('```flow');
    expect(clean.linked).toEqual(['https://example0.org/page', 'https://example1.org/page']);
    expect(leadOf(clean.body)).toMatch(/^Основу обороны составляют/);
  });

  it('приложение: сначала источники со ссылками в тексте, затем остальные из основы отчёта; компактный список', () => {
    const list = sources(4);
    const picked = appendixSources(list, ['https://example2.org/page'], [1, 2, 3]);
    expect(picked.map((s) => s.id)).toEqual([3, 1, 2]);
    const doc = assembleReport({ title: 'Заголовок', body: '> Коротко.\n\nТекст.', notices: ['Часть запросов без ответа.'], sources: picked });
    expect(doc.markdown).toMatch(/^# Заголовок\n/);
    expect(doc.markdown).toContain('*Примечание: Часть запросов без ответа.*');
    expect(doc.markdown).toContain('## Источники\n\n1. [Источник 2](https://example2.org/page) — example2.org');
    expect(doc.markdown).not.toMatch(/Надёжность|Почему так|Где искали/);
    expect(doc.lead).toBe('Коротко.');
  });

  it('запасной отчёт без модели: честный короткий ответ и версии для проверки', () => {
    const settings = normalizeInput({ topic: 'Защита кабелей на дне моря' });
    const plan = { ...finalizePlan(null, settings), hypotheses: [{ id: 'H1', title: 'Версия А', thesis: 'Суть версии', verifyWhat: ['патенты'] }] };
    const noSearch = fallbackReport({ settings, plan, sources: [], facts: [], searchRan: false });
    expect(noSearch.simplified).toBe(true);
    expect(noSearch.body).toContain('Поиск не выполнялся');
    expect(noSearch.body).toContain('## Версии для проверки');
    const list = sources(2);
    const noModel = fallbackReport({ settings, plan, sources: list, facts: [{ text: 'Факт о кабелях', sources: [1], question: 0 }], searchRan: true });
    expect(noModel.body).toContain('Факт о кабелях ([example0.org](https://example0.org/page))');
    expect(noModel.basis).toEqual([1]);
  });
});

describe('PDF из Markdown', () => {
  it('сохраняет длинный заголовок целиком в Markdown, PDF и при сбое модели', async () => {
    const title = 'Сравнение электронных библиотек разных стран и форматов изданий для чтения на мобильных устройствах, ' +
      'особенности каталогизации и долгосрочного хранения редких книг';
    const clean = sanitizeReport('# ' + title + '\n\nТекст', [], 'Запасной');
    expect(clean.title).toBe(title);
    expect(sanitizeReport('Текст', [], title).title).toBe(title);
    const doc = assembleReport({ title: clean.title, body: clean.body, notices: [], sources: [] });
    expect(doc.markdown).toContain('# ' + title);
    const ctx = createTestContext();
    await ctx.files.write('long.pdf', await renderPdf(doc.markdown, { title, date: new Date() }));
    expect((await ctx.files.readText('long.pdf')).replace(/\s/g, '')).toContain(title.replace(/\s/g, ''));
  });

  it('различает пропущенный поиск и отсутствие подключения', () => {
    const { body } = fallbackBody({ sources: [], facts: [], hypotheses: [], assumptions: [], reason: 'no-search', searchConnected: true });
    expect(body).not.toContain('не подключён');
  });

  it('содержит заголовок, текст, таблицу, ссылки и список источников; диаграммы не ломают рендер', async () => {
    const list = sources(3);
    const clean = sanitizeReport(synthMarkdown(promptFor(list)), list, 'Запасной');
    const doc = assembleReport({ title: clean.title, body: clean.body, notices: [], sources: appendixSources(list, clean.linked, [1, 2, 3]) });
    const ctx = createTestContext();
    await ctx.files.write('r.pdf', await renderPdf(doc.markdown, { title: doc.title, date: new Date('2026-12-07') }));
    const pdf = (await ctx.files.readText('r.pdf')).replace(/\s+/g, ' ');
    for (const text of ['Как защищаются от малых дронов', '7 декабря 2026', 'Радиоэлектронная борьба', 'Сетевой перехватчик', 'Источники', 'Источник 0 — example0.org']) {
      expect(pdf).toContain(text);
    }
    expect(pdf.indexOf('Кинетические средства')).toBeLessThan(pdf.lastIndexOf('Источники'));
    expect(pdf.match(/Источники/g)).toHaveLength(1);
    expect(pdf).not.toMatch(/\[S\d+\]/);
  });
});
