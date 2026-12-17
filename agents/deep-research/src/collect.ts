import type { AgentLlm } from '@office/agent-sdk';
import { READ_CALL_LIMIT_MS, type Budget } from './budget';
import { extractFacts, snippetFacts } from './extract';
import { assignProviders, computePause, shuffleDifferent } from './privacy';
import { describeError, type SearchProvider } from './search/types';
import { domainsForGroup, GROUP_ORDER, normalizeUrl, PAYWALLED, SOURCE_GROUPS, SourceRegistry } from './sources';
import type { Fact, GroupId, PlanQuestion, QueryLogEntry, ResearchPlan, Source } from './types';

const RESULTS_PER_QUERY = 5;
const SEARCH_CALL_LIMIT_MS = 20_000;
const EXTRACT_CONCURRENCY = 3;
const AVG_RESPONSE_DEFAULT_MS = 2_000;
const MAX_SOURCES = 200;
/** Сколько символов текста страницы сохраняется у источника. */
const MAX_PAGE_CHARS = 3_000;
const QUOTA_ERROR = /HTTP (401|403|432|433)/;

export interface CollectorDeps {
  providers: SearchProvider[];
  llm: AgentLlm;
  rng: () => number;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  now: () => number;
}

export interface RoundOptions {
  /** Индексы вопросов плана, которые отправляются в этом раунде. */
  indexes: number[];
  /** После этой отметки бюджета вопросы раунда не отправляются. */
  stopAt: number;
  /** Диапазон прогресса раунда, %. */
  progress: [number, number];
  /** Опциональный сигнал конкретного вызова модуля (объединяется с общим сигналом коллектора). */
  signal?: AbortSignal;
}

export interface CollectOutcome {
  entries: QueryLogEntry[];
  registry: SourceRegistry;
  facts: Fact[];
  /** Технические пометки для лога (в отчёт не идут). */
  details: string[];
  /** Сколько вопросов не отправлено из-за лимита времени. */
  skippedByTime: number;
  extractionFallbacks: number;
  /** Причины сбоев извлечения фактов (короткие). */
  extractionFailures: string[];
  pagesRead: number;
}

/**
 * Сбор материалов (Модуль №1): обезличенный поиск раундами, чтение лучших страниц
 * каждого вопроса и извлечение фактов из прочитанного. Раунды разделяют один реестр источников,
 * поэтому страница, прочитанная для одного вопроса, не читается повторно.
 */
export function createCollector(args: {
  plan: ResearchPlan;
  deps: CollectorDeps;
  signal: AbortSignal;
  budget: Budget;
  /** Сколько лучших страниц читать по каждому вопросу (0 — только сниппеты). */
  pagesPerQuestion: number;
  progress: (percent: number, text: string) => void;
  log: (text: string) => void;
  /** Общий реестр источников Доски расследования (если передан — переиспользуется между вызовами). */
  registry?: SourceRegistry;
}) {
  const { plan, deps, signal, budget, pagesPerQuestion, progress, log } = args;
  const entries: QueryLogEntry[] = [];
  const registry = args.registry ?? new SourceRegistry(MAX_SOURCES);
  const facts: Fact[] = [];
  const pending = new Map<number, Source[]>();
  const done = new Set<number>();
  const settled = new Set<number>();
  const jobs: Array<Promise<void>> = [];
  const limit = createLimiter(EXTRACT_CONCURRENCY);
  const exhausted = new Set<number>();
  const readOff = new Set<SearchProvider>();
  const readAttempted = new Set<string>();
  const readFailures = new Set<string>();
  const extractionFailures = new Set<string>();
  const errorsBy = new Map<string, { total: number; failed: number; reasons: Set<string> }>();
  const responseTimes: number[] = [];
  let sent = 0;
  let skippedByTime = 0;
  let extractionFallbacks = 0;
  let blocked = 0;
  let pagesRead = 0;
  let pagesMissed = 0;

  function entryFor(idx: number): QueryLogEntry {
    const q = plan.questions[idx]!;
    entries[idx] ??= {
      composed: idx + 1,
      sentOrder: 0,
      text: q.text,
      lang: q.lang,
      group: q.group,
      service: '',
      status: 'skipped',
      found: 0,
      note: 'не отправлен',
    };
    return entries[idx]!;
  }

  function aliveProvider(preferred: number): number {
    if (!exhausted.has(preferred)) return preferred;
    return deps.providers.findIndex((_, i) => !exhausted.has(i));
  }

  async function readPages(provider: SearchProvider, question: PlanQuestion, found: Source[]): Promise<void> {
    if (!provider.read || pagesPerQuestion <= 0 || readOff.has(provider)) return;
    const targets = found.filter((s) => !s.content && !readAttempted.has(normalizeUrl(s.url))).slice(0, pagesPerQuestion);
    if (targets.length === 0) return;
    for (const s of targets) readAttempted.add(normalizeUrl(s.url));
    try {
      const pages = await provider.read(
        targets.map((s) => s.url),
        { query: question.text, signal: budget.signalFor(READ_CALL_LIMIT_MS) },
      );
      const byUrl = new Map(pages.map((p) => [normalizeUrl(p.url), p.text]));
      for (const source of targets) {
        const text = cleanPage(byUrl.get(normalizeUrl(source.url)) ?? '');
        if (text.length >= 200) {
          source.content = text.slice(0, MAX_PAGE_CHARS);
          pagesRead += 1;
        } else {
          pagesMissed += 1;
        }
      }
    } catch (err) {
      const reason = describeError(err);
      readFailures.add(reason);
      pagesMissed += targets.length;
      if (QUOTA_ERROR.test(reason)) readOff.add(provider);
    }
  }

  function scheduleFacts(idx: number, question: PlanQuestion, provider: SearchProvider, found: Source[]): void {
    pending.set(idx, found);
    jobs.push(
      limit(async () => {
        if (settled.has(idx)) return;
        await readPages(provider, question, found);
        const result = await extractFacts(deps.llm, question, idx, found, budget).catch(() => ({
          facts: snippetFacts(idx, found),
          usedModel: false,
          failure: 'сбой извлечения',
        }));
        if (settled.has(idx)) return;
        if (!result.usedModel) {
          extractionFallbacks += 1;
          if (result.failure) extractionFailures.add(result.failure);
        }
        facts.push(...result.facts);
        done.add(idx);
      }),
    );
  }

  /** Обезличенный поиск по вопросам раунда: порядок отправки перемешан, сервисы чередуются, паузы случайные. */
  async function round(opts: RoundOptions): Promise<void> {
    for (const idx of opts.indexes) entryFor(idx);
    if (deps.providers.length === 0) {
      for (const idx of opts.indexes) entries[idx]!.note = 'поиск не выполнялся: нет подключённых поисковых сервисов';
      return;
    }
    const order = shuffleDifferent(opts.indexes, deps.rng);
    const serviceOf = assignProviders(order.length, deps.providers.length);
    const [from, to] = opts.progress;
    const roundSignal = opts.signal ? AbortSignal.any([signal, opts.signal]) : signal;

    for (let pos = 0; pos < order.length; pos += 1) {
      if (roundSignal.aborted || budget.elapsed() >= opts.stopAt) {
        const rest = order.slice(pos);
        skippedByTime += rest.length;
        for (const idx of rest) entries[idx]!.note = 'не отправлен: не хватило времени';
        break;
      }
      const providerIdx = aliveProvider(serviceOf[pos]!);
      if (providerIdx < 0) break;
      const idx = order[pos]!;
      const question = plan.questions[idx]!;
      const entry = entries[idx]!;
      const provider = deps.providers[providerIdx]!;
      entry.service = provider.label;
      entry.sentOrder = (sent += 1);
      progress(from + Math.round(((to - from) * pos) / order.length), `Поиск ${pos + 1} из ${order.length}`);

      const stat = errorsBy.get(provider.label) ?? { total: 0, failed: 0, reasons: new Set<string>() };
      errorsBy.set(provider.label, stat);
      stat.total += 1;
      const started = deps.now();
      try {
        const hits = await provider.search(question.text, {
          lang: question.lang,
          group: question.group,
          includeDomains: groupDomains(question.group, plan),
          excludeDomains: PAYWALLED,
          maxResults: RESULTS_PER_QUERY,
          ...(question.recency ? { recency: question.recency } : {}),
          ...(question.exact ? { exactMatch: true } : {}),
          signal: budget.signalFor(SEARCH_CALL_LIMIT_MS),
        });
        const found: Source[] = [];
        for (const hit of hits) {
          const source = registry.add(
            { url: hit.url, title: hit.title, snippet: hit.snippet, date: hit.date },
            { group: question.group, lang: question.lang, question: idx },
          );
          if (source) found.push(source);
          else blocked += 1;
        }
        entry.found = found.length;
        entry.status = found.length > 0 ? 'ok' : 'empty';
        entry.note = '';
        if (found.length > 0) scheduleFacts(idx, question, provider, found);
      } catch (err) {
        const reason = describeError(err);
        stat.failed += 1;
        stat.reasons.add(reason);
        entry.status = 'error';
        entry.found = 0;
        entry.note = reason;
        log(`Вопрос ${entry.sentOrder}: ${provider.label}: ${reason}`);
        if (QUOTA_ERROR.test(reason)) {
          exhausted.add(providerIdx);
          if (exhausted.size >= deps.providers.length) {
            for (const restIdx of order.slice(pos + 1)) {
              const rest = entries[restIdx]!;
              Object.assign(rest, { service: provider.label, sentOrder: (sent += 1), status: 'error', found: 0, note: reason });
              stat.total += 1;
              stat.failed += 1;
            }
            log(`${provider.label}: ключ отклонён или квота исчерпана (${reason}), оставшиеся запросы остановлены.`);
            break;
          }
        }
      }
      responseTimes.push(deps.now() - started);

      if (pos < order.length - 1) {
        const avg = responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length || AVG_RESPONSE_DEFAULT_MS;
        await deps.sleep(computePause(deps.rng, order.length - 1 - pos, opts.stopAt - budget.elapsed(), avg), roundSignal);
      }
    }
  }

  /** Ждёт чтение и извлечение не дольше отметки `deadline`; по незавершённым вопросам берутся сниппеты. */
  async function settle(deadline: number, callSignal?: AbortSignal): Promise<void> {
    const activeSignal = callSignal ? AbortSignal.any([signal, callSignal]) : signal;
    const wait = new AbortController();
    await Promise.race([
      Promise.allSettled(jobs),
      deps.sleep(Math.max(0, deadline - budget.elapsed()), AbortSignal.any([activeSignal, wait.signal])),
    ]);
    wait.abort();
    for (const [idx, found] of pending) {
      if (settled.has(idx)) continue;
      settled.add(idx);
      if (done.has(idx)) continue;
      facts.push(...snippetFacts(idx, found));
      extractionFallbacks += 1;
    }
  }

  function outcome(): CollectOutcome {
    const details: string[] = [];
    if (skippedByTime > 0) details.push(`Не хватило времени: не отправлено ${skippedByTime} из ${entries.filter(Boolean).length} вопросов.`);
    for (const [label, stat] of errorsBy) {
      if (stat.failed > 0) details.push(`${label}: ${stat.failed} из ${stat.total} вопросов без ответа (${[...stat.reasons].join('; ')}).`);
    }
    const all = entries.filter(Boolean);
    for (const group of GROUP_ORDER) {
      const own = all.filter((e) => e.group === group && e.status !== 'skipped');
      if (own.length > 0 && own.every((e) => e.found === 0)) {
        const failed = own.filter((e) => e.status === 'error').length;
        details.push(`${SOURCE_GROUPS[group].title}: результатов нет (вопросов: ${own.length}${failed > 0 ? `, с ошибкой: ${failed}` : ''}).`);
      }
    }
    if (blocked > 0) details.push(`Отброшено результатов с платных, закрытых сайтов и страниц входа или сверх лимита: ${blocked}.`);
    if (pagesMissed > 0) {
      const why = readFailures.size > 0 ? ` (${[...readFailures].slice(0, 2).join('; ')})` : '';
      details.push(`Не удалось прочитать страниц: ${pagesMissed} из ${pagesRead + pagesMissed}${why}; по ним использованы сниппеты.`);
    }
    return {
      entries: all,
      registry,
      facts,
      details,
      skippedByTime,
      extractionFallbacks,
      extractionFailures: [...extractionFailures],
      pagesRead,
    };
  }

  return {
    round,
    settle,
    outcome,
    /** Остался ли хотя бы один сервис с живым ключом. */
    canSearch: () => deps.providers.length > 0 && exhausted.size < deps.providers.length,
    facts: (): readonly Fact[] => facts,
  };
}

export type Collector = ReturnType<typeof createCollector>;

/** Домены группы для поиска: для `web` — весь открытый интернет (`[]`), для спецгрупп — предложенные моделью + каталог. */
function groupDomains(group: GroupId, plan: ResearchPlan): string[] {
  if (group === 'web') return [];
  return domainsForGroup(group, plan.extraDomains[group] ?? []);
}

/** Текст страницы без служебной разметки и пустых строк. */
export function cleanPage(raw: string): string {
  return raw
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function createLimiter(max: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  const next = () => {
    active -= 1;
    queue.shift()?.();
  };
  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const run = () => {
        active += 1;
        task().then(resolve, reject).finally(next);
      };
      if (active < max) run();
      else queue.push(run);
    });
}
