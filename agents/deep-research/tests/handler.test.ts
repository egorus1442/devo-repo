import { describe, expect, it } from 'vitest';
import { RUN_BUDGET_MS } from '../src/budget';
import { handler } from '../src/handler';
import { runResearch } from '../src/research';
import { DRONES_TOPIC, fakeLlm, fakeProvider, makeDeps, outputFiles, PLAN_QUESTIONS, testContext, type ProviderCall } from './helpers';

/** Разделы и файл, которых в выдаче быть не должно (решение сотрудника, job 517a5908). */
const REMOVED = ['Что не удалось найти', 'Журнал поисковых вопросов', 'Журнал поиска'];
/** Служебная информация старого формата, которой в отчёте больше нет. */
const CLUTTER = ['Краткая сводка', 'Главные выводы', 'Что нашлось', 'Разделы отчёта', 'Где искали', 'Надёжность', 'Почему так'];

const norm = (text: string) => text.replace(/\s+/g, ' ');

describe('runResearch: полный прогон', () => {
  it('выдаёт PDF и Markdown; вопросы по одному, без темы, в случайном порядке и с паузами', async () => {
    const ctx = testContext();
    const calls: ProviderCall[] = [];
    const provider = fakeProvider('Сервис 1 · Tavily', calls);
    const deps = makeDeps({ providers: [provider] });

    const out = await runResearch({ topic: DRONES_TOPIC }, ctx, deps);

    expect(out.reportStatus).toBe('complete');
    expect(out.reportPdf).toBe('report.pdf');
    expect(out.reportMd).toBe('report.md');
    expect(outputFiles(ctx)).toEqual(['report.md', 'report.pdf']);
    for (const key of ['researchLog', 'queries', 'notFound', 'report', 'reportView', 'stats']) expect(out).not.toHaveProperty(key);

    expect(calls.length).toBeGreaterThanOrEqual(15);
    expect(calls.length).toBeLessThanOrEqual(25);
    expect(provider.maxConcurrent).toBe(1);
    for (const call of calls) {
      expect(call.query.toLowerCase()).not.toContain('беспилотник');
      expect(call.query.toLowerCase()).not.toContain(DRONES_TOPIC.toLowerCase());
    }
    // порядок отправки отличается от порядка составления
    const sent = calls.map((c) => c.query);
    const composed = PLAN_QUESTIONS.map(([q]) => q).filter((q) => sent.includes(q));
    expect(composed.length).toBeGreaterThan(10);
    expect(sent.filter((q) => composed.includes(q))).not.toEqual(composed);
    // паузы между вопросами
    expect(deps.sleeps.filter((ms) => ms >= 300).length).toBeGreaterThanOrEqual(calls.length - 1);
    // платные домены исключены, обязательные группы ищутся по своим доменам
    const domains = calls.flatMap((c) => c.options.includeDomains);
    for (const d of ['arxiv.org', 'patents.google.com', 'prozorro.gov.ua', 'rusi.org', 'brave1.gov.ua']) expect(domains).toContain(d);
    expect(calls.every((c) => c.options.excludeDomains.includes('sciencedirect.com'))).toBe(true);
    // языки поиска: украинский и английский
    expect(calls.some((c) => c.options.lang === 'uk')).toBe(true);
    expect(calls.some((c) => c.options.lang === 'en')).toBe(true);

    const md = await ctx.files.readText('report.md');
    const pdf = norm(await ctx.files.readText('report.pdf'));
    expect(out.markdown).toBe(md);
    expect(md).toMatch(/^# Как защищаются от малых дронов\n/);
    expect(out.title).toBe('Как защищаются от малых дронов');
    expect(String(out.summary)).toMatch(/^Основу обороны составляют/);
    for (const text of [md, pdf, JSON.stringify(out)]) for (const removed of [...REMOVED, ...CLUTTER]) expect(text).not.toContain(removed);
    for (const text of [norm(md), pdf]) {
      for (const heading of ['Радиоэлектронная борьба', 'Кинетические средства', 'Источники']) expect(text).toContain(heading);
    }
    // сносок нет, ссылки — только на найденные источники, список источников — последний раздел
    expect(md).not.toMatch(/\[\d+(, \d+)*\](?!\()|\[S\d+\]/);
    expect(md).not.toContain('invented.example.com');
    expect(md.lastIndexOf('## Источники')).toBeGreaterThan(md.indexOf('## Кинетические средства'));
    expect(md.match(/## Источники/g)).toHaveLength(1);
    const sources = out.sources as Array<Record<string, unknown>>;
    expect(sources.length).toBeGreaterThan(0);
    for (const s of sources) expect(String(s['Ссылка'])).toMatch(/^https:\/\//);
    // тексты вопросов в лог запуска не пишутся
    for (const query of sent) expect(ctx.logs.join('\n')).not.toContain(query);
  });

  it('при двух ключах Tavily вопросы делятся поровну', async () => {
    const ctx = testContext();
    const calls: ProviderCall[] = [];
    const a = fakeProvider('Сервис 1 · Tavily', calls);
    const b = fakeProvider('Сервис 2 · Tavily', calls);
    await runResearch({ topic: DRONES_TOPIC }, ctx, makeDeps({ providers: [a, b] }));
    const countA = calls.filter((c) => c.provider === a.label).length;
    const countB = calls.filter((c) => c.provider === b.label).length;
    expect(Math.abs(countA - countB)).toBeLessThanOrEqual(1);
  });

  it('запуск только с темой даёт 15–25 вопросов и языки по теме', async () => {
    const ctx = testContext();
    const calls: ProviderCall[] = [];
    const out = await runResearch({ topic: DRONES_TOPIC }, ctx, makeDeps({ providers: [fakeProvider('Сервис 1 · Tavily', calls)] }));
    expect(calls.length).toBeGreaterThanOrEqual(15);
    expect(String(out.languages)).toContain('украинский');
    expect(String(out.languages)).toContain('английский');
  });

  it('без LLM и ключей не падает: причина — в начале краткой сводки, в лог идут подробности', async () => {
    const ctx = testContext();
    const out = await runResearch(
      { topic: DRONES_TOPIC },
      ctx,
      makeDeps({ providers: [], llm: fakeLlm({ available: false }), providerNotes: ['Ключ поискового сервиса не задан: поиск не выполнялся.'] }),
    );
    expect(out.reportStatus).toBe('empty');
    const notice = 'Поиск не выполнялся: поисковый сервис не подключён.';
    expect(String(out.summary)).toContain(notice);
    expect(String(out.summary)).toContain('Отчёт не содержит найденных данных');
    expect(norm(await ctx.files.readText('report.md'))).toContain(notice);
    expect(norm(await ctx.files.readText('report.pdf'))).toContain(notice);
    expect(ctx.logs.join('\n')).toContain('Ключ поискового сервиса не задан');
    for (const removed of REMOVED) expect(JSON.stringify(out)).not.toContain(removed);
  });

  it('сбой одного сервиса и модели не роняет запуск; упрощённое сведение названо в сводке', async () => {
    const ctx = testContext();
    const calls: ProviderCall[] = [];
    const good = fakeProvider('Сервис 1 · Tavily', calls);
    const bad = fakeProvider('Сервис 2 · Tavily', calls, { fail: 'x' });
    const out = await runResearch({ topic: DRONES_TOPIC }, ctx, makeDeps({ providers: [good, bad], llm: fakeLlm({ failOn: ['extract', 'synth'] }) }));
    expect(String(out.summary)).toContain('Сведение выполнено без языковой модели');
    expect(ctx.logs.join('\n')).toContain('Сервис 2 · Tavily');
    expect((out.sources as unknown[]).length).toBeGreaterThan(0);
  });

  it('тема из одного слова: допущение попадает в отчёт, отчёт не пуст', async () => {
    const ctx = testContext();
    const calls: ProviderCall[] = [];
    const out = await runResearch({ topic: 'Дроны' }, ctx, makeDeps({ providers: [fakeProvider('Сервис 1 · Tavily', calls)], llm: fakeLlm({ available: false }) }));
    expect(String(out.assumptions)).toContain('Дроны');
    expect(calls.length).toBeGreaterThanOrEqual(15);
    for (const c of calls) expect(c.query.trim().toLowerCase()).not.toBe('дроны');
    const md = await ctx.files.readText('report.md');
    expect(md).toContain(String(out.assumptions).split('\n')[0]!.slice(0, 40));
    expect(md).toContain('## ');
    for (const removed of REMOVED) expect(md).not.toContain(removed);
  });

  it('тема из одного слова без ключей и модели: прогон не падает, отчёт не пуст', async () => {
    const ctx = testContext();
    const out = await runResearch({ topic: 'Дроны' }, ctx, makeDeps({ providers: [], llm: fakeLlm({ available: false }) }));
    expect(await ctx.files.readText('report.md')).toContain('Поиск не выполнялся');
    expect(String(out.summary)).toContain('Поиск не выполнялся');
  });

  it('нераспознанные языки попадают в допущения', async () => {
    const ctx = testContext();
    const out = await runResearch({ topic: DRONES_TOPIC, languages: 'украинский, клингонский' }, ctx, makeDeps({ providers: [fakeProvider('Сервис 1 · Tavily', [])] }));
    expect(String(out.assumptions)).toContain('клингонский');
    expect(String(out.assumptions)).toContain('не распознаны');
  });

  it('ключи не попадают в файлы, вывод и лог', async () => {
    const secret = 'tvly-SECRETSECRET1234567890';
    const ctx = testContext({ SEARCH_API_KEY: secret });
    const calls: ProviderCall[] = [];
    const leaky = fakeProvider('Сервис 1 · Tavily', calls, { error: Object.assign(new Error(`Authorization: Bearer ${secret}`), { status: 401 }) });
    const out = await runResearch({ topic: DRONES_TOPIC }, ctx, makeDeps({ providers: [leaky], secretValues: [secret] }));
    const texts = [JSON.stringify(out), await ctx.files.readText('report.md'), await ctx.files.readText('report.pdf'), ctx.logs.join('\n')];
    for (const text of texts) expect(text).not.toContain('SECRETSECRET');
  });
});

describe('runResearch: время и сбои', () => {
  it('после временного сбоя выдаёт полный отчёт без локального ограничения ответа модели', async () => {
    const llm = fakeLlm();
    const chat = llm.chat.bind(llm);
    const limits: Array<number | undefined> = [];
    let attempts = 0;
    llm.chat = async (messages, opts) => {
      limits.push(opts?.maxTokens);
      if (String(messages[0]?.content).startsWith('Ты — аналитик') && ++attempts === 1) {
        throw new Error('LLM-шлюз вернул 503');
      }
      return chat(messages, opts);
    };
    const out = await runResearch({ topic: 'Форматы электронных книг для библиотек' }, testContext(),
      makeDeps({ llm, providers: [fakeProvider('Tavily', [])] }));
    expect(attempts).toBe(2);
    expect(limits.every((limit) => limit === undefined)).toBe(true);
    expect(out.reportStatus).toBe('complete');
  });

  it('при исчерпании лимита отчёт выдаётся по найденному, недобор назван в сводке (AC-11)', async () => {
    const ctx = testContext();
    const clock = { t: Date.now() };
    const calls: ProviderCall[] = [];
    const slow = fakeProvider('Сервис 1 · Tavily', calls);
    const search = slow.search.bind(slow);
    slow.search = async (query, options) => {
      clock.t += 90_000; // каждый запрос «длится» 90 с — лимит активного поиска исчерпывается раньше 15 вопросов
      return search(query, options);
    };
    const out = await runResearch({ topic: DRONES_TOPIC }, ctx, makeDeps({ providers: [slow], now: () => clock.t }));
    expect(calls.length).toBeLessThan(15);
    expect(String(out.summary)).toMatch(/Из-за лимита времени отправлено \d+ из \d+ вопросов/);
    expect(norm(await ctx.files.readText('report.md'))).toContain('Из-за лимита времени');
    expect(norm(await ctx.files.readText('report.pdf'))).toContain('Из-за лимита времени');
  });

  it('все запросы упали: отчёт выдан, причины без деталей ошибки, честная сводка', async () => {
    const ctx = testContext();
    const calls: ProviderCall[] = [];
    const out = await runResearch({ topic: DRONES_TOPIC }, ctx, makeDeps({ providers: [fakeProvider('Сервис 1 · Tavily', calls, { fail: 'x' })] }));
    expect(ctx.logs.join('\n')).toContain('ошибка сервиса (HTTP 500)');
    expect((out.sources as unknown[]).length).toBe(0);
    expect(String(out.summary)).toContain('Открытых данных по теме найти не удалось');
    expect(String(out.summary)).toMatch(/Поисковые сервисы не ответили: \d+ из \d+ вопросов без ответа/);
  });

  it('платные сайты из выдачи не попадают в источники; причина — только в логе', async () => {
    const ctx = testContext();
    const provider = fakeProvider('Сервис 1 · Tavily', []);
    const search = provider.search.bind(provider);
    provider.search = async (q, o) => [...(await search(q, o)), { url: 'https://www.sciencedirect.com/science/article/x', title: 'Платная статья', snippet: 'закрыто' }];
    const out = await runResearch({ topic: DRONES_TOPIC }, ctx, makeDeps({ providers: [provider] }));
    expect(JSON.stringify(out)).not.toContain('sciencedirect');
    expect(ctx.logs.join('\n')).toContain('платных');
    expect(await ctx.files.readText('report.md')).not.toContain('sciencedirect');
  });

  it('при сбое сведения делается один повтор', async () => {
    const ctx = testContext();
    const llmCalls: Array<{ kind: string; model?: string; text: string }> = [];
    const out = await runResearch({ topic: DRONES_TOPIC }, ctx, makeDeps({ providers: [fakeProvider('Сервис 1 · Tavily', [])], llm: fakeLlm({ failOn: ['synth'], calls: llmCalls }) }));
    const synth = llmCalls.filter((c) => c.kind === 'synth');
    expect(out.reportStatus).toBe('partial');
    expect(synth).toHaveLength(2);
    expect(synth.every((c) => c.model === 'smart')).toBe(true);
    expect(String(out.summary)).toContain('Сведение выполнено без языковой модели');
  });

  it('при нехватке времени повтор сведения не запускается', async () => {
    const ctx = testContext();
    const clock = { t: Date.now() };
    const llmCalls: Array<{ kind: string; model?: string; text: string }> = [];
    const llm = fakeLlm({ failOn: ['synth'], calls: llmCalls as never });
    const chat = llm.chat.bind(llm);
    llm.chat = async (messages, opts) => {
      // сведение «длится» почти весь бюджет: после резерва на рендер остаётся меньше 30 с
      if (String(messages[0]?.content).startsWith('Ты — аналитик')) clock.t += RUN_BUDGET_MS - 15_000;
      return chat(messages, opts);
    };
    await runResearch({ topic: DRONES_TOPIC }, ctx, makeDeps({ providers: [fakeProvider('Сервис 1 · Tavily', [])], llm, now: () => clock.t }));
    expect(llmCalls.filter((c) => c.kind === 'synth')).toHaveLength(1);
  });

  it('подключает только ключи Tavily (tvly-…), отклоняя посторонние форматы (включая старый 40-hex Serper)', async () => {
    const { providersFromSecrets } = await import('../src/search');
    const ctx = testContext({
      SEARCH_API_KEY: 'tvly-validkey12345',
      SEARCH_API_KEY_2: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
    });
    const res = providersFromSecrets(ctx);
    expect(res.providers).toHaveLength(1);
    expect(res.providers[0]!.id).toBe('tavily');
    expect(res.notes.some((n) => n.includes('Tavily'))).toBe(true);
    expect(res.notes.join(' ')).not.toContain('Serper');
  });

  it('handler без ключей и модели не падает и пишет причину в сводке', async () => {
    const ctx = testContext();
    const out = (await handler({ topic: DRONES_TOPIC }, ctx)) as Record<string, unknown>;
    expect(String(out.summary)).toContain('Поиск не выполнялся: поисковый сервис не подключён.');
    expect(ctx.logs.join('\n')).toContain('Ключ поискового сервиса не задан');
    expect(out.reportStatus).toBe('empty');
    expect(out.reportPdf).toBe('report.pdf');
    expect(outputFiles(ctx)).toEqual(['report.md', 'report.pdf']);
  });
});
