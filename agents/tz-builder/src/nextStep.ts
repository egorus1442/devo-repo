import { checklistItem } from './knowledge/index.js';
import { followupProgress, isItemClosed, openItems } from './state.js';
import { SECTION_ORDER, type ChecklistItem, type Contradiction, type InterviewState, type OpenQuestion, type SectionId } from './types.js';

/** Мягкий потолок вопросов (ТЗ 4.5): после него в вариантах появляется «Собрать черновик». */
export const SOFT_QUESTION_LIMIT = 40;
/** Жёсткий потолок: дальше черновик собирается без вопроса. */
export const HARD_QUESTION_LIMIT = 60;
export const MAX_CLARIFY = 2;
/** Причина открытого вопроса о сроках, цене и технологиях: на него отвечает разработчик, не заказчик. */
export const DEVELOPER_REASON = 'Оценивает разработчик по готовому ТЗ';

export type Step =
  | { kind: 'contradiction'; contradiction: Contradiction }
  | { kind: 'clarify'; section: SectionId; item?: ChecklistItem; reason: 'vague' | 'term'; term?: string }
  | { kind: 'queued'; section: SectionId; itemKey?: string; question: string; options: string[] }
  | { kind: 'item'; item: ChecklistItem }
  | { kind: 'open_question'; question: OpenQuestion; index: number; total: number }
  | { kind: 'draft'; reason: 'complete' | 'requested' | 'skipped' | 'limit' };

export const contradictionKey = (id: string) => `contradiction:${id}`;

export function interviewQuestionCount(state: InterviewState): number {
  return state.turns.filter((t) => t.kind === 'item' || t.kind === 'clarify' || t.kind === 'contradiction' || t.kind === 'followup').length;
}

/** Пул этапа открытых вопросов: всё, на что может ответить заказчик; сначала блокеры, дальше по порядку разделов. */
export function followupPool(state: InterviewState): string[] {
  const rank = (q: OpenQuestion) => (q.blocker ? 0 : 1) * 100 + SECTION_ORDER.indexOf(q.section);
  return state.openQuestions
    .filter((q) => q.reason !== DEVELOPER_REASON)
    .sort((a, b) => rank(a) - rank(b))
    .map((q) => q.id);
}

/**
 * Следующий шаг интервью — детерминированно по состоянию (ТЗ 4.3, п. 2):
 * противоречие → уточнение расплывчатого ответа (не больше 2 подряд) → бизнес-смысл термина →
 * очередь лишних вопросов модели → следующий незакрытый пункт чек-листа → открытые вопросы → черновик.
 */
export function nextStep(state: InterviewState): Step {
  if (state.draftRequested) return { kind: 'draft', reason: 'requested' };
  if (state.skipStreak >= 2 && !state.followup) return { kind: 'draft', reason: 'skipped' };
  if (interviewQuestionCount(state) >= HARD_QUESTION_LIMIT) return { kind: 'draft', reason: 'limit' };

  const askedKeys = new Set(state.turns.map((t) => t.itemKey).filter(Boolean));
  const contradiction = state.contradictions.find((c) => c.status === 'open' && !askedKeys.has(contradictionKey(c.id)));
  if (contradiction) return { kind: 'contradiction', contradiction };

  const last = [...state.turns].reverse().find((t) => t.processed);
  if (state.lastVague && last && (last.kind === 'item' || last.kind === 'clarify') && last.section && last.itemKey) {
    const section = state.sections[last.section];
    if (section.clarifyStreak < MAX_CLARIFY && !isItemClosed(state, last.itemKey)) {
      return { kind: 'clarify', section: last.section, item: checklistItem(last.itemKey), reason: 'vague' };
    }
  }

  if (state.pendingTerm && !state.askedTerms.includes(state.pendingTerm) && last?.section) {
    return { kind: 'clarify', section: last.section, reason: 'term', term: state.pendingTerm };
  }

  while (state.queue.length > 0) {
    const queued = state.queue[0]!;
    if (queued.itemKey && isItemClosed(state, queued.itemKey)) {
      state.queue.shift();
      continue;
    }
    return { kind: 'queued', ...queued };
  }

  for (const section of SECTION_ORDER) {
    const item = openItems(state, section).find((i) => !state.sections[section].askedKeys.includes(i.key));
    if (item) return { kind: 'item', item };
  }

  const followup = state.followup;
  if (followup) {
    const question = followup.pool
      .filter((id) => !followup.asked.includes(id))
      .map((id) => state.openQuestions.find((q) => q.id === id))
      .find((q): q is OpenQuestion => q !== undefined);
    if (question) {
      const progress = followupProgress(state)!;
      return { kind: 'open_question', question, index: progress.done + 1, total: progress.total };
    }
  }
  return { kind: 'draft', reason: 'complete' };
}
