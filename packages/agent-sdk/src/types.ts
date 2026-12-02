/** Контракт манифеста совпадает с AgentManifest из packages/shared/src/office.ts монорепо Devo. */
export interface ManifestField {
  type: string;
  title?: string;
  description?: string;
  format?: string;
  enum?: string[];
  items?: ManifestField;
  default?: unknown;
}

export interface ManifestObjectSchema {
  type: 'object';
  properties: Record<string, ManifestField>;
  required?: string[];
}

export interface AgentManifest {
  schemaVersion: 1;
  slug: string;
  name: string;
  description: string;
  input: ManifestObjectSchema;
  output: ManifestObjectSchema;
  secrets?: Array<{ key: string; description: string }>;
  limits?: { cpu?: number; memoryMb?: number; runTimeoutSec?: number };
}

export type RunStatus = 'queued' | 'running' | 'done' | 'failed';

export interface RunProgress {
  percent: number;
  text: string;
}

export interface RunUser {
  id: string;
  name: string;
}

export interface RunRecord {
  id: string;
  status: RunStatus;
  progress: RunProgress;
  logs: string[];
  output: Record<string, unknown> | null;
  error: string | null;
  user: RunUser | null;
  /** Значения полей входа; файловые поля содержат имя файла в input/. */
  input: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/** Часть сообщения; картинка — data URL (`data:image/png;base64,...`), например страница скана. */
export type ChatContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ChatContentPart[];
}

/**
 * Уровень модели; конкретную модель за уровнем выбирает платформа.
 * - `fast` (по умолчанию) — короткие ответы, извлечение полей, классификация, простые тексты.
 * - `smart` — сложные рассуждения, длинный контекст, большие документы с аккуратным форматированием.
 *   Дороже и медленнее: включайте только для шагов, где `fast` не справляется.
 */
export type LlmModel = 'fast' | 'smart';

export interface ChatOptions {
  model?: LlmModel;
  temperature?: number;
  maxTokens?: number;
  /** Просит модель вернуть JSON-объект (response_format: json_object). */
  json?: boolean;
  signal?: AbortSignal;
}

export type TableRow = Record<string, string | number | boolean | null>;

export interface AgentFiles {
  /** Читает файл из input/ (затем из output/) прогона. */
  read(name: string): Promise<Buffer>;
  /** Пишет файл в output/, возвращает имя файла — его можно вернуть из handler. */
  write(name: string, data: Buffer | string): Promise<string>;
  /** xlsx (первый лист) и csv → массив объектов; ключи — заголовки первой непустой строки. */
  readTable(name: string): Promise<TableRow[]>;
  /** docx, pdf, txt и прочий текст → строка. */
  readText(name: string): Promise<string>;
  /** Markdown-подобный текст (#, -, 1., **жирный**, таблицы |) → docx. */
  writeDocx(name: string, textOrMarkdown: string): Promise<string>;
  writeXlsx(name: string, rows: Array<Record<string, unknown>>): Promise<string>;
}

export interface AgentLlm {
  /** Есть ли настроенный LLM-шлюз (OFFICE_LLM_URL). */
  readonly available: boolean;
  /** Текст ответа модели. */
  chat(messages: ChatMessage[], opts?: ChatOptions): Promise<string>;
  /** Полный ответ OpenAI-формата. */
  chatRaw(messages: ChatMessage[], opts?: ChatOptions): Promise<unknown>;
}

export interface AgentContext {
  runId: string;
  llm: AgentLlm;
  secrets: { get(key: string): string };
  files: AgentFiles;
  progress(percent: number, text?: string): void;
  log(text: string): void;
  user: RunUser;
  /** Срабатывает по таймауту прогона. */
  signal: AbortSignal;
}

export type AgentInput = Record<string, any>;
export type AgentOutput = Record<string, unknown> | void;
export type AgentHandler<I = AgentInput> = (input: I, ctx: AgentContext) => Promise<AgentOutput> | AgentOutput;

export interface StartOptions {
  /** По умолчанию PORT из env или 8080; 0 — свободный порт. */
  port?: number;
  host?: string;
  /** По умолчанию DATA_DIR или /data. */
  dataDir?: string;
  /** По умолчанию ./agent.json. */
  manifestPath?: string;
  manifest?: AgentManifest;
  /** Каталог статики UI; по умолчанию ./ui/dist. */
  uiDir?: string;
}

export interface RunningAgent {
  port: number;
  url: string;
  manifest: AgentManifest;
  close(): Promise<void>;
}

export interface AgentDefinition {
  readonly handler: AgentHandler<any>;
  start(opts?: StartOptions): Promise<RunningAgent>;
}
