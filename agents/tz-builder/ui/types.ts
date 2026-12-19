/** Типы ленты чата (output/chat.json). Повторяют `src/types.ts` агента: UI не импортирует из ../src. */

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

export type SectionStatus = 'todo' | 'in_progress' | 'done' | 'open';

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

export interface ChatSection {
  id: SectionId;
  title: string;
  status: SectionStatus;
}

export interface ChatFeed {
  messages: ChatMessage[];
  currentSection: SectionId | null;
  sections: ChatSection[];
  /** Доля закрытых обязательных пунктов чек-листа, 0..100. */
  progress: number;
  draftVersion: number;
  draftFile: string | null;
  draftMarkdown: string | null;
  status: 'interview' | 'review' | 'confirmed';
  stage: FeedStage;
  /** Этап открытых вопросов: сколько всего в пуле и сколько уже пройдено. */
  followup: { total: number; done: number } | null;
  openQuestions: { total: number; blockers: number };
}

export type FeedStage = 'interview' | 'followup' | 'review' | 'confirmed';
