import {
  EXTRACT_DEADLINE_MS,
  FOLLOWUP_START_MS,
  formatDuration,
  ROUND1_SETTLE_MS,
  ROUND1_STOP_MS,
  SEARCH_STOP_MS,
  SYNTH_RESERVE_MS,
} from '../budget';
import { type CollectOutcome, createCollector } from '../collect';
import { shorten } from '../extract';
import { planFollowUp } from '../followup';
import { type Detail, isKnownLanguage, languageName } from '../input';
import { buildOrchestratedPlan, fallbackHypotheses, mergeAssumptions } from '../orchestrator';
import { finalizePlan, parseQuestions } from '../plan';
import { isNeutralEnough, tokens } from '../privacy';
import { detectLanguage, SOURCE_GROUPS } from '../sources';
import type { Fact, GroupId, PlanQuestion, ResearchPlan } from '../types';
import type {
  EvidenceItem,
  InvestigationState,
  ToolCallResult,
  ToolExecutionContext,
  ToolModule,
} from './types';

export const MAX_TARGETED_QUERIES = 8;
/** Запас сверх внутреннего срока извлечения: модуль должен успеть сам дособрать результат до внешнего таймаута. */
const TOOL_TIMEOUT_MARGIN_MS = 180_000;
const PAGES_PER_QUESTION: Record<Detail, number> = { brief: 2, standard: 3, max: 4 };

export type SearchIntent = 'verify' | 'falsify';

interface CleanDeepSearchArgs extends Record<string, unknown> {
  mode: 'broad' | 'targeted';
  /** `falsify` — проверка версий «почему это неверно»: запросы нацелены на критику и опровержения. */
  intent: SearchIntent;
  accepted: PlanQuestion[];
  rejectedCount: number;
}

/** Слово-маркер опровержения на языке запроса: добавляется, если в запросе нет своего. */
const COUNTER_TERMS: Record<string, string> = {
  en: 'criticism',
  ru: 'критика',
  uk: 'критика',
  pl: 'krytyka',
  de: 'Kritik',
  fr: 'critique',
  es: 'críticas',
  it: 'critiche',
  cs: 'kritika',
};
const COUNTER_MARKERS =
  /(critic|limitation|drawback|flaw|debunk|myth|fail|controvers|disprov|refut|counter|критик|недостат|опроверг|миф|ошибк|недолік|спростув|krytyk|kritik|wady|crític|critiq)/i;

/** Запрос режима «почему это неверно»: если в нём нет маркера опровержения, дописывается маркер на языке запроса. */
export function toFalsifyQuery(text: string, lang: string): string {
  if (COUNTER_MARKERS.test(text)) return text;
  return `${text} ${COUNTER_TERMS[lang] ?? COUNTER_TERMS.en}`;
}

function pluralWord(n: number, forms: [string, string, string]): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return `${n} ${forms[0]}`;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return `${n} ${forms[1]}`;
  return `${n} ${forms[2]}`;
}

const queryKey = (text: string) => [...new Set(tokens(text))].sort().join(' ');

function normalizeQueryLanguage(q: PlanQuestion, fallbackLang: string): string {
  const cyrillic = /[а-яёіїєґ]/i.test(q.text);
  let lang = isKnownLanguage(q.lang) ? q.lang : detectLanguage(q.text, fallbackLang);
  if (cyrillic && lang !== 'ru' && lang !== 'uk') lang = detectLanguage(q.text, 'ru');
  else if (cyrillic && /[іїєґ]/i.test(q.text)) lang = 'uk';
  else if (!cyrillic && (lang === 'ru' || lang === 'uk')) lang = 'en';
  return lang;
}

function viewStateAsPlan(state: InvestigationState): ResearchPlan {
  return {
    questions: state.questions,
    languages: state.languages,
    concepts: state.concepts,
    assumptions: state.assumptions,
    sections: state.sections,
    extraSources: state.extraSources,
    extraDomains: state.extraDomains,
    notes: [],
    ...(state.hypotheses.length > 0 ? { hypotheses: state.hypotheses } : {}),
  };
}

function syncPlanIntoState(plan: ResearchPlan, state: InvestigationState): void {
  if (plan.hypotheses && plan.hypotheses.length > 0) {
    if (state.hypotheses.length === 0) {
      state.hypotheses = [...plan.hypotheses];
    } else {
      const byId = new Map(state.hypotheses.map((h) => [h.id, h]));
      state.hypotheses = plan.hypotheses.map((h) => {
        const prev = byId.get(h.id);
        return prev ? { ...h, status: prev.status ?? h.status, verdictNote: prev.verdictNote ?? h.verdictNote } : h;
      });
    }
  }
  for (const lang of plan.languages) {
    if (!state.languages.includes(lang)) state.languages.push(lang);
  }
  if (state.concepts.length === 0 && plan.concepts.length > 0) {
    state.concepts = [...plan.concepts];
  } else {
    for (const concept of plan.concepts) {
      const head = concept[0]?.toLowerCase();
      if (head && !state.concepts.some((c) => c[0]?.toLowerCase() === head)) state.concepts.push(concept);
    }
  }
  state.assumptions = mergeAssumptions(plan.assumptions, state.assumptions);
  if (state.sections.length === 0 && plan.sections.length > 0) {
    state.sections = [...plan.sections];
  }
  for (const src of plan.extraSources) {
    if (!state.extraSources.some((s) => s.name === src.name)) state.extraSources.push(src);
  }
  for (const [group, doms] of Object.entries(plan.extraDomains) as Array<[GroupId, string[] | undefined]>) {
    if (!doms || doms.length === 0) continue;
    const target = (state.extraDomains[group] ??= []);
    for (const d of doms) if (!target.includes(d)) target.push(d);
  }
  state.details.push(...plan.notes);
}

function mergeOutcomeIntoState(outcome: CollectOutcome, state: InvestigationState, followNotes: string[] = []): void {
  state.entries.push(...outcome.entries);
  state.facts.push(...outcome.facts);
  state.details.push(...followNotes, ...outcome.details);
  state.skippedByTime += outcome.skippedByTime;
  state.extractionFallbacks += outcome.extractionFallbacks;
  for (const failure of outcome.extractionFailures) {
    if (!state.extractionFailures.includes(failure)) state.extractionFailures.push(failure);
  }
  state.pagesRead += outcome.pagesRead;
}

function buildSearchEvidence(
  newFacts: readonly Fact[],
  state: InvestigationState,
  nextEvidenceId: ToolExecutionContext['nextEvidenceId'],
  modeLabel: 'broad' | 'targeted' | 'falsify',
): EvidenceItem[] {
  if (newFacts.length === 0) return [];
  const buckets = new Map<string, { title: string; hypothesisIds: string[]; facts: Fact[] }>();
  const hypTitleById = new Map(state.hypotheses.map((h) => [h.id, h.title]));
  const hypLabel = { broad: 'Поиск', targeted: 'Прицельный поиск', falsify: 'Проверка на опровержение' }[modeLabel];
  const groupLabel = { broad: 'Материалы', targeted: 'Прицельная проверка', falsify: 'Контрольная проверка на опровержение' }[modeLabel];

  for (const fact of newFacts) {
    const q = state.questions[fact.question];
    const hId = q?.hypothesisId;
    if (hId) {
      const key = `hyp:${hId}`;
      const bucket = buckets.get(key) ?? {
        title: `${hypLabel} по ${hId}: ${hypTitleById.get(hId) ?? hId}`,
        hypothesisIds: [hId],
        facts: [],
      };
      bucket.facts.push(fact);
      buckets.set(key, bucket);
    } else {
      const group = q?.group ?? 'web';
      const key = `grp:${group}`;
      const bucket = buckets.get(key) ?? {
        title: `${groupLabel} · ${SOURCE_GROUPS[group].title}`,
        hypothesisIds: [],
        facts: [],
      };
      bucket.facts.push(fact);
      buckets.set(key, bucket);
    }
  }

  const out: EvidenceItem[] = [];
  for (const bucket of [...buckets.values()].slice(0, 6)) {
    const sourceIds = [...new Set(bucket.facts.flatMap((f) => f.sources))];
    const sample = bucket.facts
      .slice(0, 4)
      .map((f) => shorten(f.text, 180))
      .join(' | ');
    out.push({
      id: nextEvidenceId('S'),
      kind: 'search',
      title: bucket.title,
      summary: sample,
      ...(bucket.hypothesisIds.length > 0 ? { hypothesisIds: bucket.hypothesisIds } : {}),
      sourceIds,
      ...(modeLabel === 'falsify' ? { stance: 'counter' as const } : {}),
    });
  }
  return out;
}

async function runBroadSearch(toolCtx: ToolExecutionContext): Promise<ToolCallResult> {
  const { deps, spec, settings, budget, signal, state, nextEvidenceId, progress, log } = toolCtx;
  progress(
    12,
    spec.mode === 'investigation'
      ? 'Выдвигаю проверяемые версии и готовлю обезличенный поиск'
      : 'Разбиваю тему на мелкие нейтральные вопросы',
  );

  const enteredAt = budget.elapsed();
  const deadlineFor = (windowMs: number) =>
    Math.min(enteredAt + windowMs, budget.elapsed() + Math.max(0, budget.remaining() - SYNTH_RESERVE_MS));

  let builtPlan: ResearchPlan;
  try {
    builtPlan = await buildOrchestratedPlan({ llm: deps.llm, spec, settings, budget });
  } catch {
    const fallback = finalizePlan(null, settings, 'сбой при составлении плана');
    builtPlan = {
      ...fallback,
      assumptions: mergeAssumptions(fallback.assumptions, spec.assumptions),
      ...(spec.mode === 'investigation' ? { hypotheses: fallbackHypotheses(spec) } : {}),
    };
  }

  syncPlanIntoState(builtPlan, state);
  const startIdx = state.questions.length;
  state.questions.push(...builtPlan.questions);
  const roundIndexes = builtPlan.questions.map((_, i) => startIdx + i);

  log(`Планирование: ${formatDuration(budget.elapsed())}`);
  const hypInfo = state.hypotheses.length > 0 ? `, ${pluralWord(state.hypotheses.length, ['версия', 'версии', 'версий'])}` : '';
  log(`План: ${pluralWord(builtPlan.questions.length, ['вопрос', 'вопроса', 'вопросов'])}${hypInfo}, языки: ${state.languages.join(', ')}`);
  progress(
    16,
    `План готов: ${pluralWord(builtPlan.questions.length, ['вопрос', 'вопроса', 'вопросов'])}${hypInfo}, языки: ${state.languages.map(languageName).join(', ')}`,
  );

  const planView = viewStateAsPlan(state);
  const collector = createCollector({
    plan: planView,
    deps,
    signal,
    budget,
    pagesPerQuestion: PAGES_PER_QUESTION[settings.detail],
    progress,
    log,
    registry: state.registry,
  });

  await collector.round({ indexes: roundIndexes, stopAt: deadlineFor(ROUND1_STOP_MS), progress: [20, 58], signal });
  progress(60, 'Читаю найденные страницы и извлекаю факты');
  await collector.settle(deadlineFor(ROUND1_SETTLE_MS), signal);

  const followNotes: string[] = [];
  if (collector.canSearch() && !signal.aborted && budget.elapsed() < deadlineFor(FOLLOWUP_START_MS)) {
    progress(62, 'Ищу пробелы в собранном');
    const follow = await planFollowUp({ llm: deps.llm, settings, spec, plan: planView, facts: collector.facts(), budget });
    followNotes.push(...follow.notes);
    if (follow.questions.length > 0) {
      const followStart = state.questions.length;
      state.questions.push(...follow.questions);
      log(`Добор по пробелам: ${pluralWord(follow.questions.length, ['вопрос', 'вопроса', 'вопросов'])}`);
      await collector.round({
        indexes: follow.questions.map((_, i) => followStart + i),
        stopAt: deadlineFor(SEARCH_STOP_MS),
        progress: [64, 74],
        signal,
      });
    }
  }

  progress(76, 'Извлекаю факты из найденного');
  await collector.settle(deadlineFor(EXTRACT_DEADLINE_MS), signal);
  const outcome = collector.outcome();
  mergeOutcomeIntoState(outcome, state, followNotes);

  const evidence = buildSearchEvidence(outcome.facts, state, nextEvidenceId, 'broad');
  const sentCount = outcome.entries.filter((e) => e.status !== 'skipped').length;
  return {
    status: outcome.facts.length > 0 ? 'ok' : 'empty',
    summary: `Широкий поиск: отправлено запросов ${sentCount}, извлечено фактов ${outcome.facts.length}, прочитано страниц ${outcome.pagesRead}.`,
    evidence,
  };
}

async function runTargetedSearch(clean: CleanDeepSearchArgs, toolCtx: ToolExecutionContext): Promise<ToolCallResult> {
  const { deps, settings, budget, signal, state, nextEvidenceId, progress, log } = toolCtx;
  const falsify = clean.intent === 'falsify';
  const label = falsify ? 'Проверка на опровержение' : 'Прицельный поиск';
  const notes: string[] = [];
  if (clean.rejectedCount > 0) {
    notes.push(`Фильтр приватности прицельного поиска отклонил ненейтральных или повторяющихся запросов: ${clean.rejectedCount}.`);
  }
  if (clean.accepted.length === 0) {
    return {
      status: 'empty',
      summary:
        clean.rejectedCount > 0
          ? `Все прицельные запросы (${clean.rejectedCount}) отклонены фильтром приватности или повторяют уже заданные.`
          : 'Прицельные запросы не переданы.',
      evidence: [],
      notes,
    };
  }

  for (const q of clean.accepted) {
    if (!state.languages.includes(q.lang)) state.languages.push(q.lang);
  }
  const startIdx = state.questions.length;
  state.questions.push(...clean.accepted);
  const indexes = clean.accepted.map((_, i) => startIdx + i);

  log(`${label}: ${pluralWord(clean.accepted.length, ['вопрос', 'вопроса', 'вопросов'])}`);
  const planView = viewStateAsPlan(state);
  const collector = createCollector({
    plan: planView,
    deps,
    signal,
    budget,
    pagesPerQuestion: PAGES_PER_QUESTION[settings.detail],
    progress,
    log,
    registry: state.registry,
  });

  const enteredAt = budget.elapsed();
  const maxDeadline = () => budget.elapsed() + Math.max(0, budget.remaining() - SYNTH_RESERVE_MS);
  await collector.round({
    indexes,
    stopAt: Math.min(enteredAt + SEARCH_STOP_MS, maxDeadline()),
    progress: [65, 76],
    signal,
  });
  await collector.settle(Math.min(enteredAt + EXTRACT_DEADLINE_MS, maxDeadline()), signal);
  const outcome = collector.outcome();
  mergeOutcomeIntoState(outcome, state);

  const evidence = buildSearchEvidence(outcome.facts, state, nextEvidenceId, falsify ? 'falsify' : 'targeted');
  const sentCount = outcome.entries.filter((e) => e.status !== 'skipped').length;
  return {
    status: outcome.facts.length > 0 ? 'ok' : 'empty',
    summary: `${label}: отправлено ${sentCount} из ${clean.accepted.length}, новых фактов ${outcome.facts.length}, прочитано страниц ${outcome.pagesRead}.`,
    evidence,
    notes,
  };
}

export const deepSearchTool: ToolModule = {
  id: 'deep_search',
  title: 'Глубокий обезличенный поиск',
  defaultTimeoutMs: EXTRACT_DEADLINE_MS + TOOL_TIMEOUT_MARGIN_MS,
  promptCard: [
    '- `deep_search`: глубокий многоязычный обезличенный поиск в открытых источниках (наука, патенты, госзакупки, аналитические центры, реестры, новости, форумы, веб) с чтением полных страниц.',
    '  Режимы `args`:',
    '  1) `{"mode":"broad"}` — широкий первичный сбор по теме и версиям с автодобором по пробелам (вызывай один раз на старте, если нужен широкий охват);',
    '  2) `{"mode":"targeted","queries":[{"q":"короткий нейтральный запрос 3-9 слов","lang":"en","group":"patents","hypothesisId":"H1","recency":"year","exact":false}]}` — до 8 точечных обезличенных запросов для проверки конкретных марок, стандартов, закупок или противоречий между версиями;',
    '  3) тот же `targeted` с `"intent":"falsify"` — проверка версий «почему это неверно»: ищет критику, ограничения, контрпримеры и опровержения (улики помечаются как контрольные).',
  ].join('\n'),
  isAvailable(toolCtx) {
    return toolCtx.deps.providers.length > 0;
  },
  blindInput(rawArgs, spec, state) {
    const raw = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>;
    const hasQueries = Array.isArray(raw.queries);
    const mode: 'broad' | 'targeted' = raw.mode === 'targeted' || hasQueries ? 'targeted' : 'broad';
    if (mode === 'broad') {
      return { mode: 'broad', intent: 'verify', accepted: [], rejectedCount: 0 } satisfies CleanDeepSearchArgs;
    }
    const intent: SearchIntent = raw.intent === 'falsify' ? 'falsify' : 'verify';

    const candidates = parseQuestions(raw.queries).slice(0, MAX_TARGETED_QUERIES);
    const seenKeys = new Set(state.questions.map((q) => queryKey(q.text)));
    const fallbackLang = state.languages[0] ?? 'en';
    const accepted: PlanQuestion[] = [];
    let rejectedCount = 0;

    for (const candidate of candidates) {
      const lang = normalizeQueryLanguage(candidate, fallbackLang);
      const text = intent === 'falsify' ? toFalsifyQuery(candidate.text, lang) : candidate.text;
      const key = queryKey(text);
      const check = isNeutralEnough(text, spec.originalTopic, state.concepts);
      if (!key || seenKeys.has(key) || !check.ok) {
        rejectedCount += 1;
        continue;
      }
      seenKeys.add(key);
      accepted.push({
        ...candidate,
        text,
        lang,
        ...(intent === 'falsify' ? { intent: 'falsify' as const } : {}),
      });
    }

    return { mode: 'targeted', intent, accepted, rejectedCount } satisfies CleanDeepSearchArgs;
  },
  async run(cleanArgs, toolCtx) {
    const clean = cleanArgs as CleanDeepSearchArgs;
    if (clean.mode === 'targeted') {
      return runTargetedSearch(clean, toolCtx);
    }
    return runBroadSearch(toolCtx);
  },
};
