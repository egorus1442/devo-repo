import type { AgentContext, AgentLlm } from '@office/agent-sdk';
import { createBudget, EXTRACT_DEADLINE_MS, formatDuration, SEARCH_STOP_MS } from './budget';
import { extractFacts, snippetFacts } from './extract';
import { languageName, normalizeInput } from './input';
import { buildPlan, finalizePlan } from './plan';
import { assignProviders, computePause, shuffleDifferent } from './privacy';
import { createRedactor } from './redact';
import { reportBlocks } from './report/blocks';
import { renderDocx } from './report/docx';
import { buildReport, plural, summaryText, type Report } from './report/model';
import { renderPdf } from './report/pdf';
import { describeError, type SearchProvider } from './search/types';
import { domainsForGroup, GROUP_ORDER, PAYWALLED, SOURCE_GROUPS, SourceRegistry } from './sources';
import { fallbackSynthesis, synthesize } from './synthesis';
import type { Fact, GroupId, QueryLogEntry, ResearchPlan, Source } from './types';

/** Всё, что зависит от среды: подменяется в тестах. */
export interface Deps {
  providers: SearchProvider[];
  /** Замечания о подключении сервисов (нет ключа, неизвестный формат; идут в ограничения запуска и в лог). */
  providerNotes: string[];
  /** Значения секретов — для санитизации вывода. */
  secretValues: string[];
  llm: AgentLlm;
  rng: () => number;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  now: () => number;
}

const RESULTS_PER_QUERY = 5;
const SEARCH_CALL_LIMIT_MS = 20_000;
const EXTRACT_CONCURRENCY = 3;
const AVG_RESPONSE_DEFAULT_MS = 2_000;

export function realSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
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

const questionsWord = (n: number) => `${n} ${plural(n, ['вопрос', 'вопроса', 'вопросов'])}`;

/** Домены группы для поиска: сначала предложенные моделью для темы, затем каталог группы. */
function groupDomains(group: GroupId, plan: ResearchPlan): string[] {
  return domainsForGroup(group, plan.extraDomains[group] ?? []);
}

interface SearchOutcome {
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
}

export async function runResearch(
  input: { topic?: unknown; depth?: unknown; languages?: unknown },
  ctx: AgentContext,
  deps: Deps,
): Promise<Record<string, unknown>> {
  const settings = normalizeInput(input);
  const redactor = createRedactor(deps.secretValues);
  const log = (text: string) => ctx.log(redactor.text(text));
  const progress = (percent: number, text: string) => ctx.progress(percent, redactor.text(text));
  const budget = createBudget(deps.now, ctx.signal);
  // Критичные ограничения идут в начало краткой сводки; остальные пометки — только в лог.
  const notices: string[] = [];
  const details: string[] = [...deps.providerNotes];

  progress(5, 'Разбираю тему');
  progress(10, 'Разбиваю тему на мелкие нейтральные вопросы');
  let plan: ResearchPlan;
  try {
    plan = await buildPlan(deps.llm, settings, budget);
  } catch {
    plan = finalizePlan(null, settings, 'сбой при составлении плана');
  }
  details.push(...plan.notes);
  log(`Планирование: ${formatDuration(budget.elapsed())}`);
  log(`План: ${questionsWord(plan.questions.length)}, языки: ${plan.languages.join(', ')}`);
  progress(15, `План готов: ${questionsWord(plan.questions.length)}, языки: ${plan.languages.map(languageName).join(', ')}`);

  const outcome = await searchPhase({ plan, ctx, deps, budget, progress, log });
  details.push(...outcome.details);
  log(`Поиск и извлечение завершены к ${formatDuration(budget.elapsed())}`);
  const sources = outcome.registry.all();
  const sentEntries = outcome.entries.filter((e) => e.status !== 'skipped');
  const failedEntries = sentEntries.filter((e) => e.status === 'error');
  if (deps.providers.length === 0) notices.push('Поиск не выполнялся: поисковый сервис не подключён.');
  else if (failedEntries.length > 0 && failedEntries.length * 2 >= sentEntries.length) {
    notices.push(`Поисковые сервисы не ответили: ${failedEntries.length} из ${sentEntries.length} вопросов без ответа.`);
  }
  if (outcome.skippedByTime > 0) {
    notices.push(`Из-за лимита 5 минут отправлено ${sentEntries.length} из ${outcome.entries.length} вопросов; отчёт собран по найденному.`);
  }

  progress(80, 'Свожу найденное в единое исследование');
  let synthesis = fallbackSynthesis(sources, outcome.facts);
  let simplified = false;
  try {
    const result = await synthesize({ llm: deps.llm, settings, plan, sources, facts: outcome.facts, budget });
    synthesis = result.synthesis;
    if (result.failure) {
      details.push(`Сведение выполнено упрощённо, без языковой модели: ${result.failure}.`);
      simplified = true;
    }
  } catch {
    details.push('Сведение выполнено упрощённо: сбой при обращении к модели.');
    simplified = true;
  }
  if (simplified) notices.push('Сведение выполнено без языковой модели: разделы сгруппированы по типам источников.');
  log(`Сведение завершено к ${formatDuration(budget.elapsed())}`);
  if (outcome.extractionFallbacks > 0) {
    const why = outcome.extractionFailures.length > 0 ? ` (${outcome.extractionFailures.join('; ')})` : '';
    details.push(`Факты взяты из сниппетов результатов без обработки моделью: по ${outcome.extractionFallbacks} из ${outcome.entries.length} вопросов${why}.`);
  }
  if (sources.length === 0 && sentEntries.length > 0 && !notices.some((n) => n.startsWith('Поисковые сервисы не ответили'))) {
    notices.push('Поиск не вернул доступных источников.');
  }
  if (sentEntries.length > 0) details.push(...languageGaps(plan, sources));
  // Пометки уходят в лог без текстов поисковых вопросов; значения секретов закрывает redactor.
  for (const detail of dedupe(details)) log(detail);

  progress(90, 'Собираю отчёт');
  const domainsByGroup: Partial<Record<GroupId, string[]>> = {};
  for (const group of GROUP_ORDER) domainsByGroup[group] = groupDomains(group, plan);
  const report = redactor.deep(
    buildReport({
      settings,
      plan,
      synthesis,
      sources,
      queries: outcome.entries,
      notices: dedupe(notices),
      domainsByGroup,
      date: new Date(deps.now()),
    }),
  );

  progress(95, 'Сохраняю docx и pdf');
  const files = await writeFiles(ctx, report);
  const stats = [
    `Вопросов: ${report.counts.planned}`,
    `отправлено: ${report.counts.sent}`,
    `сервисов: ${deps.providers.length}`,
    `источников: найдено ${report.counts.found}, в отчёте ${report.counts.cited}`,
    `время: ${formatDuration(budget.elapsed())}`,
  ].join(' · ');
  log(`Готово. ${stats}`);
  progress(100, 'Готово');

  return redactor.deep({
    ...files,
    summary: summaryText(report),
    assumptions: report.assumptions.length > 0 ? report.assumptions.join('\n') : 'Допущений нет: тема понята без уточнений.',
    languages: report.languages.join(', '),
    stats,
    searchedWhere: report.searched.map((r) => ({ 'Тип источников': r.group, 'Где искали': r.domains, Вопросов: r.questions, Результатов: r.results })),
    sources: report.sources.map((s) => ({ '№': s.n, Источник: s.title, Ссылка: s.url, Тип: s.type, Язык: s.language, Надёжность: s.reliability })),
  });
}

function dedupe(items: string[]): string[] {
  return [...new Set(items.filter(Boolean))];
}

function languageGaps(plan: ResearchPlan, sources: Source[]): string[] {
  return plan.languages
    .filter((lang) => !sources.some((s) => s.language === lang))
    .map((lang) => `На языке «${languageName(lang)}» подходящих источников не найдено.`);
}

async function writeFiles(ctx: AgentContext, report: Report): Promise<Record<string, string>> {
  const blocks = reportBlocks(report);
  const meta = { title: report.title };
  const out: Record<string, string> = {};
  const jobs: Array<Promise<void>> = [
    renderDocx(blocks, meta).then(async (buf) => {
      out.report = await ctx.files.write('report.docx', buf);
    }),
    renderPdf(blocks, meta).then(async (buf) => {
      out.reportPdf = await ctx.files.write('report.pdf', buf);
    }),
  ];
  const results = await Promise.allSettled(jobs);
  const failed = results.filter((r) => r.status === 'rejected');
  // Хотя бы один файл отчёта должен быть: иначе результат бесполезен.
  if (!out.report && !out.reportPdf) throw new Error('Не удалось сформировать файлы отчёта');
  for (const r of failed) ctx.log(`Файл отчёта не сформирован: ${String((r as PromiseRejectedResult).reason?.message ?? r.reason).slice(0, 200)}`);
  return out;
}

async function searchPhase(args: {
  plan: ResearchPlan;
  ctx: AgentContext;
  deps: Deps;
  budget: ReturnType<typeof createBudget>;
  progress: (percent: number, text: string) => void;
  log: (text: string) => void;
}): Promise<SearchOutcome> {
  const { plan, ctx, deps, budget, progress, log } = args;
  const entries: QueryLogEntry[] = plan.questions.map((q, i) => ({
    composed: i + 1,
    sentOrder: 0,
    text: q.text,
    lang: q.lang,
    group: q.group,
    service: '',
    status: 'skipped',
    found: 0,
    note: 'не отправлен',
  }));
  const registry = new SourceRegistry();
  const facts: Fact[] = [];
  const details: string[] = [];
  const extracted = new Set<number>();
  const pending = new Map<number, Source[]>();
  const limit = createLimiter(EXTRACT_CONCURRENCY);
  const extractionJobs: Array<Promise<void>> = [];
  let closed = false;
  let extractionFallbacks = 0;
  const extractionFailures = new Set<string>();
  let blocked = 0;

  // Порядок отправки отличается от порядка составления; сервисы чередуются.
  const order = shuffleDifferent(plan.questions.map((_, i) => i), deps.rng);
  const serviceOf = assignProviders(order.length, deps.providers.length);
  const errorsBy = new Map<string, { total: number; failed: number; reasons: Set<string> }>();
  const responseTimes: number[] = [];
  let sent = 0;
  let skippedByTime = 0;

  if (deps.providers.length === 0) {
    for (const entry of entries) entry.note = 'поиск не выполнялся: нет подключённых поисковых сервисов';
    return { entries, registry, facts, details, skippedByTime: 0, extractionFallbacks, extractionFailures: [] };
  }

  for (let pos = 0; pos < order.length; pos += 1) {
    if (ctx.signal.aborted || budget.elapsed() >= SEARCH_STOP_MS) {
      skippedByTime = order.length - pos;
      for (const idx of order.slice(pos)) entries[idx]!.note = 'не отправлен: не хватило времени';
      break;
    }
    const idx = order[pos]!;
    const question = plan.questions[idx]!;
    const entry = entries[idx]!;
    const provider = deps.providers[serviceOf[pos]!]!;
    entry.service = provider.label;
    entry.sentOrder = (sent += 1);
    progress(20 + Math.round((55 * pos) / order.length), `Поиск ${pos + 1} из ${order.length}`);

    const stat = errorsBy.get(provider.label) ?? { total: 0, failed: 0, reasons: new Set<string>() };
    errorsBy.set(provider.label, stat);
    stat.total += 1;
    const started = deps.now();
    try {
      const include = groupDomains(question.group, plan);
      const hits = await provider.search(question.text, {
        lang: question.lang,
        group: question.group,
        includeDomains: include,
        excludeDomains: PAYWALLED,
        maxResults: RESULTS_PER_QUERY,
        signal: budget.signalFor(SEARCH_CALL_LIMIT_MS),
      });
      const found: Source[] = [];
      for (const hit of hits) {
        const source = registry.add({ url: hit.url, title: hit.title, snippet: hit.snippet, date: hit.date }, { group: question.group, lang: question.lang, question: idx });
        if (source) found.push(source);
        else blocked += 1;
      }
      entry.found = found.length;
      entry.status = found.length > 0 ? 'ok' : 'empty';
      entry.note = '';
      if (found.length > 0) {
        pending.set(idx, found);
        extractionJobs.push(
          limit(async () => {
            const result = await extractFacts(deps.llm, question, idx, found, budget).catch(() => ({ facts: snippetFacts(idx, found), usedModel: false, failure: 'сбой извлечения' }));
            if (closed) return;
            if (!result.usedModel) {
              extractionFallbacks += 1;
              if (result.failure) extractionFailures.add(result.failure);
            }
            facts.push(...result.facts);
            extracted.add(idx);
          }),
        );
      }
    } catch (err) {
      stat.failed += 1;
      const reason = describeError(err);
      stat.reasons.add(reason);
      entry.status = 'error';
      entry.found = 0;
      entry.note = reason;
      log(`Вопрос ${entry.sentOrder}: ${provider.label}: ${reason}`);
    }
    responseTimes.push(deps.now() - started);

    if (pos < order.length - 1) {
      const avg = responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length || AVG_RESPONSE_DEFAULT_MS;
      const pause = computePause(deps.rng, order.length - 1 - pos, SEARCH_STOP_MS - budget.elapsed(), avg);
      await deps.sleep(pause, ctx.signal);
    }
  }

  // Ждём незавершённое извлечение не дольше отметки EXTRACT_DEADLINE_MS.
  progress(78, 'Извлекаю факты из найденного');
  const wait = new AbortController();
  await Promise.race([
    Promise.allSettled(extractionJobs),
    deps.sleep(Math.max(0, EXTRACT_DEADLINE_MS - budget.elapsed()), AbortSignal.any([ctx.signal, wait.signal])),
  ]);
  wait.abort();
  closed = true;
  for (const [idx, found] of pending) {
    if (extracted.has(idx)) continue;
    facts.push(...snippetFacts(idx, found));
    extractionFallbacks += 1;
  }

  if (skippedByTime > 0) details.push(`Не хватило времени: не отправлено ${skippedByTime} из ${order.length} вопросов (лимит запуска 5 минут).`);
  for (const [label, stat] of errorsBy) {
    if (stat.failed > 0) details.push(`${label}: ${stat.failed} из ${stat.total} вопросов без ответа (${[...stat.reasons].join('; ')}).`);
  }
  for (const group of GROUP_ORDER) {
    const own = entries.filter((e) => e.group === group && e.status !== 'skipped');
    if (own.length > 0 && own.every((e) => e.found === 0)) {
      const failed = own.filter((e) => e.status === 'error').length;
      details.push(`${SOURCE_GROUPS[group].title}: результатов нет (вопросов: ${own.length}${failed > 0 ? `, с ошибкой: ${failed}` : ''}).`);
    }
  }
  if (blocked > 0) details.push(`Отброшено результатов с платных, закрытых сайтов и страниц входа или сверх лимита: ${blocked}.`);

  return { entries, registry, facts, details, skippedByTime, extractionFallbacks, extractionFailures: [...extractionFailures] };
}
