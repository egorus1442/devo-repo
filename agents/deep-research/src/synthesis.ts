import { setTimeout as delay } from 'node:timers/promises';
import type { AgentLlm } from '@office/agent-sdk';
import { buildMultimodalUserContent, formatAttachmentsForPrompt } from './attachments';
import { type Budget, SYNTH_MAX_MS, SYNTH_RESERVE_MS } from './budget';
import { spreadFacts } from './extract';
import { languageName, type RunSettings } from './input';
import { fallbackBody, hasSubstance, sanitizeReport } from './report/compose';
import type { EvidenceItem } from './tools/types';
import type { Fact, ResearchPlan, Source, TaskSpec } from './types';

/** Текст отчёта до сборки: заголовок, тело в Markdown и на чём оно основано. */
export interface WrittenReport {
  title: string;
  body: string;
  /** Нормализованные URL источников, на которые есть ссылки в тексте. */
  linked: string[];
  /** id источников, чьи факты легли в основу текста. */
  basis: number[];
  /** Текст собран кодом без модели. */
  simplified: boolean;
}

const MAX_FACTS_IN_PROMPT = 170;
const MAX_FACT_CHARS = 320;
/** Повтор: минимальный запас времени и размер входа. */
const RETRY_MIN_MS = 30_000;
const RETRY_MAX_FACTS = 80;

const LENGTH: Record<RunSettings['detail'], string> = {
  brief: 'Объём: коротко — примерно 300–600 слов, 2–4 раздела.',
  standard: 'Объём: примерно 800–1500 слов, 3–6 разделов.',
  max: 'Объём: подробно — примерно 1500–2500 слов, но без воды и повторов.',
};

const CHART_EXAMPLE =
  '```chart\n{"type":"bar","title":"…","unit":"%","labels":["A","B","C"],"series":[{"name":"2025","values":[12,30,7]}]}\n```';
const FLOW_EXAMPLE =
  '```flow\n{"title":"…","direction":"TB","nodes":[{"id":"in","label":"Приём задачи"},{"id":"orc","label":"Оркестратор"}],"edges":[{"from":"in","to":"orc","label":"ТЗ"}]}\n```';

export function getNonSearchEvidence(evidence?: EvidenceItem[]): EvidenceItem[] {
  return (evidence ?? []).filter(
    (e) => (e.kind !== 'search' || /^[CE]\d+/i.test(e.id)) && (Boolean(e.summary.trim()) || Boolean(e.data)),
  );
}

export function buildPrompt(args: {
  settings: RunSettings;
  plan: ResearchPlan;
  sources: Source[];
  facts: Fact[];
  evidence?: EvidenceItem[];
  spec?: TaskSpec;
  maxFacts?: number;
}): { system: string; user: string; basis: number[] } {
  const { settings, plan, sources, facts, evidence, spec, maxFacts = MAX_FACTS_IN_PROMPT } = args;
  const hypotheses = plan.hypotheses ?? [];

  const system = [
    'Ты — аналитик и редактор. По найденным фактам напиши отчёт для руководителя на русском языке в формате Markdown.',
    '',
    'Главное — подача. Отчёт должен читаться легко, как хорошая аналитическая записка, а не как выгрузка из базы.',
    '',
    'Форма зависит от запроса — сначала пойми, что человек на самом деле просит:',
    '- вопрос или «изучи тему» — сразу ответ, затем разбор по смысловым разделам;',
    '- «нарисуй схему», «предложи архитектуру/варианты» — сначала схема или варианты, затем сравнение и рекомендация;',
    '- расследование с версиями — сначала вывод и самая вероятная версия, затем короткая таблица версий (версия, вероятность, почему) и разбор каждой: что за, что против;',
    '- сравнение — таблица сравнения и вывод, какой вариант когда выбирать.',
    'Никакого фиксированного шаблона. Не используй заголовки «Краткая сводка», «Главные выводы», «Что нашлось», «Разделы отчёта», «Допущения», «Методика», «Где искали», «Источники» — список источников добавит система.',
    '',
    'Структура:',
    '1. Первая строка — `# Заголовок`: краткий и законченный по смыслу, о сути, без слов «Исследование:» и без пересказа запроса целиком.',
    '2. Сразу после него — выделенный блок `> ` из 2–4 предложений: прямой ответ на запрос или главный вывод. Конкретно, без вступлений.',
    '3. Дальше — разделы `##` (и при необходимости `###`) с понятными заголовками по смыслу.',
    '',
    'Стиль:',
    '- Абзацы по 2–4 предложения, живой деловой язык. Перечисления — списком. **Жирным** — только ключевые термины и цифры, редко.',
    '- Таблицы — там, где действительно есть сравнение (2–5 колонок, короткие ячейки).',
    '- Не пиши про процесс поиска, количество источников, языки, сервисы. Не повторяй одно и то же в разных разделах.',
    '- Используй только факты из входа. Если данных по какому-то аспекту нет — скажи одной фразой и не додумывай.',
    '- Отделяй подтверждённое от заявленного: обещания компаний, прогнозы и оценки СМИ так и называй. Где источники расходятся в цифрах или сроках — покажи расхождение.',
    '- Если допущение существенно влияет на ответ — упомяни его одной фразой там, где это важно.',
    '',
    'Ссылки:',
    '- Никаких сносок и номеров: нельзя писать [1], [2, 3], [S5], [C1], [E1], ^1.',
    '- Ссылку ставь только там, где читателю реально стоит проверить: конкретная цифра, цитата, официальный документ, спорное утверждение. Формат: `[понятное название](url)` — url строго из списка источников, без изменений.',
    '- Не больше одной ссылки на абзац и примерно 4–12 ссылок на весь отчёт. Большинство абзацев — без ссылок.',
    '',
    'Диаграммы (1–3 на отчёт, только если они помогают понять: схема, процесс, архитектура, сравнение чисел, хронология). Вставляй блоком кода с JSON:',
    `- схема из блоков со стрелками (до 14 блоков, подписи короткие):\n${FLOW_EXAMPLE}`,
    `- график: type = bar | line | pie (для pie — "labels" и "values"), числа только из фактов:\n${CHART_EXAMPLE}`,
    '- хронология: ```chart\n{"type":"timeline","title":"…","items":[{"date":"2024","text":"…"}]}\n```',
    'Если запрос просит схему или архитектуру — схема обязательна.',
    '',
    LENGTH[settings.detail],
    'Ответ — только Markdown отчёта, без пояснений до или после.',
  ].join('\n');

  const usedFacts = spreadFacts(facts, maxFacts);
  const nonSearchEvidence = getNonSearchEvidence(evidence);
  const basis = [...new Set([...usedFacts.flatMap((f) => f.sources), ...nonSearchEvidence.flatMap((e) => e.sourceIds ?? [])])];
  const usedIds = new Set(basis);
  const sourceLines = sources
    .filter((s) => usedIds.has(s.id))
    .map((s) => `[S${s.id}] ${s.title.replace(/\s+/g, ' ').slice(0, 110)} — ${s.url}`);
  const factLines = usedFacts.map((f) => {
    const tag = plan.questions[f.question]?.hypothesisId;
    return `- (${f.sources.map((id) => `S${id}`).join(', ')})${tag ? ` [${tag}]` : ''} ${f.text.slice(0, MAX_FACT_CHARS)}`;
  });
  const evidenceLines = nonSearchEvidence.map((e) => {
    const dataPart = e.data && Object.keys(e.data).length > 0 ? ` · данные: ${JSON.stringify(e.data).slice(0, 1200)}` : '';
    return `- [${e.id}] ${e.title}: ${e.summary}${dataPart}`;
  });

  const attachmentsBlock =
    spec && spec.attachments.length > 0
      ? formatAttachmentsForPrompt(
          spec.attachments,
          maxFacts < MAX_FACTS_IN_PROMPT ? { maxDocCharsPerFile: 8_000 } : undefined,
        )
      : '';

  const user = [
    `Запрос человека: ${spec?.originalTopic || settings.topic}`,
    spec && spec.objective && spec.objective !== spec.originalTopic ? `Уточнённая цель: ${spec.objective}` : '',
    spec?.mode === 'investigation' ? 'Режим: расследование с версиями.' : '',
    ...(spec && spec.knownFacts.length > 0 ? ['Известно со слов человека и из вложений:', ...spec.knownFacts.slice(0, 12).map((f) => `- ${f}`)] : []),
    ...(attachmentsBlock ? ['Материалы вложений пользователя:', attachmentsBlock] : []),
    plan.assumptions.length > 0 ? `Допущения: ${plan.assumptions.join(' ')}` : '',
    ...(hypotheses.length > 0
      ? [
          'Версии, которые нужно разобрать (все):',
          ...hypotheses.map((h) => {
            const st = h.status ? ` (статус: ${h.status})` : '';
            const vd = h.verdictNote ? ` — вывод проверки: ${h.verdictNote}` : '';
            return `- [${h.id}]${st} ${h.title}: ${h.thesis}${vd}`;
          }),
        ]
      : []),
    plan.sections.length > 0 ? `Возможные темы разделов (можно менять): ${plan.sections.join('; ')}` : '',
    `Языки найденных материалов: ${plan.languages.map(languageName).join(', ')}`,
    ...(evidenceLines.length > 0 ? ['', 'Улики расчётов и среды:', ...evidenceLines] : []),
    '',
    'Источники (номер — название — url):',
    ...sourceLines,
    '',
    'Факты (в скобках — номера источников):',
    ...factLines,
  ]
    .filter((line, i, arr) => line !== '' || arr[i - 1] !== '')
    .join('\n');
  return { system, user, basis };
}

function fallbackTitle(settings: RunSettings, spec?: TaskSpec): string {
  return (spec?.objective || settings.topic).replace(/\s+/g, ' ').trim();
}

/** Отчёт без модели (или когда фактов нет вовсе). */
export function fallbackReport(args: {
  settings: RunSettings;
  plan: ResearchPlan;
  sources: Source[];
  facts: Fact[];
  evidence?: EvidenceItem[];
  spec?: TaskSpec;
  searchRan: boolean;
  searchConnected?: boolean;
}): WrittenReport {
  const nonSearch = getNonSearchEvidence(args.evidence);
  const hasData = args.facts.length > 0 || nonSearch.length > 0;
  const reason = !args.searchRan && !hasData ? 'no-search' : !hasData ? 'no-results' : 'no-model';
  const { body, basis } = fallbackBody({
    sources: args.sources,
    facts: args.facts,
    hypotheses: args.plan.hypotheses ?? [],
    assumptions: args.plan.assumptions,
    evidence: args.evidence,
    reason,
    searchConnected: args.searchConnected,
  });
  const clean = sanitizeReport(`# ${fallbackTitle(args.settings, args.spec)}\n\n${body}`, args.sources, fallbackTitle(args.settings, args.spec));
  return { title: clean.title, body: clean.body, linked: clean.linked, basis, simplified: true };
}

async function attempt(
  args: {
    llm: AgentLlm;
    settings: RunSettings;
    plan: ResearchPlan;
    sources: Source[];
    facts: Fact[];
    evidence?: EvidenceItem[];
    spec?: TaskSpec;
    budget: Budget;
  },
  opts: { maxFacts: number; limit: number },
): Promise<{ report?: WrittenReport; failure?: string }> {
  const { system, user, basis } = buildPrompt({ ...args, maxFacts: opts.maxFacts });
  const userContent = buildMultimodalUserContent(user, args.spec?.attachments);
  let text: string;
  try {
    text = await args.llm.chat(
      [
        { role: 'system', content: system },
        { role: 'user', content: userContent },
      ],
      { model: 'smart', temperature: 0.3, requireComplete: true, signal: args.budget.signalFor(opts.limit) },
    );
  } catch (err) {
    const name = (err as { name?: string } | null)?.name;
    return { failure: name === 'TimeoutError' || name === 'AbortError' ? 'модель не успела ответить' : 'ошибка обращения к модели' };
  }
  const clean = sanitizeReport(text, args.sources, fallbackTitle(args.settings, args.spec));
  if (!hasSubstance(clean.body)) return { failure: 'модель вернула пустой отчёт' };
  return { report: { title: clean.title, body: clean.body, linked: clean.linked, basis, simplified: false } };
}

/**
 * Текст отчёта: модель (smart) в пределах бюджета времени, иначе — запасной вариант.
 * При сбое — один повтор с урезанным входом, если осталось не меньше 30 с запаса.
 */
export async function writeReport(args: {
  llm: AgentLlm;
  settings: RunSettings;
  plan: ResearchPlan;
  sources: Source[];
  facts: Fact[];
  evidence?: EvidenceItem[];
  spec?: TaskSpec;
  budget: Budget;
  searchRan: boolean;
  searchConnected?: boolean;
}): Promise<{ report: WrittenReport; failure?: string }> {
  const { llm, facts, evidence, budget } = args;
  const nonSearchEvidence = getNonSearchEvidence(evidence);
  const fallback = () => fallbackReport(args);
  if (facts.length === 0 && nonSearchEvidence.length === 0) return { report: fallback() };
  if (!llm.available) return { report: fallback(), failure: 'языковая модель недоступна' };

  const limit = Math.min(SYNTH_MAX_MS, budget.remaining() - SYNTH_RESERVE_MS);
  if (limit < 8_000) return { report: fallback(), failure: 'не хватило времени на сведение моделью' };

  const first = await attempt(args, { maxFacts: MAX_FACTS_IN_PROMPT, limit });
  if (first.report) return { report: first.report };

  if (budget.remaining() >= SYNTH_RESERVE_MS + RETRY_MIN_MS + 600) {
    const signal = budget.signalFor(1_500);
    await delay(600, undefined, { signal }).catch(() => undefined);
    if (signal.aborted) return { report: fallback(), failure: first.failure };
  }
  const retryLimit = Math.min(SYNTH_MAX_MS, budget.remaining() - SYNTH_RESERVE_MS);
  if (retryLimit >= RETRY_MIN_MS) {
    const second = await attempt(args, { maxFacts: RETRY_MAX_FACTS, limit: retryLimit });
    if (second.report) return { report: second.report };
    return { report: fallback(), failure: second.failure };
  }
  return { report: fallback(), failure: first.failure };
}
