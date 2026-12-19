import type { RunQuestion, RunView } from '@office/office-ui';
import type { ChatFeed, ChatMessage, ChatSection, FeedStage, SectionStatus } from './types';

/** Состояние экрана агента: открытый прогон, ошибка и номер «поколения» формы. */
export interface ScreenState {
  run: RunView | null;
  /** Ключ формы: при смене `AgentForm` монтируется заново и становится пустой. */
  formKey: number;
  error: string | null;
}

export type ScreenAction =
  | { type: 'started' }
  | { type: 'polled'; run: RunView }
  | { type: 'selected'; run: RunView }
  | { type: 'reset' }
  | { type: 'failed'; message: string };

export const initialState: ScreenState = { run: null, formKey: 0, error: null };

export function screenReducer(state: ScreenState, action: ScreenAction): ScreenState {
  switch (action.type) {
    case 'started':
      return { ...state, error: null };
    case 'polled':
      return { ...state, run: action.run };
    case 'selected':
      return { ...state, run: action.run, error: null };
    case 'reset':
      return { run: null, error: null, formKey: state.formKey + 1 };
    case 'failed':
      return { ...state, error: action.message };
  }
}

/** Прогон выполняется на сервере (агент «думает»). */
export function isActive(run: RunView | null): boolean {
  return run?.status === 'queued' || run?.status === 'running';
}

export function isNeedsInput(run: RunView | null): boolean {
  return run?.status === 'needs_input';
}

/** Файлы, которые не показываем пользователю. */
const HIDDEN_FILES = new Set(['chat.json', 'output.json']);

export function visibleFiles(files: string[] | undefined): string[] {
  return (files ?? []).filter((f) => !HIDDEN_FILES.has(f.split('/').pop() ?? f));
}

/** Подпись файла для кнопки скачивания: PDF / DOCX / Markdown / история версий. */
export function fileLabel(name: string): string {
  const lower = name.toLowerCase();
  if (/changelog|history|истори/.test(lower)) return `История версий (${name})`;
  if (lower.endsWith('.pdf')) return `Скачать PDF · ${name}`;
  if (lower.endsWith('.docx')) return `Скачать DOCX · ${name}`;
  if (lower.endsWith('.md')) return `Скачать Markdown · ${name}`;
  return `Скачать ${name}`;
}

const SECTION_LABELS: Record<SectionStatus, string> = {
  done: 'готово',
  in_progress: 'в работе',
  open: 'открытые вопросы',
  todo: 'впереди',
};

export function sectionLabel(status: SectionStatus): string {
  return SECTION_LABELS[status] ?? SECTION_LABELS.todo;
}

export function sectionTone(status: SectionStatus): 'passed' | 'running' | 'attention' | 'idle' {
  return status === 'done' ? 'passed' : status === 'in_progress' ? 'running' : status === 'open' ? 'attention' : 'idle';
}

const STATUSES: SectionStatus[] = ['todo', 'in_progress', 'done', 'open'];
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const strList = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined;

function parseMessage(raw: unknown): ChatMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  const role = m.role === 'agent' || m.role === 'user' || m.role === 'system' ? m.role : null;
  if (!role) return null;
  const msg: ChatMessage = { role, text: str(m.text) ?? '' };
  const title = str(m.title)?.trim();
  if (title) msg.title = title;
  const question = str(m.question);
  if (question) msg.question = question;
  const options = strList(m.options)?.filter((o) => o.trim() !== '');
  if (options?.length) msg.options = options;
  const files = strList(m.files);
  if (files?.length) msg.files = files;
  if (typeof m.draftVersion === 'number') msg.draftVersion = m.draftVersion;
  return msg;
}

/** Разбор chat.json: терпим к отсутствующим полям; не объект — null. */
export function parseChatFeed(raw: unknown): ChatFeed | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const messages = (Array.isArray(r.messages) ? r.messages : []).map(parseMessage).filter((m): m is ChatMessage => m !== null);
  const sections: ChatSection[] = [];
  for (const s of Array.isArray(r.sections) ? r.sections : []) {
    if (!s || typeof s !== 'object') continue;
    const o = s as Record<string, unknown>;
    const id = str(o.id);
    if (!id) continue;
    const status = STATUSES.find((x) => x === o.status) ?? 'todo';
    sections.push({ id: id as ChatSection['id'], title: str(o.title) ?? id, status });
  }
  const progress = typeof r.progress === 'number' ? Math.min(100, Math.max(0, Math.round(r.progress))) : 0;
  const status = r.status === 'review' || r.status === 'confirmed' ? r.status : 'interview';
  const stage = STAGES.find((s) => s === r.stage) ?? status;
  const fu = r.followup as Record<string, unknown> | null | undefined;
  const followup = fu && typeof fu === 'object' ? { total: num(fu.total), done: num(fu.done) } : null;
  const oq = (r.openQuestions ?? {}) as Record<string, unknown>;
  return {
    messages,
    currentSection: (str(r.currentSection) as ChatFeed['currentSection']) ?? null,
    sections,
    progress,
    draftVersion: typeof r.draftVersion === 'number' ? r.draftVersion : 0,
    draftFile: str(r.draftFile) ?? null,
    draftMarkdown: str(r.draftMarkdown) || null,
    status,
    stage,
    followup: followup && followup.total > 0 ? followup : null,
    openQuestions: { total: num(oq.total), blockers: num(oq.blockers) },
  };
}

const STAGES: FeedStage[] = ['interview', 'followup', 'review', 'confirmed'];
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);

/** Текущий вопрос прогона в needs_input (первый). */
export function currentQuestion(run: RunView | null): RunQuestion | null {
  return isNeedsInput(run) ? (run?.questions?.[0] ?? null) : null;
}

/** Варианты ответа: из вопроса прогона, иначе из последнего сообщения агента. Без дублей и пустых. */
export function pickOptions(run: RunView | null, feed: ChatFeed | null): string[] {
  if (!isNeedsInput(run)) return [];
  let options = currentQuestion(run)?.options ?? [];
  if (options.length === 0 && feed) {
    const lastAgent = [...feed.messages].reverse().find((m) => m.role === 'agent');
    options = lastAgent?.options ?? [];
  }
  return [...new Set(options.map((o) => o.trim()).filter(Boolean))];
}

/** Ключ ответа в `answers`: id вопроса, по умолчанию `answer`. */
export function answerKey(run: RunView | null): string {
  return currentQuestion(run)?.id || 'answer';
}

/** Текст, под которым показываем ответ пользователя в ленте. */
export function answerText(text: string, files: string[]): string {
  const t = text.trim();
  if (!files.length) return t;
  return t ? `${t}\n📎 ${files.join(', ')}` : `📎 ${files.join(', ')}`;
}

/** Ответ уже виден в ленте: сообщений стало больше, чем до отправки. */
export function isReplyReflected(feed: ChatFeed | null, baseCount: number): boolean {
  return (feed?.messages.length ?? 0) > baseCount;
}

/** Служебные варианты агента: показываются тише основных. Тексты — из src/ask.ts. */
export const SECONDARY_OPTIONS = new Set(['Не знаю, уточню позже', 'Собрать черновик по тому, что есть']);

/** Заголовок прогона для истории и шапки: задача из входа, иначе имя прежней версии. */
export function runTitle(run: RunView): string {
  const input = run.input ?? {};
  const task = typeof input.task === 'string' ? input.task.replace(/\s+/g, ' ').trim() : '';
  if (task) return task.length > 90 ? `${task.slice(0, 89).trimEnd()}…` : task;
  const previous = typeof input.previous === 'string' ? input.previous : '';
  return previous ? `Продолжение ${previous}` : 'Новое ТЗ';
}

/** Короткая подпись файла на кнопке. */
export function fileKind(name: string): string {
  const lower = name.toLowerCase();
  if (/changelog|history|истори/.test(lower)) return 'История версий';
  const ext = lower.split('.').pop() ?? '';
  return ext === 'md' ? 'Markdown' : ext.toUpperCase();
}

const KIND_ORDER = ['pdf', 'docx', 'md'];
const rank = (f: string) => {
  const i = KIND_ORDER.indexOf(f.toLowerCase().split('.').pop() ?? '');
  return i < 0 ? KIND_ORDER.length : i;
};

/** PDF, DOCX, Markdown, затем остальное. */
export const sortFiles = (files: string[]): string[] => [...files].sort((a, b) => rank(a) - rank(b));

/** Файлы черновика версии N (ТЗ_vN.pdf/.docx/.md). */
export function draftFiles(files: string[] | undefined, version: number): string[] {
  const re = new RegExp(`_v${version}\\.(pdf|docx|md)$`, 'i');
  return sortFiles(visibleFiles(files).filter((f) => re.test(f)));
}

/** Файлы итога: итоговая версия, если есть, иначе последний черновик; история версий в конце. */
export function resultFiles(run: RunView): string[] {
  const output = run.output ?? {};
  const named = ['tzPdf', 'tzDocx', 'tzMd', 'changelog'].map((k) => output[k]).filter((v): v is string => typeof v === 'string');
  const files = visibleFiles(run.files);
  const list = named.filter((f) => files.includes(f));
  return list.length ? list : sortFiles(files);
}

export type StepState = 'done' | 'current' | 'todo';
export interface StageStep {
  id: FeedStage | 'done';
  title: string;
  state: StepState;
  detail?: string;
}

const STEP_TITLES: Array<[StageStep['id'], string]> = [
  ['interview', 'Интервью'],
  ['followup', 'Открытые вопросы'],
  ['review', 'Проверка черновика'],
  ['done', 'Готово'],
];

/** Шаги работы над ТЗ для степпера: где мы сейчас и что уже позади. */
export function stageSteps(feed: ChatFeed | null, run: RunView): StageStep[] {
  const finished = run.status === 'done';
  const stage = feed?.stage ?? 'interview';
  const current = finished ? 3 : stage === 'confirmed' ? 3 : STEP_TITLES.findIndex(([id]) => id === stage);
  return STEP_TITLES.map(([id, title], i) => {
    const state: StepState = i < current || (finished && i === 3) ? 'done' : i === current ? 'current' : 'todo';
    let detail: string | undefined;
    if (id === 'interview' && feed) detail = state === 'done' ? 'Все разделы пройдены' : `${feed.progress}% чек-листа`;
    if (id === 'followup') {
      if (feed?.followup) detail = `${Math.min(feed.followup.done + (state === 'current' ? 1 : 0), feed.followup.total)} из ${feed.followup.total}`;
      else if (state === 'done') detail = 'Не понадобились';
    }
    if (id === 'review' && feed?.draftVersion) detail = `Версия ${feed.draftVersion}`;
    if (id === 'done' && finished) detail = run.output?.status === 'Подтверждено' ? 'Подтверждено' : 'Остался черновиком';
    return { id, title, state, detail };
  });
}

/** Короткая метка этапа для шапки чата. */
export function stageLabel(feed: ChatFeed | null, run: RunView): { text: string; tone: 'running' | 'attention' | 'passed' | 'idle' | 'failed' } {
  if (run.status === 'failed') return { text: 'Ошибка', tone: 'failed' };
  if (run.status === 'done') return run.output?.status === 'Подтверждено' ? { text: 'Подтверждено', tone: 'passed' } : { text: 'Черновик', tone: 'attention' };
  const step = stageSteps(feed, run).find((s) => s.state === 'current');
  if (!step) return { text: 'Интервью', tone: 'running' };
  return { text: step.id === 'followup' && step.detail ? `Открытые вопросы · ${step.detail}` : step.title, tone: step.id === 'review' ? 'attention' : 'running' };
}

/** Метка версии и статуса результата: «Черновик, версия 2». */
export function resultHeadline(output: Record<string, unknown> | null): string {
  const status = typeof output?.status === 'string' ? output.status : '';
  const version = output?.version;
  const v = typeof version === 'string' || typeof version === 'number' ? String(version) : '';
  return [status, v ? `версия ${v}` : ''].filter(Boolean).join(', ');
}
