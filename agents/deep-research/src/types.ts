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

/** Один мелкий поисковый вопрос плана. */
export interface PlanQuestion {
  text: string;
  /** Код языка: uk, en, ru… */
  lang: string;
  group: GroupId;
}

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
}

/** Источник, найденный поиском. */
export interface Source {
  /** Сквозной номер на время прогона (в отчёте нумеруется заново). */
  id: number;
  url: string;
  title: string;
  snippet: string;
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
