/** Общий контракт агента «Составитель ТЗ»: состояние интервью (ТЗ, раздел 4.1), база знаний, документ, лента чата. */

export type SectionId =
  | 'problem'
  | 'users'
  | 'scenarios'
  | 'boundaries'
  | 'data'
  | 'integrations'
  | 'metrics'
  | 'escalation'
  | 'acceptance';

/** Порядок разделов интервью (ТЗ, раздел 4.2). */
export const SECTION_ORDER: SectionId[] = [
  'problem',
  'users',
  'scenarios',
  'boundaries',
  'data',
  'integrations',
  'metrics',
  'escalation',
  'acceptance',
];

export const SECTION_TITLES: Record<SectionId, string> = {
  problem: 'Проблема и цель',
  users: 'Пользователи и каналы',
  scenarios: 'Сценарии работы',
  boundaries: 'Границы: что агент не делает',
  data: 'Данные и знания',
  integrations: 'Интеграции',
  metrics: 'Метрики успеха',
  escalation: 'Эскалация на человека',
  acceptance: 'Критерии приёмки',
};

export type SectionStatus = 'todo' | 'in_progress' | 'done' | 'open';

export interface SectionState {
  status: SectionStatus;
  /** Уточнений подряд по текущему пункту (не больше 2). */
  clarifyStreak: number;
  /** Ключи пунктов чек-листа, о которых уже спрашивали. */
  askedKeys: string[];
}

/** Источник факта: диалог или фрагмент загруженного документа. */
export type FactSource = 'dialog' | { file: string; chunkId: string };

export interface Fact {
  id: string;
  section: SectionId;
  /** Ключ пункта чек-листа, который факт закрывает (если закрывает). */
  itemKey?: string;
  text: string;
  source: FactSource;
}

export interface OpenQuestion {
  id: string;
  section: SectionId;
  itemKey?: string;
  text: string;
  blocker: boolean;
  /** Почему важно для разработки. */
  reason: string;
  /** Неполный факт, который заменит ясный ответ на этот вопрос. */
  factId?: string;
}

export interface Contradiction {
  id: string;
  a: string;
  b: string;
  status: 'open' | 'resolved';
  resolution?: string;
}

export interface VersionEntry {
  version: number;
  /** ISO-дата. */
  date: string;
  author: string;
  changes: string[];
}

/** Тип хода: вопрос по пункту, уточнение, разрешение противоречия, проверка черновика и т. п. */
export type TurnKind =
  | 'item'
  | 'clarify'
  | 'contradiction'
  | 'followup'
  | 'confirm_doc'
  | 'review'
  | 'review_what'
  | 'review_clarify'
  | 'confirm_previous'
  | 'confirm_upload';

/** Один ход интервью = один вызов ctx.askQuestions с одним вопросом. */
export interface Turn {
  /** Номер раунда askQuestions (с нуля): по нему повторный проход сопоставляет сохранённые ответы. */
  round: number;
  kind: TurnKind;
  section?: SectionId;
  itemKey?: string;
  /** Открытый вопрос, который задаётся на этапе разбора открытых вопросов. */
  openId?: string;
  /** Реплика агента перед вопросом. */
  prompt: string;
  question: string;
  options: string[];
  /** Ответ пользователя; undefined — вопрос задан, ответа ещё нет. */
  answer?: string;
  skipped?: boolean;
  /** Файлы, приложенные к ответу. */
  files?: string[];
  /** Ответ уже применён к состоянию (повторный проход не разбирает его заново). */
  processed?: boolean;
}

export interface InterviewState {
  /** Номер текущей версии черновика (0 — черновика ещё нет). */
  version: number;
  status: 'interview' | 'review' | 'confirmed';
  /** Сколько раундов askQuestions уже начато. */
  round: number;
  turns: Turn[];
  sections: Record<SectionId, SectionState>;
  openQuestions: OpenQuestion[];
  contradictions: Contradiction[];
  facts: Fact[];
  history: VersionEntry[];
  /** Задача заказчика из входа. */
  task: string;
  /** Файлы, уже добавленные в ctx.rag (docId = имя файла). */
  ingested: string[];
  /** Вопросы, которые модель вернула сверх одного: задаются следующими ходами. */
  queue: Array<{ section: SectionId; itemKey?: string; question: string; options: string[] }>;
  /** Заказчик попросил собрать черновик досрочно. */
  draftRequested: boolean;
  /**
   * Этап открытых вопросов: после всех разделов чек-листа и до первого черновика открытые вопросы
   * задаются по одному. Пул фиксируется на входе в этап; новые вопросы и оставшиеся без ответа идут в таблицу ТЗ.
   */
  followup?: { pool: string[]; asked: string[] };
  /** Технические термины, по которым уже спрашивали бизнес-смысл. */
  askedTerms: string[];
  /** Последние найденные фрагменты RAG для текущего хода (с источниками), для подтверждения из документов. */
  lastHits?: Array<{ docId: string; chunkIndex: number; text: string }>;
  /** Лента чата (output/chat.json): пополняется по ходу, при повторном проходе восстанавливается из состояния. */
  chat: ChatMessage[];
  /** Материалы из входа уже обработаны. */
  started?: boolean;
  /** Прежняя версия из входа `previous` уже разобрана. */
  previousLoaded?: boolean;
  /** Следующий шаг, выбранный при разборе ответа (если не обычный выбор по чек-листу). */
  next?: NextAction;
  /** Пропусков подряд: два подряд — заказчик просит собрать черновик с тем, что есть. */
  skipStreak: number;
  /** Последний разобранный ответ был расплывчатым (для уточнения того же пункта). */
  lastVague?: boolean;
  /** Технический термин из последнего ответа, по которому нужно спросить бизнес-смысл. */
  pendingTerm?: string;
  /** Реплика, которую нужно сказать в начале следующего хода (например, о сроках и цене). */
  note?: string;
  /** Текст ТЗ последней выпущенной версии: подтверждение перерисовывает его без вызова модели. */
  doc?: TzDocument;
  /** Состояние на момент последней выпущенной версии: для списка изменений следующей. */
  lastReleased?: Pick<InterviewState, 'facts' | 'openQuestions' | 'contradictions' | 'version' | 'history'>;
  /**
   * Загруженный исправленный файл ТЗ, ждущий подтверждения. С `facts` — состояние файла заменяет текущее;
   * без них `changes` — ручные правки текста, они применяются как правка словами.
   */
  upload?: { file: string; changes: string[]; facts?: Fact[]; openQuestions?: OpenQuestion[] };
  /** Прогон завершён: подтверждено или остановлен на черновике. */
  ended?: 'confirmed' | 'draft';
  /** Имена файлов последней выпущенной версии. */
  files?: VersionFiles;
  /** Markdown последней версии без служебного блока: для просмотра в чате и выдачи. */
  draftMarkdown?: string;
}

export type NextAction =
  | { kind: 'clarify'; section: SectionId; itemKey?: string; question: string }
  | { kind: 'contradiction'; contradictionId: string }
  | { kind: 'review' }
  | { kind: 'review_what' }
  | { kind: 'review_clarify'; question: string }
  | { kind: 'release' }
  | { kind: 'confirm_previous'; summary: string; editsRequest?: string }
  | { kind: 'confirm_upload' };

// ───────────── База знаний (src/knowledge/) ─────────────

export interface ChecklistItem {
  key: string;
  section: SectionId;
  /** Что должно быть выяснено, для отчёта о полноте. */
  title: string;
  required: boolean;
  /** Пример вопроса простым языком. */
  question: string;
  /** Подсказка модели: что считается закрытым пунктом. */
  doneWhen: string;
}

export interface ScenarioDomain {
  id: string;
  title: string;
  /** Слова, по которым узнаём область в задаче заказчика (в нижнем регистре, основы). */
  keywords: string[];
  scenarios: string[];
  boundaries: string[];
  data: string[];
  integrations: string[];
  metrics: string[];
  escalation: string[];
}

export interface TemplateSection {
  /** Номер раздела 1..11 по п. 2.5 исходного ТЗ. */
  num: number;
  key: TzSectionKey;
  title: string;
  /** Что должно быть в разделе. */
  description: string;
}

export interface WordingRule {
  bad: string;
  good: string;
  why: string;
}

export interface TechTerm {
  term: string;
  /** Регулярные выражения (строкой, флаг i) для поиска термина в ответе. */
  patterns: string[];
  /** Вопрос о бизнес-смысле. */
  question: string;
}

// ───────────── Документ ТЗ ─────────────

export type TzSectionKey =
  | 'problem'
  | 'users'
  | 'scenarios'
  | 'boundaries'
  | 'data'
  | 'integrations'
  | 'metrics'
  | 'escalation'
  | 'acceptance'
  | 'risks'
  | 'summary';

/** Тексты разделов ТЗ в Markdown (без заголовка раздела). Раздел «Открытые вопросы и риски» дополняется таблицей из состояния. */
export type TzDocument = { title: string } & Record<TzSectionKey, string>;

export interface DocMeta {
  status: 'Черновик' | 'Подтверждено';
  version: number;
  /** ISO-дата. */
  date: string;
  author: string;
}

export interface VersionFiles {
  md: string;
  docx: string;
  pdf: string;
  changelog: string;
}

// ───────────── Лента чата для веб-UI (output/chat.json) ─────────────

export interface ChatMessage {
  role: 'agent' | 'user' | 'system';
  /** Заголовок хода агента: «Вопрос 3 · Сценарии», «Открытый вопрос 2 из 5 · Метрики». */
  title?: string;
  text: string;
  /** Вопрос агента (для role === 'agent'), отдельно от реплики `text`. */
  question?: string;
  options?: string[];
  files?: string[];
  /** Версия черновика, выпущенная этим сообщением. */
  draftVersion?: number;
}

export interface ChatFeed {
  messages: ChatMessage[];
  /** Раздел, по которому идёт интервью. */
  currentSection: SectionId | null;
  sections: Array<{ id: SectionId; title: string; status: SectionStatus }>;
  /** Доля закрытых обязательных пунктов чек-листа, 0..100. */
  progress: number;
  /** Номер последней версии черновика (0 — нет). */
  draftVersion: number;
  /** Имя MD-файла последней версии в output/. */
  draftFile: string | null;
  /** Текст последнего черновика (Markdown без служебного блока) для просмотра в чате. */
  draftMarkdown: string | null;
  status: InterviewState['status'];
  /** Этап для UI: интервью по разделам, разбор открытых вопросов, проверка черновика, подтверждено. */
  stage: FeedStage;
  /** Прогресс этапа открытых вопросов: сколько из пула уже пройдено. */
  followup: { total: number; done: number } | null;
  /** Открытых вопросов сейчас (из них блокеров). */
  openQuestions: { total: number; blockers: number };
}

export type FeedStage = 'interview' | 'followup' | 'review' | 'confirmed';
