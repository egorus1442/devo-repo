import { describe, expect, it } from 'vitest';
import { handler } from '../src/handler';
import { runResearch } from '../src/research';
import { DRONES_TOPIC, fakeLlm, fakeProvider, makeDeps, testContext, type ProviderCall } from './helpers';

describe('runResearch: полный прогон', () => {
  it('выдаёт docx, pdf и журнал, вопросы не содержат тему, порядок отправки перемешан', async () => {
    const ctx = testContext();
    const calls: ProviderCall[] = [];
    const provider = fakeProvider('Сервис 1 · Tavily', calls);
    const deps = makeDeps({ providers: [provider] });

    const out = await runResearch({ topic: DRONES_TOPIC }, ctx, deps);

    expect(out.report).toBe('report.docx');
    expect(out.reportPdf).toBe('report.pdf');
    expect(out.researchLog).toBe('research-log.md');
    const planned = (out.queries as Array<Record<string, string>>).length;
    expect(planned).toBeGreaterThanOrEqual(15);
    expect(planned).toBeLessThanOrEqual(25);
    expect(calls).toHaveLength(planned);
    expect(provider.maxConcurrent).toBe(1);
    for (const call of calls) expect(call.query.toLowerCase()).not.toContain('беспилотник');
    // порядок отправки отличается от порядка составления
    const composed = (out.queries as Array<Record<string, string>>).map((q) => Number(q['№ составления']));
    expect(composed).not.toEqual([...composed].sort((a, b) => a - b));
    // паузы между вопросами
    expect(deps.sleeps.filter((ms) => ms >= 300).length).toBeGreaterThanOrEqual(planned - 1);
    // платные домены исключены, обязательные группы ищутся по своим доменам
    const domains = calls.flatMap((c) => c.options.includeDomains);
    for (const d of ['arxiv.org', 'patents.google.com', 'prozorro.gov.ua', 'rusi.org', 'brave1.gov.ua']) expect(domains).toContain(d);
    expect(calls.every((c) => c.options.excludeDomains.includes('sciencedirect.com'))).toBe(true);

    const docx = await ctx.files.readText('report.docx');
    const pdf = await ctx.files.readText('report.pdf');
    for (const text of [docx, pdf]) {
      expect(text).toContain('Краткая сводка');
      expect(text).toContain('Что не удалось найти');
      expect(text).toContain('Радиоэлектронная борьба');
      expect(text).toContain('Источники');
    }
    expect(docx.indexOf('Краткая сводка')).toBeLessThan(docx.indexOf('Радиоэлектронная борьба'));
    expect(String(out.stats)).toMatch(/Вопросов: \d+/);
    const sources = out.sources as Array<Record<string, unknown>>;
    expect(sources.length).toBeGreaterThan(0);
    for (const s of sources) {
      expect(String(s['Ссылка'])).toMatch(/^https:\/\//);
      expect(['высокая', 'средняя', 'низкая']).toContain(s['Надёжность']);
    }
  });

  it('при двух сервисах вопросы делятся поровну', async () => {
    const ctx = testContext();
    const calls: ProviderCall[] = [];
    const a = fakeProvider('Сервис 1 · Tavily', calls);
    const b = fakeProvider('Сервис 2 · Serper', calls);
    await runResearch({ topic: DRONES_TOPIC }, ctx, makeDeps({ providers: [a, b] }));
    const countA = calls.filter((c) => c.provider === a.label).length;
    const countB = calls.filter((c) => c.provider === b.label).length;
    expect(Math.abs(countA - countB)).toBeLessThanOrEqual(1);
  });

  it('без LLM и ключей не падает и пишет причины в «Что не удалось найти»', async () => {
    const ctx = testContext();
    const out = await runResearch(
      { topic: DRONES_TOPIC },
      ctx,
      makeDeps({ providers: [], llm: fakeLlm({ available: false }), providerNotes: ['Ключ поискового сервиса не задан: поиск не выполнялся.'] }),
    );
    expect(String(out.notFound)).toContain('Ключ поискового сервиса не задан');
    expect(await ctx.files.readText('report.pdf')).toContain('Что не удалось найти');
  });

  it('сбой одного сервиса и модели не роняет запуск', async () => {
    const ctx = testContext();
    const calls: ProviderCall[] = [];
    const good = fakeProvider('Сервис 1 · Tavily', calls);
    const bad = fakeProvider('Сервис 2 · Serper', calls, { fail: 'x' });
    const out = await runResearch({ topic: DRONES_TOPIC }, ctx, makeDeps({ providers: [good, bad], llm: fakeLlm({ failOn: ['extract', 'synth'] }) }));
    expect(String(out.notFound)).toContain('Сервис 2 · Serper');
    expect(String(out.notFound)).toContain('упрощённо');
    expect((out.sources as unknown[]).length).toBeGreaterThan(0);
  });

  it('тема из одного слова: допущение в начале отчёта, отчёт не пуст', async () => {
    const ctx = testContext();
    const calls: ProviderCall[] = [];
    const out = await runResearch({ topic: 'Дроны' }, ctx, makeDeps({ providers: [fakeProvider('Сервис 1 · Tavily', calls)], llm: fakeLlm({ available: false }) }));
    expect(String(out.assumptions)).toContain('Дроны');
    expect(calls.length).toBeGreaterThanOrEqual(15);
    for (const c of calls) expect(c.query.trim().toLowerCase()).not.toBe('дроны');
    const docx = await ctx.files.readText('report.docx');
    expect(docx.indexOf('Допущения')).toBeLessThan(docx.indexOf('Что нашлось'));
  });

  it('ключи не попадают в файлы и вывод', async () => {
    const secret = 'tvly-SECRETSECRET1234567890';
    const ctx = testContext({ SEARCH_API_KEY: secret });
    const calls: ProviderCall[] = [];
    const leaky = fakeProvider('Сервис 1 · Tavily', calls, { error: Object.assign(new Error(`Authorization: Bearer ${secret}`), { status: 401 }) });
    const out = await runResearch({ topic: DRONES_TOPIC }, ctx, makeDeps({ providers: [leaky], secretValues: [secret] }));
    const texts = [JSON.stringify(out), await ctx.files.readText('report.docx'), await ctx.files.readText('report.pdf'), await ctx.files.readText('research-log.md'), ctx.logs.join('\n')];
    for (const text of texts) expect(text).not.toContain('SECRETSECRET');
  });
});

describe('runResearch: время и сбои', () => {
  it('при исчерпании лимита отчёт выдаётся по найденному, недобор записан (AC-11)', async () => {
    const ctx = testContext();
    const clock = { t: Date.now() };
    const calls: ProviderCall[] = [];
    const slow = fakeProvider('Сервис 1 · Tavily', calls);
    const search = slow.search.bind(slow);
    slow.search = async (query, options) => {
      clock.t += 25_000; // каждый запрос «длится» 25 с
      return search(query, options);
    };
    const out = await runResearch({ topic: DRONES_TOPIC }, ctx, makeDeps({ providers: [slow], now: () => clock.t }));
    const queries = out.queries as Array<Record<string, string>>;
    expect(calls.length).toBeLessThan(queries.length);
    expect(String(out.notFound)).toMatch(/не отправлено \d+ из \d+ вопросов/);
    expect(queries.some((q) => q['Результат']?.includes('не хватило времени'))).toBe(true);
    expect(await ctx.files.readText('report.docx')).toContain('Что не удалось найти');
    expect(await ctx.files.readText('report.pdf')).toContain('не отправлено');
  });

  it('все запросы упали: отчёт выдан, причины без деталей ошибки', async () => {
    const ctx = testContext();
    const calls: ProviderCall[] = [];
    const out = await runResearch({ topic: DRONES_TOPIC }, ctx, makeDeps({ providers: [fakeProvider('Сервис 1 · Tavily', calls, { fail: 'x' })] }));
    expect(String(out.notFound)).toContain('ошибка сервиса (HTTP 500)');
    expect((out.sources as unknown[]).length).toBe(0);
    expect(String(out.summary)).toContain('Открытых данных по теме мало');
  });

  it('платные сайты из выдачи не попадают в источники', async () => {
    const ctx = testContext();
    const provider = fakeProvider('Сервис 1 · Tavily', []);
    const search = provider.search.bind(provider);
    provider.search = async (q, o) => [...(await search(q, o)), { url: 'https://www.sciencedirect.com/science/article/x', title: 'Платная статья', snippet: 'закрыто' }];
    const out = await runResearch({ topic: DRONES_TOPIC }, ctx, makeDeps({ providers: [provider] }));
    expect(JSON.stringify(out)).not.toContain('sciencedirect');
    expect(String(out.notFound)).toContain('платных');
  });

  it('вопросы журнала содержат все отправленные вопросы и по порядку отправки', async () => {
    const ctx = testContext();
    const calls: ProviderCall[] = [];
    const out = await runResearch({ topic: DRONES_TOPIC, languages: 'украинский, английский' }, ctx, makeDeps({ providers: [fakeProvider('Сервис 1 · Tavily', calls)] }));
    const log = out.queries as Array<Record<string, string>>;
    expect(log.map((q) => q['Вопрос'])).toEqual(calls.map((c) => c.query));
    expect(out.languages).toBe('украинский, английский');
    expect(await ctx.files.readText('research-log.md')).toContain(calls[0]!.query);
  });

  it('handler без ключей и модели не падает и пишет причину', async () => {
    const ctx = testContext();
    const out = (await handler({ topic: DRONES_TOPIC }, ctx)) as Record<string, unknown>;
    expect(String(out.notFound)).toContain('Ключ поискового сервиса не задан');
    expect(out.reportPdf).toBe('report.pdf');
  });
});
