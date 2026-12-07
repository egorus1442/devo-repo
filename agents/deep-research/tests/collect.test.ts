import { describe, expect, it } from 'vitest';
import { cleanPage } from '../src/collect';
import { spreadFacts } from '../src/extract';
import { parseQuestions } from '../src/plan';
import { runResearch } from '../src/research';
import {
  DRONES_TOPIC,
  fakeLlm,
  fakeProvider,
  makeDeps,
  PAGE_MARK,
  testContext,
  type FakeLlmOptions,
  type LlmCallKind,
  type ProviderCall,
  type ReadCall,
} from './helpers';

async function run(opts: { depth?: string; readError?: Error; failOn?: LlmCallKind[] } = {}) {
  const ctx = testContext();
  const calls: ProviderCall[] = [];
  const reads: ReadCall[] = [];
  const llmCalls: NonNullable<FakeLlmOptions['calls']> = [];
  const provider = fakeProvider('Сервис 1 · Tavily', calls, { reads, readError: opts.readError });
  const deps = makeDeps({ providers: [provider], llm: fakeLlm({ calls: llmCalls, failOn: opts.failOn }) });
  const out = await runResearch({ topic: DRONES_TOPIC, ...(opts.depth ? { depth: opts.depth } : {}) }, ctx, deps);
  return { ctx, out, calls, reads, llmCalls };
}

describe('сбор материалов: чтение страниц', () => {
  it('читает лучшие страницы каждого вопроса под тот же вопрос и не читает страницу дважды', async () => {
    const { calls, reads, llmCalls } = await run();

    expect(reads.length).toBeGreaterThan(0);
    const sent = new Set(calls.map((c) => c.query));
    for (const read of reads) {
      expect(read.urls.length).toBeLessThanOrEqual(3);
      expect(sent.has(read.options.query)).toBe(true);
    }
    const urls = reads.flatMap((r) => r.urls);
    expect(new Set(urls).size).toBe(urls.length);

    const extracts = llmCalls.filter((c) => c.kind === 'extract');
    expect(extracts.some((c) => c.text.includes(PAGE_MARK))).toBe(true);
    expect(extracts.some((c) => c.text.includes('до 10 самых содержательных фактов'))).toBe(true);
  });

  it('если страницы не читаются, факты берутся из сниппетов и отчёт всё равно собирается', async () => {
    const { out, ctx, llmCalls } = await run({ readError: Object.assign(new Error('quota'), { status: 432 }) });

    expect(out.reportMd).toBe('report.md');
    const extracts = llmCalls.filter((c) => c.kind === 'extract');
    expect(extracts.length).toBeGreaterThan(0);
    expect(extracts.every((c) => !c.text.includes(PAGE_MARK))).toBe(true);
    expect(ctx.logs.join('\n')).toMatch(/Не удалось прочитать страниц: \d+ из \d+ \(лимит запросов исчерпан \(HTTP 432\)\)/);
  });

  it('cleanPage убирает ссылки и пустые строки', () => {
    expect(cleanPage('Текст [ссылка](https://a.example/x)  и\n\n\n  https://b.example/y дальше')).toBe('Текст ссылка и\nдальше');
  });
});

describe('сбор материалов: добор по пробелам', () => {
  it('после первого раунда модель ищет пробелы; новые вопросы проходят проверку приватности и повторов', async () => {
    const { calls, llmCalls, ctx } = await run();

    const followup = llmCalls.find((c) => c.kind === 'followup');
    expect(followup).toBeDefined();
    expect(followup!.text).toContain('Уже заданные поисковые вопросы');
    expect(followup!.text).toContain('Собранные факты');
    // запрос о пробелах идёт после извлечения фактов первого раунда
    const firstExtract = llmCalls.findIndex((c) => c.kind === 'extract');
    expect(firstExtract).toBeGreaterThanOrEqual(0);
    expect(llmCalls.indexOf(followup!)).toBeGreaterThan(firstExtract);

    const queries = calls.map((c) => c.query);
    const fresh = calls.find((c) => c.query === 'battery cell production timeline report');
    expect(fresh?.options.recency).toBe('year');
    const exact = calls.find((c) => c.query === '"MIL-DTL-38999" connector datasheet');
    expect(exact?.options.exactMatch).toBe(true);
    const stats = calls.find((c) => c.query === 'государственная статистика поставок компонентов');
    expect(stats).toBeDefined();
    expect(stats!.options.recency).toBeUndefined();
    // повтор вопроса плана не отправляется второй раз, вопрос с темой целиком не отправляется вовсе
    expect(queries.filter((q) => q === 'jammer systems small UAS')).toHaveLength(1);
    expect(queries).not.toContain('дроны оборона Украина Европа');
    // в лог — только число вопросов добора, без их текстов
    const logs = ctx.logs.join('\n');
    expect(logs).toMatch(/Добор по пробелам: 3 вопроса/);
    expect(logs).not.toContain('battery cell production');
  });

  it('при сбое модели на поиске пробелов прогон завершается по первому раунду', async () => {
    const { out, calls, ctx } = await run({ failOn: ['followup'] });

    expect(out.reportMd).toBe('report.md');
    expect(calls.map((c) => c.query)).not.toContain('battery cell production timeline report');
    expect(ctx.logs.join('\n')).toContain('Добор по пробелам пропущен');
  });
});

describe('фильтры поиска в вопросах', () => {
  it('exact остаётся только при фразе в кавычках, кавычки приводятся к прямым; неизвестный recency отбрасывается', () => {
    const parsed = parseQuestions([
      { q: 'маркировка «AB-12» плата', lang: 'ru', group: 'web', exact: true },
      { q: 'connector datasheet', lang: 'en', group: 'web', exact: true },
      { q: 'news on production', lang: 'en', group: 'news', recency: 'month' },
      { q: 'old archive', lang: 'en', group: 'web', recency: 'century' },
    ]);
    expect(parsed[0]).toMatchObject({ text: 'маркировка "AB-12" плата', exact: true });
    expect(parsed[1]!.exact).toBeUndefined();
    expect(parsed[2]!.recency).toBe('month');
    expect(parsed[3]!.recency).toBeUndefined();
  });
});

describe('spreadFacts', () => {
  it('берёт факты поровну по вопросам, а не первые подряд', () => {
    const facts = [0, 0, 0, 0, 1, 1, 2].map((question, i) => ({ text: `f${i}`, sources: [1], question }));
    expect(spreadFacts(facts, 3).map((f) => f.question)).toEqual([0, 1, 2]);
    expect(spreadFacts(facts, 10)).toHaveLength(7);
  });
});
