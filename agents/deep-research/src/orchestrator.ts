import type { AgentLlm } from '@office/agent-sdk';
import { buildMultimodalUserContent, formatAttachmentsForPrompt } from './attachments';
import { PLAN_LIMIT_MS, type Budget } from './budget';
import { languageName, type RunSettings } from './input';
import { asString, asStringArray, chatJson } from './llmJson';
import { buildPlan, FILTERS_HELP, finalizePlan, parseRawPlan, type RawPlan } from './plan';
import { GROUP_ORDER, SOURCE_GROUPS } from './sources';
import type { Hypothesis, HypothesisStatus, ResearchPlan, TaskSpec } from './types';

export const MIN_HYPOTHESES = 3;
export const MAX_HYPOTHESES = 5;

const HYPOTHESIS_STATUSES: readonly HypothesisStatus[] = ['testing', 'supported', 'plausible', 'refuted'];

function isHypothesisStatus(value: unknown): value is HypothesisStatus {
  return typeof value === 'string' && (HYPOTHESIS_STATUSES as readonly string[]).includes(value);
}

function groupsHelp(): string {
  return GROUP_ORDER.map((g) => `${g} — ${SOURCE_GROUPS[g].title}`).join('; ');
}

/** Запасной набор из 3 универсальных аналитических версий, если модель недоступна или вернула меньше 3 гипотез. */
export function fallbackHypotheses(spec: TaskSpec): Hypothesis[] {
  const subject = spec.objective.slice(0, 140);
  return [
    {
      id: 'H1',
      title: 'Штатное серийное решение или типовой объект',
      thesis: `Наблюдаемые признаки по задаче «${subject}» объясняются применением известного серийного образца, узла или типовой схемы без нестандартных переделок.`,
      verifyWhat: ['каталожные характеристики', 'госзакупки и контракты', 'официальные отчёты и реестры'],
    },
    {
      id: 'H2',
      title: 'Модернизированная или полевая доработка под спецусловия',
      thesis: 'Речь идёт об адаптированном варианте или доработке базового решения под конкретные условия эксплуатации, связи или снабжения.',
      verifyWhat: ['патенты и научные публикации по доработкам', 'профильные форумы и разборы образцов', 'нестандартные комплектующие'],
    },
    {
      id: 'H3',
      title: 'Альтернативное происхождение или смежное назначение',
      thesis: 'Признаки относятся к смежному классу систем, импортному компоненту двойного назначения либо иному сценарию применения.',
      verifyWhat: ['международные реестры и экспортный контроль', 'коммерческие аналоги и документация производителей', 'сообщения аналитических центров'],
    },
  ];
}

export function parseHypotheses(value: unknown, spec: TaskSpec, opts?: { padToMin?: boolean }): Hypothesis[] {
  const padToMin = opts?.padToMin ?? true;
  const out: Hypothesis[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      const obj = item as Record<string, unknown> | null;
      const title = asString(obj?.title ?? obj?.name, 140);
      const thesis = asString(obj?.thesis ?? obj?.description ?? obj?.summary, 320);
      if (!title && !thesis) continue;
      const rawId = asString(obj?.id, 12).toUpperCase();
      const id = /^H\d+$/.test(rawId) && !out.some((h) => h.id === rawId) ? rawId : `H${out.length + 1}`;
      const status = isHypothesisStatus(obj?.status) ? obj.status : undefined;
      const verdictNote = asString(obj?.verdictNote ?? obj?.verdict, 260);
      out.push({
        id,
        title: title || `Версия ${out.length + 1}`,
        thesis: thesis || title,
        verifyWhat: asStringArray(obj?.verifyWhat ?? obj?.checks ?? obj?.evidence, 5, 160),
        ...(status ? { status } : {}),
        ...(verdictNote ? { verdictNote } : {}),
      });
      if (out.length >= MAX_HYPOTHESES) break;
    }
  }

  if (padToMin && out.length < MIN_HYPOTHESES) {
    const fallbacks = fallbackHypotheses(spec);
    for (const fb of fallbacks) {
      if (out.length >= MIN_HYPOTHESES) break;
      const nextId = `H${out.length + 1}`;
      out.push({ ...fb, id: nextId });
    }
  }

  return out.slice(0, MAX_HYPOTHESES);
}

function buildInvestigationPrompt(spec: TaskSpec, settings: RunSettings): { system: string; user: string } {
  const languages =
    settings.explicitLanguages.length > 0
      ? `Языки поиска заданы сотрудником: ${settings.explicitLanguages.map((c) => `${c} (${languageName(c)})`).join(', ')}. Используй только их.`
      : 'Языки поиска выбери сам по задаче (2–4 кода: uk, en, ru, pl, de, zh…). Для задач по Восточной Европе обязательно включи en и uk/ru.';

  const system = [
    'Ты — Главный исследователь аналитического агента. Тебе передано структурированное ТЗ от Секретаря.',
    'Твоя задача: выдвинуть от 3 до 5 проверяемых версий (гипотез) и составить обезличенный план глубокого поиска для их проверки.',
    'Правила:',
    '1. hypotheses: сформулируй 3–5 различных по сути, проверяемых версий (id: "H1"…"H5", title, thesis, verifyWhat — какие конкретные данные, маркировки, закупки, патенты или отчёты подтвердят или опровергнут версию). Не используй шаблоны под одну тему — отталкивайся от вводных ТЗ.',
    `2. questions: составь ровно ${settings.questionCount} МЕЛКИХ ОБЕЗЛИЧЕННЫХ поисковых подзадач (3–9 слов каждая), распределённых по версиям (поле hypothesisId: "H1"…"H5").`,
    '3. Приватность: каждый запрос уходит во внешний поисковик отдельно. Ни один запрос НЕ должен содержать исходную задачу целиком и не должен сочетать больше половины ключевых концептов задачи (при 1–2 концептах — не больше одного). Пиши нейтральные инженерные, справочные, тендерные или патентные запросы на языке поиска.',
    `4. Поле group у каждого вопроса — из списка: ${groupsHelp()}. Покрой science, patents, procurement, thinktank, news (при 18+ вопросах также registries и telegram/forums; не менее четверти — web) и минимум по 2 запроса на каждый выбранный язык.`,
    '5. concepts: 3–6 ключевых концептов исходной темы с вариантами написания и синонимами на всех языках поиска (для автоматического фильтра приватности).',
    '6. sections: 4–8 тематических разделов будущего отчёта на русском языке.',
    '7. extraSources: 3–6 специализированных открытых баз или центров для ручной допроверки (name, domain, group, why).',
    '8. reserve: ещё 6 запасных нейтральных вопросов по тем же правилам.',
    `9. ${FILTERS_HELP}`,
    languages,
    'Ответ — строго JSON без пояснений:',
    '{"hypotheses":[{"id":"H1","title":"…","thesis":"…","verifyWhat":["…"]}],"languages":["en","ru"],"assumptions":[],"concepts":[{"name":"…","variants":["…"]}],"sections":["…"],"questions":[{"q":"…","lang":"en","group":"patents","hypothesisId":"H1"},{"q":"\\"…\\" datasheet","lang":"en","group":"web","hypothesisId":"H2","exact":true}],"reserve":[{"q":"…","lang":"ru","group":"science","hypothesisId":"H2"}],"extraSources":[{"name":"…","domain":"…","group":"registries","why":"…"}]}',
  ].join('\n');

  const attachmentsBlock = formatAttachmentsForPrompt(spec.attachments);
  const userLines = [
    `Исходный запрос: ${spec.originalTopic}`,
    spec.objective !== spec.originalTopic ? `Уточнённая цель: ${spec.objective}` : '',
    spec.knownFacts.length > 0 ? `Известные вводные и данные из вложений:\n${spec.knownFacts.map((f) => `- ${f}`).join('\n')}` : '',
    attachmentsBlock ? `Полные материалы вложений:\n${attachmentsBlock}` : '',
    spec.clarifications.length > 0
      ? `Ответы пользователя на уточнения:\n${spec.clarifications.map((c) => `- ${c.question}: ${c.answer}`).join('\n')}`
      : '',
    spec.assumptions.length > 0 ? `Принятые допущения:\n${spec.assumptions.map((a) => `- ${a}`).join('\n')}` : '',
  ].filter(Boolean);

  return { system, user: userLines.join('\n\n') };
}

export async function requestInvestigationPlan(
  llm: AgentLlm,
  spec: TaskSpec,
  settings: RunSettings,
  budget: Budget,
): Promise<{ raw: RawPlan | null; hypotheses: Hypothesis[]; failure?: string }> {
  const { system, user } = buildInvestigationPrompt(spec, settings);
  const userContent = buildMultimodalUserContent(user, spec.attachments);
  const result = await chatJson(
    llm,
    [
      { role: 'system', content: system },
      { role: 'user', content: userContent },
    ],
    { model: 'smart', temperature: 0.35, maxTokens: 4500, signal: budget.signalFor(PLAN_LIMIT_MS) },
  );
  if (!result.ok) {
    return { raw: null, hypotheses: fallbackHypotheses(spec), failure: result.reason };
  }
  const hypotheses = parseHypotheses(result.value.hypotheses, spec);
  const raw = parseRawPlan(result.value);
  if (raw.questions.length === 0) {
    return { raw: null, hypotheses, failure: 'модель не вернула поисковых подзадач' };
  }
  return { raw, hypotheses };
}

function assumptionTokens(text: string): Set<string> {
  const words = text.toLowerCase().replace(/ё/g, 'е').match(/[\p{L}\p{N}]{4,}/gu) ?? [];
  return new Set(words.map((w) => w.slice(0, 6)));
}

function isSimilarAssumption(a: string, b: string): boolean {
  const setA = assumptionTokens(a);
  const setB = assumptionTokens(b);
  if (setA.size === 0 || setB.size === 0) return a.toLowerCase() === b.toLowerCase();
  let overlap = 0;
  for (const token of setA) if (setB.has(token)) overlap += 1;
  return overlap / Math.min(setA.size, setB.size) >= 0.6;
}

export function mergeAssumptions(planAssumptions: string[], specAssumptions: string[]): string[] {
  const out: string[] = [];
  for (const item of [...specAssumptions, ...planAssumptions]) {
    const clean = item.trim().replace(/\.+$/, '') + '.';
    if (clean === '.' || out.some((existing) => isSimilarAssumption(existing, clean))) continue;
    out.push(clean);
  }
  return out.slice(0, 4);
}

/**
 * Главный агент (Шаг 3 схемы):
 * - для `overview` строит классический обезличенный план через `buildPlan`;
 * - для `investigation` выдвигает 3–5 проверяемых версий и формирует под них
 *   узкие обезличенные поисковые подзадачи, пропуская их через фильтр приватности Модуля №1.
 */
export async function buildOrchestratedPlan(args: {
  llm: AgentLlm;
  spec: TaskSpec;
  settings: RunSettings;
  budget: Budget;
}): Promise<ResearchPlan> {
  const { llm, spec, settings, budget } = args;

  if (spec.mode === 'overview') {
    const plan = await buildPlan(llm, settings, budget, spec.knownFacts, spec.attachments);
    return {
      ...plan,
      assumptions: mergeAssumptions(plan.assumptions, spec.assumptions),
    };
  }

  const { raw, hypotheses, failure } = await requestInvestigationPlan(llm, spec, settings, budget);
  const finalized = finalizePlan(raw, settings, failure);

  // Распределяем шаблонно добранные вопросы по версиям равномерно, чтобы ни одна версия не осталась без поиска.
  const questions = finalized.questions.map((q, idx) =>
    q.hypothesisId ? q : { ...q, hypothesisId: hypotheses[idx % hypotheses.length]!.id },
  );

  return {
    ...finalized,
    questions,
    assumptions: mergeAssumptions(finalized.assumptions, spec.assumptions),
    hypotheses,
  };
}
