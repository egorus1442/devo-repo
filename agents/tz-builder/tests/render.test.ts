import { describe, expect, it } from 'vitest';
import { createTestContext } from '@office/agent-sdk/testing';
import {
  TZ_SECTIONS,
  buildMarkdown,
  countWords,
  diffStates,
  limitWords,
  markdownToPdf,
  openQuestionsTable,
  parseServiceBlock,
  pdfSafeText,
  readServiceBlock,
  serviceBlock,
  stripServiceBlock,
  textEdits,
  versionFileNames,
  writeVersionFiles,
} from '../src/render/index';
import { SECTION_ORDER, type DocMeta, type InterviewState, type SectionId, type TzDocument } from '../src/types';

function makeState(over: Partial<InterviewState> = {}): InterviewState {
  const sections = Object.fromEntries(
    SECTION_ORDER.map((id) => [id, { status: 'done', clarifyStreak: 0, askedKeys: [] }]),
  ) as unknown as InterviewState['sections'];
  return {
    version: 1,
    status: 'review',
    round: 0,
    turns: [],
    sections,
    openQuestions: [],
    contradictions: [],
    facts: [],
    history: [{ version: 1, date: '2026-12-18T10:00:00.000Z', author: 'Анна', changes: ['Первая версия'] }],
    task: 'Агент для поддержки',
    ingested: [],
    queue: [],
    draftRequested: false,
    askedTerms: [],
    ...over,
  } as InterviewState;
}

function makeDoc(over: Partial<TzDocument> = {}): TzDocument {
  return {
    title: 'ТЗ: агент поддержки',
    problem: 'Операторы тратят **много времени** на типовые вопросы.',
    users: '- Клиенты\n- Операторы',
    scenarios: '1. Клиент пишет вопрос\n2. Агент отвечает',
    boundaries: 'Не меняет заказы.',
    data: 'База знаний.',
    integrations: 'CRM.',
    metrics: 'Ответ за 30 секунд.',
    escalation: 'Передача оператору.',
    acceptance: 'Агент отвечает на 9 из 10 вопросов.',
    risks: '',
    summary: 'Кратко для разработчика.',
    ...over,
  };
}

const META: DocMeta = { status: 'Черновик', version: 1, date: '2026-12-18T10:00:00.000Z', author: 'Анна' };

function fact(id: string, text: string, section: SectionId = 'problem') {
  return { id, section, text, source: 'dialog' as const };
}

describe('buildMarkdown', () => {
  it('содержит 11 разделов по порядку', () => {
    const md = buildMarkdown(makeDoc(), META, makeState());
    expect(TZ_SECTIONS).toHaveLength(11);
    let pos = -1;
    for (const s of TZ_SECTIONS) {
      const at = md.indexOf(`## ${s.num}. ${s.title}`);
      expect(at).toBeGreaterThan(pos);
      pos = at;
    }
    expect(md.indexOf('## Приложение. История версий')).toBeGreaterThan(pos);
    expect(md.startsWith('# ТЗ: агент поддержки')).toBe(true);
  });

  it('показывает статус, версию, дату и автора; пустой раздел помечен', () => {
    const draft = buildMarkdown(makeDoc({ boundaries: '' }), META, makeState());
    expect(draft).toContain('**Черновик**');
    expect(draft).toContain('18.12.2026');
    expect(draft).toContain('Анна');
    expect(draft).toContain('_Не заполнено: см. открытые вопросы._');
    expect(buildMarkdown(makeDoc(), { ...META, status: 'Подтверждено' }, makeState())).toContain('**Подтверждено**');
  });

  it('в разделе 10 сначала риски, потом таблица', () => {
    const state = makeState({
      openQuestions: [{ id: 'q1', section: 'data', text: 'Где хранится база?', blocker: false, reason: 'Нужен доступ' }],
    });
    const md = buildMarkdown(makeDoc({ risks: 'Риск: нет доступа.' }), META, state);
    expect(md.indexOf('Риск: нет доступа.')).toBeLessThan(md.indexOf('### Открытые вопросы'));
    expect(md.indexOf('### Открытые вопросы')).toBeLessThan(md.indexOf('| Где хранится база?'));
  });
});

describe('openQuestionsTable', () => {
  it('блокеры сверху, | и переводы строк экранируются', () => {
    const state = makeState({
      openQuestions: [
        { id: 'a', section: 'data', text: 'Обычный', blocker: false, reason: 'r1' },
        { id: 'b', section: 'integrations', text: 'Блок а|б\nвторая строка', blocker: true, reason: 'r2' },
      ],
    });
    const lines = openQuestionsTable(state).split('\n');
    expect(lines[0]).toBe('| Вопрос | Раздел | Блокер | Почему важно |');
    expect(lines[2]).toBe('| Блок а\\|б вторая строка | Интеграции | да | r2 |');
    expect(lines[3]).toBe('| Обычный | Данные и знания | нет | r1 |');
  });

  it('пусто → «Открытых вопросов нет.»', () => {
    expect(openQuestionsTable(makeState())).toBe('Открытых вопросов нет.');
  });
});

describe('служебный блок', () => {
  it('round-trip без lastHits, `-->` в фактах не ломает блок', () => {
    const state = makeState({
      facts: [fact('f1', 'Текст с --> и -- внутри <!-- x -->'), fact('f2', 'Обычный')],
      lastHits: [{ docId: 'd', chunkIndex: 0, text: 'секрет RAG' }],
    });
    const md = buildMarkdown(makeDoc(), META, state);
    expect(md).not.toContain('секрет RAG');
    const expected = { ...state };
    delete expected.lastHits;
    expect(parseServiceBlock(md)).toEqual(expected);
    expect(serviceBlock(state).slice('<!-- '.length, -' -->'.length)).not.toContain('--');
  });

  it('stripServiceBlock убирает блок; битый JSON и чужая форма → null', () => {
    const md = buildMarkdown(makeDoc(), META, makeState());
    const stripped = stripServiceBlock(md);
    expect(stripped).not.toContain('tz-builder:state');
    expect(stripped).toContain('## 11. Краткое резюме для разработчика');
    expect(parseServiceBlock('<!-- tz-builder:state {oops -->')).toBeNull();
    expect(parseServiceBlock('<!-- tz-builder:state {"a":1} -->')).toBeNull();
    expect(parseServiceBlock('просто текст')).toBeNull();
  });

  it('блок хранит выпущенный текст: textEdits находит ручные правки, шапку и историю версий не считает', () => {
    const md = buildMarkdown(makeDoc({ boundaries: '- Не оформляет возвраты.\n- Не обещает сроки доставки.' }), META, makeState());
    const block = readServiceBlock(md)!;
    expect(block.visibleText).toBe(stripServiceBlock(md));
    expect(textEdits(block.visibleText!, stripServiceBlock(md))).toEqual([]);

    const edited = stripServiceBlock(md)
      .replace('- Не обещает сроки доставки.', '- Не обещает точные сроки доставки.')
      .replace('- Статус: **Черновик**', '- Статус: **Подтверждено**')
      .replace('## Приложение. История версий', '## Приложение. История версий\n\n- ручная заметка');
    expect(textEdits(block.visibleText!, edited)).toEqual([
      'Добавлено (Границы: что агент не делает): - Не обещает точные сроки доставки.',
      'Удалено (Границы: что агент не делает): - Не обещает сроки доставки.',
    ]);
  });
});

describe('writeVersionFiles', () => {
  it('пишет MD/DOCX/PDF/changelog; DOCX и PDF без служебного блока', async () => {
    const ctx = createTestContext();
    const state = makeState({ facts: [fact('f1', 'Факт')] });
    const doc = makeDoc({ summary: 'Резюме для разработчика про оператора.' });
    const res = await writeVersionFiles(ctx.files, doc, META, state);
    expect(res).toMatchObject({ md: 'ТЗ_v1.md', docx: 'ТЗ_v1.docx', pdf: 'ТЗ_v1.pdf', changelog: 'changelog.md' });
    expect(res.markdown).not.toContain('tz-builder:state');

    const md = await ctx.files.readText('ТЗ_v1.md');
    expect(parseServiceBlock(md)).not.toBeNull();

    const docx = await ctx.files.readText('ТЗ_v1.docx');
    expect(docx).not.toContain('tz-builder:state');
    expect(docx).toContain('Проблема и цель');
    expect(docx).toContain('Краткое резюме для разработчика');

    const pdfBuf = await ctx.files.read('ТЗ_v1.pdf');
    expect(pdfBuf.subarray(0, 4).toString()).toBe('%PDF');
    const pdf = await ctx.files.readText('ТЗ_v1.pdf');
    expect(pdf).toContain('Проблема и цель');
    expect(pdf).toContain('оператора');
    expect(pdf).not.toContain('tz-builder:state');

    expect(await ctx.files.readText('changelog.md')).toContain('# История версий ТЗ');
  });

  it('итоговая версия получает суффикс _итог', async () => {
    const ctx = createTestContext();
    const res = await writeVersionFiles(ctx.files, makeDoc(), { ...META, status: 'Подтверждено', version: 3 }, makeState({ version: 3 }));
    expect(res.pdf).toBe('ТЗ_v3_итог.pdf');
  });
});

describe('markdownToPdf', () => {
  it('рисует таблицы, списки и не включает служебный блок', async () => {
    const md = buildMarkdown(
      makeDoc(),
      META,
      makeState({ openQuestions: [{ id: 'q', section: 'data', text: 'Вопрос', blocker: true, reason: 'Причина' }] }),
    );
    const buf = await markdownToPdf(md);
    expect(buf.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('стрелки и галочки, которых нет в шрифте PDF, заменяются, а не превращаются в квадраты', () => {
    expect(pdfSafeText('Когда клиент пишет → агент отвечает→директор получает')).toBe('Когда клиент пишет — агент отвечает — директор получает');
    expect(pdfSafeText('✓ готово, ✗ нет')).toBe('+ готово, − нет');
  });
});

describe('versions', () => {
  it('имена файлов', () => {
    expect(versionFileNames(2, false).md).toBe('ТЗ_v2.md');
    expect(versionFileNames(3, true).pdf).toBe('ТЗ_v3_итог.pdf');
  });

  it('diffStates: первая версия', () => {
    expect(diffStates(null, makeState())).toEqual(['Первая версия']);
  });

  it('diffStates: добавление, изменение, удаление факта, вопросы', () => {
    const q = (id: string) => ({ id, section: 'data' as const, text: `Вопрос ${id}`, blocker: false, reason: 'r' });
    const prev = makeState({ facts: [fact('a', 'Старый'), fact('b', 'Удаляемый')], openQuestions: [q('q1')] });
    const next = makeState({
      facts: [fact('a', 'Новый текст'), fact('c', 'Добавленный', 'users')],
      openQuestions: [q('q2')],
    });
    const diff = diffStates(prev, next);
    expect(diff).toContain('Добавлено (Пользователи и каналы): Добавленный');
    expect(diff.some((d) => d.startsWith('Изменено') && d.includes('Новый текст'))).toBe(true);
    expect(diff).toContain('Удалено (Проблема и цель): Удаляемый');
    expect(diff.some((d) => d.startsWith('Закрыт открытый вопрос') && d.includes('Вопрос q1'))).toBe(true);
    expect(diff.some((d) => d.startsWith('Новый открытый вопрос') && d.includes('Вопрос q2'))).toBe(true);
  });

  it('diffStates обрезает длинные тексты', () => {
    const diff = diffStates(makeState(), makeState({ facts: [fact('x', 'я'.repeat(500))] }));
    expect(diff[0]!.length).toBeLessThan(200);
  });

  it('limitWords: 500 слов → ≤350 и trimmed', () => {
    const text = Array.from({ length: 50 }, (_, i) => `Предложение ${i} состоит из десяти слов ровно вот так точно.`).join(' ');
    expect(countWords(text)).toBe(500);
    const r = limitWords(text);
    expect(r.trimmed).toBe(true);
    expect(countWords(r.text)).toBeLessThanOrEqual(350);
    expect(r.text.endsWith('.')).toBe(true);
    expect(limitWords('коротко')).toEqual({ text: 'коротко', trimmed: false });
  });
});
