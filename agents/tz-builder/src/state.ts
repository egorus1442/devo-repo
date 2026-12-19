import type { AgentContext } from '@office/agent-sdk';
import { CHECKLIST, checklistFor } from './knowledge/index.js';
import {
  SECTION_ORDER,
  SECTION_TITLES,
  type ChatFeed,
  type ChecklistItem,
  type FeedStage,
  type InterviewState,
  type SectionId,
  type SectionState,
} from './types.js';

export const STATE_FILE = 'interview.json';
export const CHAT_FILE = 'chat.json';

export function initState(task: string): InterviewState {
  const sections = Object.fromEntries(
    SECTION_ORDER.map((id): [SectionId, SectionState] => [id, { status: 'todo', clarifyStreak: 0, askedKeys: [] }]),
  ) as Record<SectionId, SectionState>;
  return {
    version: 0,
    status: 'interview',
    round: 0,
    turns: [],
    sections,
    openQuestions: [],
    contradictions: [],
    facts: [],
    history: [],
    task,
    ingested: [],
    queue: [],
    draftRequested: false,
    askedTerms: [],
    chat: [],
    skipStreak: 0,
  };
}

export async function loadState(ctx: AgentContext): Promise<InterviewState | null> {
  const raw = await ctx.state.read(STATE_FILE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as InterviewState;
    return Array.isArray(parsed.turns) && parsed.sections ? parsed : null;
  } catch {
    return null;
  }
}

/** Состояние пишется после каждого хода (ТЗ 2.2), вместе с лентой чата для UI (ТЗ 2.3). */
export async function saveState(ctx: AgentContext, state: InterviewState): Promise<void> {
  await ctx.state.write(STATE_FILE, JSON.stringify(state));
  await ctx.files.write(CHAT_FILE, JSON.stringify(chatFeed(state), null, 2));
}

export function nextId(prefix: string, existing: Array<{ id: string }>): string {
  let max = 0;
  for (const { id } of existing) {
    const n = Number(id.slice(prefix.length));
    if (id.startsWith(prefix) && Number.isFinite(n)) max = Math.max(max, n);
  }
  return `${prefix}${max + 1}`;
}

/** Пункт закрыт фактом или открытым вопросом. */
export function isItemClosed(state: InterviewState, key: string): boolean {
  return state.facts.some((f) => f.itemKey === key) || state.openQuestions.some((q) => q.itemKey === key);
}

export function openItems(state: InterviewState, section: SectionId): ChecklistItem[] {
  return checklistFor(section).filter((item) => item.required && !isItemClosed(state, item.key));
}

/** Пересчитывает статусы разделов: done — все обязательные пункты закрыты фактами, open — часть открытыми вопросами. */
export function refreshSections(state: InterviewState, current?: SectionId): void {
  for (const id of SECTION_ORDER) {
    const required = checklistFor(id).filter((i) => i.required);
    const closed = required.filter((i) => isItemClosed(state, i.key));
    const section = state.sections[id];
    if (closed.length === required.length) {
      const anyOpen = required.some((i) => !state.facts.some((f) => f.itemKey === i.key));
      section.status = anyOpen ? 'open' : 'done';
    } else if (id === current || closed.length > 0 || section.askedKeys.length > 0) {
      section.status = 'in_progress';
    } else {
      section.status = 'todo';
    }
  }
}

/** 100% только у готового ТЗ: пока идут открытые вопросы, черновик и проверка, полоса не заполнена. */
export function progressPercent(state: InterviewState): number {
  if (state.status === 'confirmed') return 100;
  if (state.status !== 'interview') return 95;
  const followup = followupProgress(state);
  if (followup) return followup.total ? Math.min(95, 80 + Math.round((followup.done / followup.total) * 15)) : 95;
  const required = CHECKLIST.filter((i) => i.required);
  if (required.length === 0) return 0;
  return Math.round((required.filter((i) => isItemClosed(state, i.key)).length / required.length) * 80);
}

/** Все обязательные пункты оставшихся разделов уходят в открытые вопросы (досрочный черновик, ТЗ 4.5). */
export function closeRemainingAsOpen(state: InterviewState, reason: string): number {
  let added = 0;
  for (const id of SECTION_ORDER) {
    for (const item of openItems(state, id)) {
      state.openQuestions.push({
        id: nextId('q', state.openQuestions),
        section: id,
        itemKey: item.key,
        text: item.title,
        blocker: isBlockerSection(id),
        reason,
      });
      added += 1;
    }
  }
  refreshSections(state);
  return added;
}

/** Без проблемы, сценариев и границ разработку начинать нельзя: такие пробелы — блокеры. */
export function isBlockerSection(section: SectionId): boolean {
  return section === 'problem' || section === 'scenarios' || section === 'boundaries';
}

export function currentSection(state: InterviewState): SectionId | null {
  const last = [...state.turns].reverse().find((t) => t.section);
  return last?.section ?? null;
}

/** Сколько вопросов пула этапа открытых вопросов уже пройдено: задан или снят другим ответом. */
export function followupProgress(state: InterviewState): { total: number; done: number } | null {
  const f = state.followup;
  if (!f) return null;
  const done = f.pool.filter((id) => f.asked.includes(id) || !state.openQuestions.some((q) => q.id === id)).length;
  return { total: f.pool.length, done };
}

function feedStage(state: InterviewState): FeedStage {
  if (state.status !== 'interview') return state.status;
  return state.followup && state.followup.pool.length > 0 ? 'followup' : 'interview';
}

export function chatFeed(state: InterviewState): ChatFeed {
  const stage = feedStage(state);
  return {
    messages: state.chat,
    currentSection: stage === 'interview' ? currentSection(state) : null,
    sections: SECTION_ORDER.map((id) => ({ id, title: SECTION_TITLES[id], status: state.sections[id].status })),
    progress: progressPercent(state),
    draftVersion: state.version,
    draftFile: state.files?.md ?? null,
    draftMarkdown: state.draftMarkdown ?? null,
    status: state.status,
    stage,
    followup: followupProgress(state),
    openQuestions: { total: state.openQuestions.length, blockers: state.openQuestions.filter((q) => q.blocker).length },
  };
}
