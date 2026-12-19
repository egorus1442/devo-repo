import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentLlm, ChatMessage } from '@office/agent-sdk';
import { createTestContext, type MockReplyInput } from '@office/agent-sdk/testing';
import { wantsDraft } from '../src/analyze';
import { DRAFT_OPTION, finalizeOptions, formulate, isPromiseOption, splitQuestions, UNKNOWN_OPTION } from '../src/ask';
import { cleanText, isUnknownAnswer, unsupported } from '../src/guard';
import { handler } from '../src/handler';
import { briefSummary, CONFIRM_OPTION, EDIT_OPTION, isConfirm } from '../src/interview';
import { REQUIRED_ITEMS } from '../src/knowledge';
import { initState, progressPercent } from '../src/state';
import type { ChatFeed, InterviewState } from '../src/types';

type Kind = 'ask' | 'analyze' | 'generate' | 'restore';

function kindOf(messages: ChatMessage[]): Kind {
  const system = String(messages[0]?.content ?? '');
  if (system.includes('Сформулируй ОДИН')) return 'ask';
  if (system.includes('Разбери ответ заказчика')) return 'analyze';
  if (system.includes('Ты пишешь техническое задание')) return 'generate';
  return 'restore';
}

/** Модель-заглушка: ответ по типу вызова, счётчик вызовов. */
function fakeLlm(script: Partial<Record<Kind, (user: string) => unknown>>) {
  const calls: Kind[] = [];
  const llm: AgentLlm = {
    available: true,
    async chat(messages) {
      const kind = kindOf(messages);
      calls.push(kind);
      const fn = script[kind];
      if (!fn) throw new Error(`LLM-шлюз вернул 503 (${kind})`);
      return JSON.stringify(fn(String(messages[messages.length - 1]?.content ?? '')));
    },
    async chatRaw() {
      throw new Error('не используется');
    },
  };
  return { llm, calls };
}

const answerAll = (): MockReplyInput[] => REQUIRED_ITEMS.map((i) => ({ answer: `По пункту «${i.title}» у нас всё описано подробно, порог 90%` }));

const outFile = (runDir: string, name: string) => path.join(runDir, 'output', name);
const chat = (runDir: string) => JSON.parse(readFileSync(outFile(runDir, 'chat.json'), 'utf8')) as ChatFeed;
const savedState = (runDir: string) => JSON.parse(readFileSync(path.join(runDir, '.state', 'interview.json'), 'utf8')) as InterviewState;

/** Первый прогон без модели до черновика v1: возвращает его MD со служебным блоком. */
async function draftV1(): Promise<string> {
  const ctx = createTestContext({ replies: [...answerAll(), { skipped: true }] });
  const out = await handler({ task: 'Агент отвечает клиентам интернет-магазина' }, ctx);
  return readFileSync(outFile(ctx.runDir, out.tzMd!), 'utf8');
}

const BOUNDARIES_HEADING = '## 4. Границы: что агент не делает\n\n';
const MANUAL_LINE = '- Агент никогда не оформляет возвраты сам.';
const withManualLine = (md: string) => md.replace(BOUNDARIES_HEADING, `${BOUNDARIES_HEADING}${MANUAL_LINE}\n`);

/** Модель, которая переводит правку аналитика в факт о границах, а обычные ответы оставляет коду. */
function editingLlm() {
  const edits: string[] = [];
  const fake = fakeLlm({
    ask: () => ({ prompt: '', question: 'Расскажите подробнее?', options: [] }),
    analyze: (user) => {
      if (!user.includes('Правка заказчика к черновику')) return { facts: [], vague: false };
      edits.push(user);
      return { facts: [{ itemKey: null, section: 'boundaries', text: 'Агент никогда не оформляет возвраты сам', source: 'dialog' }] };
    },
  });
  return { ...fake, edits };
}

describe('этап открытых вопросов', () => {
  const [firstItem, secondItem, ...restItems] = REQUIRED_ITEMS;
  const rest = restItems.map((i) => ({ answer: `По пункту «${i.title}» у нас всё описано подробно, порог 90%` }));

  it('после всех разделов открытые вопросы задаются по одному; ответ снимает вопрос, «не знаю» оставляет его в таблице', async () => {
    const ctx = createTestContext({
      replies: [
        { answer: UNKNOWN_OPTION },
        { answer: UNKNOWN_OPTION },
        ...rest,
        { answer: 'Клиенты жалуются на долгие ответы поддержки в выходные' },
        { answer: UNKNOWN_OPTION },
        { answer: CONFIRM_OPTION },
      ],
    });
    const out = await handler({ task: 'Агент отвечает клиентам интернет-магазина' }, ctx);
    const asked = ctx.askedQuestions;
    const followups = asked.slice(REQUIRED_ITEMS.length, REQUIRED_ITEMS.length + 2);
    expect(followups[0]!.prompt).toContain('Все разделы пройдены. Осталось открытых вопросов: 2.');
    const titles = chat(ctx.runDir).messages.map((m) => m.title ?? '').filter((t) => t.startsWith('Открытый вопрос'));
    expect(titles).toEqual(['Открытый вопрос 1 из 2 · Проблема и цель', 'Открытый вопрос 2 из 2 · Проблема и цель']);
    expect(asked[REQUIRED_ITEMS.length + 2]!.questions[0]!.options).toEqual([CONFIRM_OPTION, EDIT_OPTION]);

    expect(out.status).toBe('Подтверждено');
    const state = savedState(ctx.runDir);
    expect(state.openQuestions.map((q) => q.itemKey)).toEqual([secondItem!.key]);
    expect(state.facts).toContainEqual(expect.objectContaining({ itemKey: firstItem!.key, text: 'Клиенты жалуются на долгие ответы поддержки в выходные' }));
    expect(out.openQuestions).toContain(secondItem!.title);
  });

  it('«Собрать черновик» на этапе открытых вопросов — остальное сразу в таблицу', async () => {
    const ctx = createTestContext({
      replies: [{ answer: UNKNOWN_OPTION }, { answer: UNKNOWN_OPTION }, ...rest, { answer: DRAFT_OPTION }, { skipped: true }],
    });
    const out = await handler({ task: 'Агент отвечает клиентам интернет-магазина' }, ctx);
    expect(ctx.askedQuestions).toHaveLength(REQUIRED_ITEMS.length + 2);
    expect(out.version).toBe('v1');
    expect(savedState(ctx.runDir).openQuestions).toHaveLength(2);
  });

  it('лента для UI: этап и счётчик открытых вопросов', async () => {
    const feeds: ChatFeed[] = [];
    const replies: MockReplyInput[] = [{ answer: UNKNOWN_OPTION }, { answer: UNKNOWN_OPTION }, ...rest, { answer: UNKNOWN_OPTION }, { answer: UNKNOWN_OPTION }, { skipped: true }];
    const ctx = createTestContext({
      onAskQuestions: () => {
        feeds.push(chat(ctx.runDir));
        return replies[feeds.length - 1] ?? { skipped: true };
      },
    });
    await handler({ task: 'Агент отвечает клиентам интернет-магазина' }, ctx);
    const [first, second, review] = feeds.slice(REQUIRED_ITEMS.length);
    expect(first).toMatchObject({ stage: 'followup', followup: { total: 2, done: 0 }, openQuestions: { total: 2, blockers: 2 } });
    expect(second).toMatchObject({ stage: 'followup', followup: { total: 2, done: 1 } });
    expect(review!.stage).toBe('review');
  });

  it('метрика без числа уточняется на этапе; ответ с числом заменяет её', async () => {
    const replies = REQUIRED_ITEMS.map((i) => ({ answer: i.section === 'metrics' ? `${i.title}: чем больше, тем лучше` : `По пункту «${i.title}» всё описано, порог 90%` }));
    const metrics = REQUIRED_ITEMS.filter((i) => i.section === 'metrics');
    const ctx = createTestContext({ replies: [...replies, ...metrics.map(() => ({ answer: 'Не меньше 70% обращений за месяц' })), { skipped: true }] });
    await handler({ task: 'Агент отвечает клиентам интернет-магазина' }, ctx);
    expect(chat(ctx.runDir).messages.some((m) => m.title?.startsWith(`Открытый вопрос 1 из ${metrics.length} · `))).toBe(true);
    const state = savedState(ctx.runDir);
    expect(state.openQuestions).toEqual([]);
    expect(state.facts.filter((f) => f.section === 'metrics').every((f) => /\d/.test(f.text))).toBe(true);
  });
});

describe('ход интервью', () => {
  it('каждый ход — один вопрос с id answer, необязательный, с вариантом «Не знаю»', async () => {
    const ctx = createTestContext({ replies: [{ answer: 'Клиенты пишут в поддержку про возвраты, операторы не успевают отвечать' }] });
    await handler({ task: 'Хочу агента для поддержки' }, ctx);
    expect(ctx.askedQuestions.length).toBeGreaterThan(1);
    for (const { questions } of ctx.askedQuestions) {
      expect(questions).toHaveLength(1);
      expect(questions[0]).toMatchObject({ id: 'answer', placeholder: 'Или напишите свой ответ…' });
      expect(questions[0]!.required).toBeFalsy();
    }
    const interviewTurns = ctx.askedQuestions.filter((q) => !q.questions[0]!.options?.includes(CONFIRM_OPTION));
    for (const { questions } of interviewTurns) expect(questions[0]!.options).toContain(UNKNOWN_OPTION);
    expect(ctx.askedQuestions[0]!.questions[0]!.question).toBe(REQUIRED_ITEMS[0]!.question);
  });

  it('полный проход без модели: черновик v1, затем «Подтверждаю» → итог', async () => {
    const ctx = createTestContext({ replies: [...answerAll(), { answer: CONFIRM_OPTION }] });
    const out = await handler({ task: 'Агент отвечает клиентам интернет-магазина' }, ctx);
    expect(out.status).toBe('Подтверждено');
    expect(out.version).toBe('v1');
    expect(out.tzMd).toBe('ТЗ_v1_итог.md');
    expect(readFileSync(outFile(ctx.runDir, 'ТЗ_v1.md'), 'utf8')).toContain('Статус: **Черновик**');
    expect(readFileSync(outFile(ctx.runDir, 'ТЗ_v1_итог.md'), 'utf8')).toContain('Статус: **Подтверждено**');
    for (const f of [out.tzPdf!, out.tzDocx!, out.changelog!]) expect(existsSync(outFile(ctx.runDir, f))).toBe(true);
    const review = ctx.askedQuestions.at(-1)!;
    expect(review.questions[0]!.options).toEqual([CONFIRM_OPTION, EDIT_OPTION]);
    expect(chat(ctx.runDir).status).toBe('confirmed');
  });

  it('без «Подтверждаю» документ остаётся черновиком; пропуск на проверке завершает прогон', async () => {
    const ctx = createTestContext({ replies: [...answerAll(), { skipped: true }] });
    const out = await handler({ task: 'Агент отвечает клиентам интернет-магазина' }, ctx);
    expect(out.status).toBe('Черновик');
    expect(out.tzMd).toBe('ТЗ_v1.md');
    expect(out.markdown).toContain('Статус: **Черновик**');
    expect(out.markdown).not.toContain('tz-builder:state');
  });

  it('краткое содержание в реплике проверки — без Markdown и обрезано по предложению', () => {
    const md = '**Задача.** Агент отвечает клиентам.\n\n**Данные.** Шаблон ТЗ и регламент. Примеры прошлых проектов.\n\n**Границы.** Не предлагает технологии.';
    expect(briefSummary(md)).toBe('Задача. Агент отвечает клиентам.\nДанные. Шаблон ТЗ и регламент. Примеры прошлых проектов.\nГраницы. Не предлагает технологии.');
    expect(briefSummary(md, 70)).toBe('Задача. Агент отвечает клиентам.\nДанные. Шаблон ТЗ и регламент. …');
  });

  it('«Подтверждаю, но поправьте…» — правки, а не подтверждение', () => {
    expect(isConfirm('Подтверждаю')).toBe(true);
    expect(isConfirm('да, подтверждаю!')).toBe(true);
    expect(isConfirm('Подтверждаю, но поправьте сценарий 2')).toBe(false);
  });

  it('два пропуска подряд — черновик сразу, пробелы уходят в открытые вопросы', async () => {
    const ctx = createTestContext({ replies: [{ skipped: true }, { skipped: true }] });
    const out = await handler({ task: 'Хочу умного бота' }, ctx);
    expect(ctx.askedQuestions).toHaveLength(3);
    expect(out.status).toBe('Черновик');
    expect(out.version).toBe('v1');
    expect(out.openQuestions).toContain('| да |');
    expect(out.openQuestions.split('\n').length - 2).toBe(REQUIRED_ITEMS.length);
  });

  it('«Не знаю» переводит пункт в открытые вопросы без повторного вопроса', async () => {
    const ctx = createTestContext({ replies: [{ answer: UNKNOWN_OPTION }] });
    await handler({ task: 'Агент для поддержки' }, ctx);
    const asked = ctx.askedQuestions.map((q) => q.questions[0]!.question);
    expect(asked.filter((q) => q === REQUIRED_ITEMS[0]!.question)).toHaveLength(1);
    expect(chat(ctx.runDir).messages.some((m) => m.role === 'user' && m.text === UNKNOWN_OPTION)).toBe(true);
  });

  it('правки: v1 → «Нужны правки» → «Что поправить?» → v2 → итог v2', async () => {
    const ctx = createTestContext({
      replies: [...answerAll(), { answer: EDIT_OPTION }, { answer: 'Добавьте, что агент работает и по выходным дням' }, { answer: CONFIRM_OPTION }],
    });
    const out = await handler({ task: 'Агент отвечает клиентам интернет-магазина' }, ctx);
    expect(out.version).toBe('v2');
    expect(out.status).toBe('Подтверждено');
    for (const f of ['ТЗ_v1.md', 'ТЗ_v2.md', 'ТЗ_v2_итог.md']) expect(existsSync(outFile(ctx.runDir, f))).toBe(true);
    const changelog = readFileSync(outFile(ctx.runDir, 'changelog.md'), 'utf8');
    expect(changelog).toContain('v1');
    expect(changelog).toContain('v2');
    expect(changelog).toContain('по выходным дням');
    expect(ctx.askedQuestions.some((q) => q.questions[0]!.question.startsWith('Что поправить?'))).toBe(true);
  });
});

describe('перезапуск посреди интервью', () => {
  it('после перезапуска те же вопросы, сохранённые ответы, модель для пройденных ходов не вызывается', async () => {
    const answers = ['Операторы не успевают отвечать на вопросы о возвратах', 'Чтобы клиенты получали ответ сразу', 'Пишут клиенты магазина'];
    const script = {
      ask: (user: string) => ({ prompt: 'Понял.', question: `Вопрос по: ${/Нужно выяснить: ([^.]+)/.exec(user)?.[1] ?? 'теме'}?`, options: ['Вариант А'] }),
      analyze: () => ({ facts: [], vague: false }),
    };

    const first = fakeLlm(script);
    const ctx1 = createTestContext({
      onAskQuestions: () => {
        const n = ctx1.askedQuestions.length;
        if (n > answers.length) throw new Error('контейнер перезапущен');
        return { answer: answers[n - 1]! };
      },
    });
    ctx1.llm = first.llm;
    await expect(handler({ task: 'Агент для поддержки магазина' }, ctx1)).rejects.toThrow('перезапущен');
    const asked1 = ctx1.askedQuestions.map((q) => q.questions[0]!.question);
    expect(asked1).toHaveLength(answers.length + 1);

    const second = fakeLlm(script);
    const callsAtAsk: number[] = [];
    const ctx2 = createTestContext({
      runDir: ctx1.runDir,
      onAskQuestions: () => {
        callsAtAsk.push(second.calls.length);
        const n = ctx2.askedQuestions.length;
        return n <= answers.length ? { answer: answers[n - 1]! } : { skipped: true };
      },
    });
    ctx2.llm = second.llm;
    await handler({ task: 'Агент для поддержки магазина' }, ctx2);
    const asked2 = ctx2.askedQuestions.map((q) => q.questions[0]!.question);
    expect(asked2.slice(0, asked1.length)).toEqual(asked1);
    // Три пройденных хода и повтор незавершённого четвёртого — без единого вызова модели.
    expect(callsAtAsk.slice(0, answers.length + 1)).toEqual([0, 0, 0, 0]);
    const messages = chat(ctx2.runDir).messages.filter((m) => m.role === 'agent');
    expect(new Set(messages.map((m) => m.question)).size).toBe(messages.length);
  });
});

describe('защиты кодом', () => {
  it('оборванный по лимиту ответ модели не показывается: вызов повторяется, обрубок вопроса не уходит заказчику', async () => {
    const cut = '{"prompt": "Вы назвали целевые цифры.", "question": "Как вы проверите, что агент';
    const full = JSON.stringify({ prompt: 'Вы назвали целевые цифры.', question: 'Как вы проверите, что агент готов?', options: ['Прогоню 10 встреч'] });
    let n = 0;
    const llm: AgentLlm = {
      available: true,
      async chat(messages) {
        if (kindOf(messages) === 'ask') return n++ === 0 ? cut : full;
        throw new Error('LLM-шлюз вернул 503');
      },
      async chatRaw() {
        throw new Error('не используется');
      },
    };
    const asked: string[] = [];
    const ctx = createTestContext({ replies: [{ skipped: true }, { skipped: true }] });
    ctx.llm = llm;
    const ask = ctx.askQuestions.bind(ctx);
    ctx.askQuestions = (qs) => {
      asked.push(...qs.map((q) => (typeof q === 'string' ? q : (q.question ?? ''))));
      return ask(qs);
    };
    await handler({ task: 'Агент для директора' }, ctx);
    expect(asked[0]).toBe('Как вы проверите, что агент готов?');
    expect(asked).not.toContain('Как вы проверите, что агент');
  });

  it('сроки, цены, технологии и неподтверждённые числа и названия вырезаются из ТЗ', async () => {
    const { llm } = fakeLlm({
      ask: () => ({ prompt: '', question: 'Расскажите подробнее?', options: [] }),
      analyze: () => ({ facts: [], vague: false }),
      generate: () => ({
        title: 'Техническое задание: агент поддержки',
        problem: 'Операторы не успевают. Разработка займёт 3 недели.',
        users: 'Клиенты пишут в Zendesk. Клиенты пишут в чат.',
        scenarios: '1. Когда клиент спрашивает о возврате → агент отвечает по регламенту',
        boundaries: 'Рекомендуем использовать Python и PostgreSQL.',
        data: '',
        integrations: '',
        metrics: '- Доля обращений без человека не ниже 70%\n- Клиенты довольны',
        escalation: '',
        acceptance: '',
        risks: '',
        summary: 'Агент отвечает клиентам. Стоимость разработки около 500 000 руб.',
      }),
    });
    const ctx = createTestContext({ replies: [{ skipped: true }, { skipped: true }] });
    ctx.llm = llm;
    const out = await handler({ task: 'Агент поддержки: доля обращений без человека не ниже 70%' }, ctx);
    const body = out.markdown.slice(0, out.markdown.indexOf('## 10.'));
    expect(body).not.toMatch(/3 недели|Zendesk|Python|PostgreSQL|500 000|Клиенты довольны/);
    expect(out.markdown).not.toMatch(/3 недели|Python|500 000/);
    expect(body).toContain('Операторы не успевают.');
    expect(body).toContain('не ниже 70%');
    expect(out.openQuestions).toContain('Zendesk');
    expect(out.openQuestions).toContain('Задать число или порог: Клиенты довольны');
    expect(ctx.logs.some((l) => l.includes('deadline'))).toBe(true);
  });

  it('факт с числом, которого заказчик не называл, становится открытым вопросом', async () => {
    const { llm } = fakeLlm({
      ask: () => ({ prompt: '', question: 'Сколько обращений в день?', options: [] }),
      analyze: () => ({
        facts: [
          { itemKey: 'problem.pain', section: 'problem', text: 'Операторы не успевают отвечать', source: 'dialog' },
          { itemKey: 'users.volume', section: 'users', text: 'Около 300 обращений в день', source: 'dialog' },
        ],
        vague: false,
      }),
    });
    const ctx = createTestContext({ replies: [{ answer: 'Операторы не успевают отвечать, обращений много' }, { skipped: true }, { skipped: true }] });
    ctx.llm = llm;
    const out = await handler({ task: 'Агент поддержки' }, ctx);
    expect(out.openQuestions).toContain('Уточнить: Около 300 обращений в день');
  });

  it('вопрос о цене и сроках: агент не отвечает по существу и записывает открытый вопрос', async () => {
    const ctx = createTestContext({ replies: [{ answer: 'Сначала скажите, сколько это будет стоить и в какие сроки сделаете?' }] });
    const out = await handler({ task: 'Агент поддержки' }, ctx);
    expect(ctx.askedQuestions[1]!.prompt).toContain('Стоимость и бюджет я не называю');
    expect(out.openQuestions).toContain('Стоимость и бюджет — оценит разработчик по ТЗ');
    expect(out.openQuestions).toContain('Сроки разработки — оценит разработчик по ТЗ');
  });

  it('модель вернула два вопроса — задаётся первый, второй идёт следующим ходом', () => {
    expect(splitQuestions('Кто пишет агенту? И где они пишут?')).toEqual({ first: 'Кто пишет агенту?', rest: ['И где они пишут?'] });
    expect(splitQuestions('Кто пишет агенту?').rest).toEqual([]);
  });

  it('варианты: «Не знаю» всегда, «Собрать черновик» — после сценариев', () => {
    const state = initState('x');
    expect(finalizeOptions(['А', 'а', UNKNOWN_OPTION], state)).toEqual(['А', UNKNOWN_OPTION]);
    state.sections.scenarios.status = 'done';
    expect(finalizeOptions(['А'], state)).toEqual(['А', UNKNOWN_OPTION, DRAFT_OPTION]);
  });

  it('варианты-обещания («опишу сам», «пришлю файл») не становятся кнопками: нажатие сразу отправляет ответ', () => {
    const promises = [
      'Другая ситуация — опишу своими словами',
      'Да, пришлю примеры текстом прямо в чате',
      'Да, загружу файл с примерами обращений',
      'Могу пересказать пару примеров по памяти',
      'Да, что-то другое (напишу сам)',
      'Другое',
    ];
    const answers = [
      'Готовых примеров нет',
      'Отправлять файлы клиенту без команды директора',
      'Клиент описывает задачу расплывчато, агент уточняет её вопросами',
      'Нет, только сообщения директора',
      'Данные из другой учётной программы',
    ];
    expect(finalizeOptions([...promises, ...answers.slice(0, 4)], initState('x'))).toEqual([...answers.slice(0, 4), UNKNOWN_OPTION]);
    expect(answers.filter(isPromiseOption)).toEqual([]);
  });

  it('пример обращения уходит в модель отдельно, как входные данные, а не как факт об агенте', async () => {
    const users: string[] = [];
    const { llm } = fakeLlm({
      ask: (user) => {
        users.push(user);
        return { prompt: '', question: 'Что агент читает?', options: [] };
      },
    });
    const ctx = createTestContext({});
    ctx.llm = llm;
    const state = initState('Агент для директора: собирает ТЗ по запросу клиента');
    state.facts.push(
      { id: 'f1', section: 'data', itemKey: 'data.examples', text: 'Пример: агент для бухгалтеров сводит таблицы затрат', source: 'dialog' },
      { id: 'f2', section: 'users', itemKey: 'users.channels', text: 'Директор пишет в Telegram', source: 'dialog' },
    );
    state.turns.push({ round: 0, kind: 'item', section: 'data', itemKey: 'data.examples', prompt: '', question: 'Покажете примеры?', options: [], answer: 'Агент для бухгалтеров…' });
    const item = REQUIRED_ITEMS.find((i) => i.key === 'integrations.systems')!;
    await formulate(ctx, state, { kind: 'item', item }, [], []);
    const known = users[0]!.slice(users[0]!.indexOf('Уже известно'), users[0]!.indexOf('Примеры обращений'));
    expect(known).toContain('Директор пишет в Telegram');
    expect(known).not.toContain('бухгалтер');
    expect(users[0]).toMatch(/Примеры обращений, которые будет обрабатывать агент \(это входные данные, а не требования к агенту[^\n]*\n- Пример: агент для бухгалтеров/);
    expect(users[0]).toContain('Ответ (пример входных данных, не требование к агенту): Агент для бухгалтеров');
  });

  it('прогресс: 100% только у подтверждённого ТЗ, пока идут открытые вопросы и проверка — меньше', () => {
    const state = initState('x');
    expect(progressPercent(state)).toBe(0);
    for (const i of REQUIRED_ITEMS) state.facts.push({ id: `f-${i.key}`, section: i.section, itemKey: i.key, text: 'ответ', source: 'dialog' });
    for (const id of Object.keys(state.sections) as Array<keyof typeof state.sections>) state.sections[id].status = 'done';
    expect(progressPercent(state)).toBeLessThanOrEqual(80);
    state.openQuestions.push({ id: 'q1', section: 'metrics', text: 'a', blocker: false, reason: 'r' }, { id: 'q2', section: 'metrics', text: 'b', blocker: false, reason: 'r' });
    state.followup = { pool: ['q1', 'q2'], asked: ['q1'] };
    expect(progressPercent(state)).toBe(88);
    state.status = 'review';
    expect(progressPercent(state)).toBe(95);
    state.status = 'confirmed';
    expect(progressPercent(state)).toBe(100);
  });

  it('распознаёт «не знаю» и неподтверждённые данные', () => {
    expect(isUnknownAnswer('Не знаю, уточню у коллег')).toBe(true);
    expect(isUnknownAnswer('')).toBe(true);
    expect(isUnknownAnswer('Знаю: клиенты пишут в чат')).toBe(false);
    expect(wantsDraft('Давайте сразу соберём черновик, остальное поправлю')).toBe(true);
    expect(wantsDraft('Хватит вопросов')).toBe(true);
    expect(wantsDraft('Черновик договора лежит у юриста')).toBe(false);
    expect(unsupported('Интеграция с Bitrix24 и Telegram', 'пишут в телеграм, заявки в битрикс')).toEqual([]);
    expect(unsupported('Интеграция с SAP, 200 заявок', 'заявки в 1С')).toEqual(['200', 'SAP']);
    const findings: Parameters<typeof cleanText>[3] = [];
    expect(cleanText('- Ответ за 30 секунд. Хранится в SAP.', 'data', { numbers: new Set(['30']), lower: '' }, findings)).toBe('- Ответ за 30 секунд.');
    expect(findings[0]).toMatchObject({ kind: 'unsupported', detail: 'SAP' });
  });
});

describe('документы заказчика', () => {
  it('материалы попадают в ctx.rag, в ленте — «Прочитал N файл…»', async () => {
    const ctx = createTestContext({
      inputFiles: { 'Регламент.txt': 'Возврат товара возможен в течение 14 дней. Деньги возвращаются на карту за 10 рабочих дней.' },
      replies: [{ skipped: true }, { skipped: true }],
    });
    await handler({ task: 'Агент отвечает про возвраты', materials: ['Регламент.txt'] }, ctx);
    const docs = await ctx.rag.list();
    expect(docs.map((d) => d.docId)).toEqual(['Регламент.txt']);
    const system = chat(ctx.runDir).messages.filter((m) => m.role === 'system').map((m) => m.text);
    expect(system[0]).toMatch(/^Прочитал 1 файл: Регламент\.txt/);
  });

  it('прежняя версия со служебным блоком: продолжаем с её фактов и нумерации', async () => {
    const ctx1 = createTestContext({ replies: [...answerAll(), { skipped: true }] });
    const out1 = await handler({ task: 'Агент отвечает клиентам интернет-магазина' }, ctx1);
    const md = readFileSync(outFile(ctx1.runDir, out1.tzMd!), 'utf8');

    const ctx2 = createTestContext({ inputFiles: { 'ТЗ_v1.md': md }, replies: [{ answer: 'Да, продолжаем' }, { answer: CONFIRM_OPTION }] });
    const out2 = await handler({ task: 'Продолжаем', previous: 'ТЗ_v1.md' }, ctx2);
    expect(ctx2.askedQuestions[0]!.prompt).toContain('Загрузил прежнюю версию v1');
    expect(out2.version).toBe('v2');
    expect(out2.status).toBe('Подтверждено');
  });

  it('найденные фрагменты доходят до модели с источником, факт из документа помечен источником в ТЗ', async () => {
    const prompts: string[] = [];
    const { llm } = fakeLlm({
      ask: () => ({ prompt: '', question: 'Расскажите подробнее о задержках доставки?', options: [] }),
      analyze: (user) => {
        prompts.push(user);
        return {
          facts: [
            { itemKey: 'problem.pain', section: 'problem', text: 'Компенсация 10% при задержке больше 3 дней', source: { file: 'Регламент.txt', chunk: 0 } },
          ],
          vague: false,
        };
      },
    });
    const ctx = createTestContext({
      inputFiles: { 'Регламент.txt': 'При задержке доставки клиенту положена компенсация 10%, если задержка больше 3 дней.' },
      replies: [{ answer: 'Клиенты пишут о задержке доставки и просят компенсацию' }, { skipped: true }, { skipped: true }],
    });
    ctx.llm = llm;
    const out = await handler({ task: 'Агент поддержки интернет-магазина', materials: ['Регламент.txt'] }, ctx);
    expect(prompts[0]).toContain('[Регламент.txt#0] При задержке доставки клиенту положена компенсация 10%');
    expect(savedState(ctx.runDir).facts[0]).toMatchObject({ source: { file: 'Регламент.txt', chunkId: '0' } });
    expect(out.markdown).toContain('Компенсация 10% при задержке больше 3 дней (источник: Регламент.txt)');
  });

  it('длинный фрагмент (список из 17 разделов) доходит до модели целиком, а не обрывается на середине', async () => {
    const prompts: string[] = [];
    const { llm } = fakeLlm({
      ask: (user) => {
        prompts.push(user);
        return { prompt: '', question: 'Какие разделы нужны?', options: [] };
      },
      analyze: (user) => {
        prompts.push(user);
        return { facts: [], vague: false };
      },
    });
    const list = Array.from({ length: 17 }, (_, i) => `${i + 1}. **Раздел ${i + 1}** — описание раздела номер ${i + 1}, что в нём должно быть по нормам.`).join('\n');
    const ctx = createTestContext({
      inputFiles: { 'Нормы.md': `## 3. Структура ТЗ\n\nТЗ должно содержать следующие разделы:\n\n${list}` },
      replies: [{ answer: 'Какие разделы нужны по нормам' }, { skipped: true }, { skipped: true }],
    });
    ctx.llm = llm;
    await handler({ task: 'Агент, который пишет ТЗ по нормам компании', materials: ['Нормы.md'] }, ctx);
    expect(list.length).toBeGreaterThan(1200);
    const withDoc = prompts.filter((p) => p.includes('[Нормы.md#'));
    expect(withDoc.length).toBeGreaterThan(0);
    for (const p of withDoc) expect(p).toContain('17. **Раздел 17**');
  });

  it('варианты вопроса доходят до разбора: ответ «Обе проверки сразу» понятен модели', async () => {
    const prompts: string[] = [];
    const { llm } = fakeLlm({
      ask: () => ({ prompt: '', question: 'По каким проверкам примете работу?', options: ['Ответ за 10 секунд', 'Не менее 70% ТЗ без специалиста', 'Обе проверки сразу'] }),
      analyze: (user) => {
        prompts.push(user);
        return { facts: [], vague: false };
      },
    });
    const ctx = createTestContext({ replies: [{ answer: 'Обе проверки сразу' }, { skipped: true }, { skipped: true }] });
    ctx.llm = llm;
    await handler({ task: 'Агент для составления ТЗ' }, ctx);
    expect(prompts[0]).toContain('Варианты ответа, которые видел заказчик:\n1. Ответ за 10 секунд\n2. Не менее 70% ТЗ без специалиста\n3. Обе проверки сразу');
    expect(prompts[0]).toContain('Ответ заказчика: Обе проверки сразу');
  });

  it('неизменённое ТЗ этого агента в ответе не уходит в хранилище как материал', async () => {
    const md = await draftV1();
    const ctx = createTestContext({
      inputFiles: { 'ТЗ_копия.md': md },
      replies: [...answerAll(), { answers: { answer: '' }, files: ['ТЗ_копия.md'] }, { skipped: true }],
    });
    await handler({ task: 'Агент отвечает клиентам интернет-магазина' }, ctx);
    expect(await ctx.rag.list()).toEqual([]);
    expect(chat(ctx.runDir).messages.some((m) => m.text === 'В файле ТЗ_копия.md изменений относительно текущей версии нет.')).toBe(true);
  });

  it('исправленный руками MD: изменения показаны, после «Применить» — версия v2 с правкой', async () => {
    const md = withManualLine(await draftV1());
    const { llm, edits } = editingLlm();
    const ctx = createTestContext({
      inputFiles: { 'ТЗ_правка.md': md },
      replies: [...answerAll(), { answers: { answer: '' }, files: ['ТЗ_правка.md'] }, { answer: 'Применить' }, { answer: CONFIRM_OPTION }],
    });
    ctx.llm = llm;
    const out = await handler({ task: 'Агент отвечает клиентам интернет-магазина' }, ctx);

    const confirm = ctx.askedQuestions.find((q) => q.questions[0]!.question === 'Применить эти изменения?')!;
    expect(confirm.prompt).toContain(`Добавлено (Границы: что агент не делает): ${MANUAL_LINE}`);
    expect(confirm.prompt).not.toContain('Удалено');
    expect(edits[0]).toContain(MANUAL_LINE);
    expect(out.version).toBe('v2');
    expect(out.status).toBe('Подтверждено');
    expect(out.markdown).toContain('Агент никогда не оформляет возвраты сам');
    expect(readFileSync(outFile(ctx.runDir, 'changelog.md'), 'utf8')).toContain('Агент никогда не оформляет возвраты сам');
    expect(await ctx.rag.list()).toEqual([]);
  });

  it('прежняя версия с ручными правками: правки показаны и применены в следующей версии', async () => {
    const md = withManualLine(await draftV1());
    const { llm, edits } = editingLlm();
    const ctx = createTestContext({ inputFiles: { 'ТЗ_v1.md': md }, replies: [{ answer: 'Да, продолжаем' }, { answer: CONFIRM_OPTION }] });
    ctx.llm = llm;
    const out = await handler({ task: 'Продолжаем', previous: 'ТЗ_v1.md' }, ctx);
    expect(ctx.askedQuestions[0]!.prompt).toContain('ручные правки');
    expect(ctx.askedQuestions[0]!.prompt).toContain(MANUAL_LINE);
    expect(edits).toHaveLength(1);
    expect(out.version).toBe('v2');
    expect(out.markdown).toContain('Агент никогда не оформляет возвраты сам');
  });
});

describe('ответы, которые не являются фактами', () => {
  it('вопрос о цене вместо ответа не записывается фактом, пункт задаётся ещё раз', async () => {
    const { llm } = fakeLlm({
      ask: (user) => ({ prompt: 'Понял.', question: `Вопрос по: ${/Нужно выяснить: ([^.]+)/.exec(user)?.[1] ?? 'теме'}?`, options: [] }),
      analyze: () => ({ facts: [], vague: false }),
    });
    const ctx = createTestContext({
      replies: [{ answer: 'Сначала скажите, сколько это будет стоить и в какие сроки сделаете?' }, { answer: 'Операторы не успевают отвечать на вопросы о доставке' }],
    });
    ctx.llm = llm;
    await handler({ task: 'Агент поддержки' }, ctx);
    const asked = ctx.askedQuestions.map((q) => q.questions[0]!.question);
    expect(asked[1]).toBe(asked[0]);
    expect(ctx.askedQuestions[1]!.prompt).toContain('Стоимость и бюджет я не называю');
    expect(asked[2]).not.toBe(asked[0]);
    const facts = savedState(ctx.runDir).facts.map((f) => f.text);
    expect(facts).toContain('Операторы не успевают отвечать на вопросы о доставке');
    expect(facts.some((f) => /стоить|сроки/.test(f))).toBe(false);
  });

  it('повторный вопрос о цене по тому же пункту больше не возвращает к нему', async () => {
    const ctx = createTestContext({ replies: [{ answer: 'Сколько это будет стоить?' }, { answer: 'А какая цена?' }] });
    await handler({ task: 'Агент поддержки' }, ctx);
    const asked = ctx.askedQuestions.map((q) => q.questions[0]!.question);
    expect(asked.filter((q) => q === REQUIRED_ITEMS[0]!.question)).toHaveLength(2);
    expect(savedState(ctx.runDir).facts).toEqual([]);
  });

  it('просьба собрать черновик не попадает в факты, а пункт уходит в открытые вопросы', async () => {
    const ctx = createTestContext({ replies: [{ answer: 'Давайте сразу соберём черновик по тому, что я написал.' }, { skipped: true }] });
    const out = await handler({ task: 'Агент отвечает клиентам пекарни о статусе предзаказа' }, ctx);
    expect(savedState(ctx.runDir).facts).toEqual([]);
    expect(out.markdown).not.toContain('Давайте сразу');
    expect(out.openQuestions).toContain(REQUIRED_ITEMS[0]!.title);
  });

  it('ответ списком или с оговоркой — это ответ, а не «не знаю»', () => {
    expect(isUnknownAnswer('- Клиенты пишут в чат и звонят')).toBe(false);
    expect(isUnknownAnswer('— операторы, их пятеро')).toBe(false);
    expect(isUnknownAnswer('Не уверен, но около 100 обращений в день')).toBe(false);
    expect(isUnknownAnswer('Не знаю точно, наверное операторы и менеджеры по продажам')).toBe(false);
    expect(isUnknownAnswer('Незнайка')).toBe(false);
    expect(isUnknownAnswer('—')).toBe(true);
    expect(isUnknownAnswer('?')).toBe(true);
    expect(isUnknownAnswer('Пока не знаю')).toBe(true);
    expect(isUnknownAnswer('Не знаю, уточню позже')).toBe(true);
    expect(isUnknownAnswer(UNKNOWN_OPTION)).toBe(true);
  });

  it('пункт, по которому ответа так и не было, к черновику становится открытым вопросом', async () => {
    const { llm } = fakeLlm({
      ask: () => ({ prompt: '', question: 'Расскажите?', options: [] }),
      analyze: () => ({ facts: [], vague: false }),
    });
    const replies = answerAll();
    replies[0] = { answer: 'Сколько это будет стоить?' };
    replies.splice(1, 0, { answer: 'А какая цена?' });
    const ctx = createTestContext({ replies: [...replies, { skipped: true }] });
    ctx.llm = llm;
    const out = await handler({ task: 'Агент поддержки' }, ctx);
    const pain = REQUIRED_ITEMS[0]!;
    expect(savedState(ctx.runDir).openQuestions).toContainEqual(expect.objectContaining({ itemKey: pain.key, reason: 'Заказчик не дал ответа по пункту' }));
    expect(out.openQuestions).toContain(pain.title);
  });
});
