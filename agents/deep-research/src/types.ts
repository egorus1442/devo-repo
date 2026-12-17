/** Группы открытых источников, по которым ищет агент. */
export type GroupId =
  | 'web'
  | 'science'
  | 'patents'
  | 'procurement'
  | 'thinktank'
  | 'registries'
  | 'news'
  | 'telegram'
  | 'forums';

export type Reliability = 'высокая' | 'средняя' | 'низкая';

/** Режим работы агента: обзорный реферат или аналитическое расследование с версиями. */
export type ResearchMode = 'overview' | 'investigation';

/** Метаданные приложенной таблицы (Excel/CSV/TSV) для промпта и модуля расчётов. */
export interface AttachmentTableMeta {
  columns: string[];
  totalRows: number;
  sampleRows: number;
}

/** Вложение пользователя (документ, таблица или снимок) с выжимкой Секретаря и полными данными для Главного агента. */
export interface AttachmentNote {
  name: string;
  kind: 'document' | 'table' | 'image';
  summary: string;
  /** Полный/расширенный текст документа (до 24 000 символов) или развёрнутое превью таблицы (до 60 строк и 16 000 символов). */
  text?: string;
  /** Оригинальный data:image/...;base64,... снимка для прямой мультимодальной передачи в LLM. */
  dataUrl?: string;
  /** Схема колонок и размер таблицы (полная таблица доступна по имени файла через ctx.files.readTable(name)). */
  tableMeta?: AttachmentTableMeta;
}

/** Ответ пользователя на уточняющий вопрос Секретаря. */
export interface ClarificationAnswer {
  id: string;
  question: string;
  answer: string;
}

/** Внутреннее ТЗ, которое Секретарь собирает и передаёт Главному агенту. */
export interface TaskSpec {
  mode: ResearchMode;
  /** Исходная формулировка темы пользователя (используется в проверке приватности). */
  originalTopic: string;
  /** Уточнённая цель исследования / расследования. */
  objective: string;
  /** Подтверждённые вводные из текста запроса, файлов, снимков и ответов человека. */
  knownFacts: string[];
  /** Выжимки по вложениям. */
  attachments: AttachmentNote[];
  /** Полученные ответы человека на уточняющие вопросы. */
  clarifications: ClarificationAnswer[];
  /** Пользователь нажал «Продолжить с тем, что есть». */
  skippedClarification: boolean;
  /** Зафиксированные допущения по оставшимся неопределённостям. */
  assumptions: string[];
  /** Служебные пометки для лога прогона. */
  notes: string[];
}

/** Статус проверки гипотезы на Доске расследования. */
export type HypothesisStatus = 'testing' | 'supported' | 'plausible' | 'refuted';

/** Проверяемая версия (гипотеза), выдвинутая Главным агентом. */
export interface Hypothesis {
  id: string;
  title: string;
  thesis: string;
  /** Какие признаки, параметры или документы подтвердят либо опровергнут версию. */
  verifyWhat: string[];
  /** Текущий статус проверки версии по собранным уликам. */
  status?: HypothesisStatus;
  /** Краткое обоснование статуса или вердикта по уликам Доски. */
  verdictNote?: string;
}

/** Один мелкий поисковый вопрос плана. */
export interface PlanQuestion {
  text: string;
  /** Код языка: uk, en, ru… */
  lang: string;
  group: GroupId;
  /** К какой версии относится подзадача (например, H1), если план строился по версиям. */
  hypothesisId?: string;
  /** Искать только материалы за последний период (свежие новости, текущее состояние). */
  recency?: Recency;
  /** Только результаты с точным совпадением фразы в кавычках (маркировка, модель, название). */
  exact?: boolean;
  /** Номер раунда поиска: 1 — исходный план, 2 — добор по пробелам. */
  round?: 1 | 2;
  /** `falsify` — запрос ищет, почему версия неверна (критика, ограничения, опровержения). */
  intent?: 'falsify';
}

export type Recency = 'week' | 'month' | 'year';
export const RECENCIES: readonly Recency[] = ['week', 'month', 'year'];

/** Концепт темы: варианты написания на всех языках поиска (нужны для проверки нейтральности вопросов). */
export type Concept = string[];

export interface ExtraSource {
  name: string;
  /** Домен без схемы или пустая строка, если источник — не сайт (например, конференция). */
  domain: string;
  why: string;
}

export interface ResearchPlan {
  questions: PlanQuestion[];
  languages: string[];
  concepts: Concept[];
  assumptions: string[];
  /** Предложенные разделы отчёта. */
  sections: string[];
  extraSources: ExtraSource[];
  /** Домены, предложенные моделью для темы, по группам (прошли фильтр формата и стоп-лист). */
  extraDomains: Partial<Record<GroupId, string[]>>;
  /** Пометки о том, что пришлось упростить (критичные идут в ограничения запуска, остальные — в лог). */
  notes: string[];
  /** Выдвинутые проверяемые версии (для режима `investigation`). */
  hypotheses?: Hypothesis[];
}

/** Источник, найденный поиском. */
export interface Source {
  /** Сквозной номер на время прогона (в отчёте нумеруется заново). */
  id: number;
  url: string;
  title: string;
  snippet: string;
  /** Относящиеся к вопросу фрагменты полного текста страницы (если страница прочитана). */
  content?: string;
  domain: string;
  /** Группа вопроса, который нашёл источник первым. */
  group: GroupId;
  /** Язык источника (по символам или по языку вопроса). */
  language: string;
  /** Индексы вопросов плана, которые вернули этот источник. */
  foundBy: number[];
  date?: string;
}

/** Факт, извлечённый из результатов одного вопроса. */
export interface Fact {
  text: string;
  /** id источников (Source.id), на которые опирается факт. */
  sources: number[];
  /** Индекс вопроса плана. */
  question: number;
}

/** Запись журнала поисковых вопросов. */
export interface QueryLogEntry {
  /** Порядок составления (1…N). */
  composed: number;
  /** Порядок отправки (1…N); у неотправленных — 0. */
  sentOrder: number;
  text: string;
  lang: string;
  group: GroupId;
  service: string;
  status: 'ok' | 'empty' | 'error' | 'skipped';
  found: number;
  note: string;
}
