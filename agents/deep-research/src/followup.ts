import type { AgentLlm } from '@office/agent-sdk';
import { FOLLOWUP_LIMIT_MS, type Budget } from './budget';
import { spreadFacts } from './extract';
import { languageName, type Detail, type RunSettings } from './input';
import { asStringArray, chatJson } from './llmJson';
import { FILTERS_HELP, parseQuestions, screenQuestions } from './plan';
import { GROUP_ORDER, SOURCE_GROUPS } from './sources';
import type { Fact, PlanQuestion, ResearchPlan, TaskSpec } from './types';

/** Сколько вопросов добора по пробелам отправлять при разной глубине отчёта. */
export const FOLLOWUP_QUESTIONS: Record<Detail, number> = { brief: 4, standard: 6, max: 10 };
const FACTS_IN_PROMPT = 90;
const FACT_CHARS = 220;

export interface FollowUp {
  questions: PlanQuestion[];
  gaps: string[];
  /** Пометки для лога (без текстов вопросов). */
  notes: string[];
}

function buildPrompt(args: {
  settings: RunSettings;
  spec: TaskSpec | null;
  plan: ResearchPlan;
  facts: readonly Fact[];
  count: number;
}): { system: string; user: string } {
  const { settings, spec, plan, facts, count } = args;
  const hypotheses = plan.hypotheses ?? [];
  const system = [
    'Ты — ведущий аналитик. Первый раунд поиска завершён; ты находишь пробелы в собранном и составляешь добор поиска.',
    'Правила:',
    '1. gaps: 2–5 самых важных пробелов по-русски, по одной фразе: что из цели исследования не подтверждено фактами, где факты противоречат друг другу, каких цифр, дат, сроков или первоисточников не хватает, какую версию нечем проверить.',
    `2. questions: ровно ${count} новых МЕЛКИХ ОБЕЗЛИЧЕННЫХ поисковых запросов (3–9 слов), которые закроют эти пробелы. Не повторяй уже заданные вопросы. Ищи первоисточники: отчёты и пресс-релизы компаний, документы регуляторов, научные статьи, официальную статистику, независимые испытания.`,
    '3. Приватность: каждый запрос уходит во внешний поисковик отдельно. Запрос не должен содержать задачу целиком и не должен сочетать больше половины ключевых концептов задачи. Пиши нейтральные справочные, инженерные, тендерные или патентные запросы на языке поиска.',
    `4. lang — один из языков поиска: ${plan.languages.map((c) => `${c} (${languageName(c)})`).join(', ')}. group — из списка: ${GROUP_ORDER.map((g) => `${g} — ${SOURCE_GROUPS[g].title}`).join('; ')}.`,
    `5. ${FILTERS_HELP}`,
    hypotheses.length > 0 ? '6. hypothesisId — к какой версии относится запрос (в первую очередь закрывай версии, по которым мало фактов).' : '',
    'Ответ — только JSON без пояснений:',
    '{"gaps":["…"],"questions":[{"q":"…","lang":"en","group":"thinktank"},{"q":"…","lang":"en","group":"news","recency":"year"}]}',
  ]
    .filter(Boolean)
    .join('\n');

  const used = spreadFacts(facts, FACTS_IN_PROMPT);
  const user = [
    `Цель исследования: ${spec?.objective || settings.topic}`,
    hypotheses.length > 0 ? `Версии:\n${hypotheses.map((h) => `[${h.id}] ${h.title}: ${h.thesis}`).join('\n')}` : '',
    plan.sections.length > 0 ? `Разделы, которые должен раскрыть отчёт: ${plan.sections.join('; ')}` : '',
    `Уже заданные поисковые вопросы:\n${plan.questions.map((q) => `- ${q.text}`).join('\n')}`,
    used.length > 0
      ? `Собранные факты (${used.length} из ${facts.length}):\n${used.map((f) => `- ${tagOf(plan, f)}${f.text.slice(0, FACT_CHARS)}`).join('\n')}`
      : 'Фактов пока не найдено.',
  ]
    .filter(Boolean)
    .join('\n\n');
  return { system, user };
}

function tagOf(plan: ResearchPlan, fact: Fact): string {
  const id = plan.questions[fact.question]?.hypothesisId;
  return id ? `[${id}] ` : '';
}

/**
 * Добор по пробелам (второй раунд поиска): модель сопоставляет собранные факты с целью и версиями
 * и предлагает новые запросы; код пропускает их через те же проверки приватности и повторов, что и план.
 */
export async function planFollowUp(args: {
  llm: AgentLlm;
  settings: RunSettings;
  spec: TaskSpec | null;
  plan: ResearchPlan;
  facts: readonly Fact[];
  budget: Budget;
}): Promise<FollowUp> {
  const { llm, settings, plan, budget } = args;
  const count = FOLLOWUP_QUESTIONS[settings.detail];
  if (!llm.available) return { questions: [], gaps: [], notes: ['Добор по пробелам пропущен: модель недоступна.'] };

  const { system, user } = buildPrompt({ ...args, count });
  const result = await chatJson(
    llm,
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { model: 'smart', temperature: 0.3, maxTokens: 2500, signal: budget.signalFor(FOLLOWUP_LIMIT_MS) },
  );
  if (!result.ok) return { questions: [], gaps: [], notes: [`Добор по пробелам пропущен: ${result.reason}.`] };

  const gaps = asStringArray(result.value.gaps, 6, 240);
  const { accepted, rejected } = screenQuestions(parseQuestions(result.value.questions), settings, plan, count);
  const valid = new Set((plan.hypotheses ?? []).map((h) => h.id));
  const questions = accepted.map((q): PlanQuestion => {
    const { hypothesisId, ...rest } = q;
    return { ...rest, ...(hypothesisId && valid.has(hypothesisId) ? { hypothesisId } : {}), round: 2 };
  });
  const notes = [
    `Добор по пробелам: ${questions.length} вопросов${gaps.length > 0 ? `, пробелов найдено: ${gaps.length}` : ''}.`,
    ...(rejected > 0 ? [`Отклонено вопросов добора, раскрывающих тему или повторяющих план: ${rejected}.`] : []),
  ];
  return { questions, gaps, notes };
}
