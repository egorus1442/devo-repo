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

export interface AgentToolsConfig {
  /** Белый список разрешённых хостов/доменов для `ctx.tools.fetch` (например, `api.open-meteo.com`, `*.open-meteo.com`, `dem-store:8080`). */
  allowedHosts?: string[];
  /** Таймаут одного запроса `ctx.tools.fetch` по умолчанию (мс). */
  fetchTimeoutMs?: number;
}

export interface AgentManifest {
  capabilities?: string[];
  schemaVersion: 1;
  slug: string;
  name: string;
  description: string;
  input: ManifestObjectSchema;
  output: ManifestObjectSchema;
  secrets?: Array<{ key: string; description: string }>;
  /** Белый список разрешённых хостов/доменов для `ctx.tools.fetch`. */
  allowedHosts?: string[];
  /** Настройки встроенных инструментов SDK (`ctx.tools`). */
  tools?: AgentToolsConfig;
  limits?: { cpu?: number; memoryMb?: number; runTimeoutSec?: number };
  /** Тексты Telegram-бота; без них берутся `description` и заголовок текстового поля. */
  telegram?: {
    /** Приветствие под названием агента. */
    intro?: string;
    /** Что прислать, в винительном падеже: «Напишите <prompt> одним сообщением». */
    prompt?: string;
  };
}

export type RunStatus = 'queued' | 'running' | 'needs_input' | 'done' | 'failed';

export interface RunProgress {
  percent: number;
  text: string;
}

export interface RunUser {
  id: string;
  name: string;
}

/** Уточняющий вопрос от агента к пользователю при паузе `needs_input`. */
export interface AgentQuestion {
  id: string;
  question: string;
  hint?: string;
  options?: string[];
  required?: boolean;
  placeholder?: string;
}

export type AskQuestionInput =
  | AgentQuestion
  | {
      id?: string;
      question?: string;
      text?: string;
      hint?: string;
      options?: string[];
      required?: boolean;
      placeholder?: string;
    }
  | string;

export interface AskQuestionsOptions {
  /** Заголовок или пояснение к блоку вопросов (также отображается в прогрессе прогона). */
  prompt?: string;
}

export interface QuestionReply {
  /** Ответы пользователя по `id` вопроса. */
  answers: Record<string, string>;
  /** Пользователь выбрал продолжение без дополнительных сведений («Продолжить с тем, что есть»). */
  skipped: boolean;
  /** Свободный комментарий пользователя, если передан. */
  comment?: string;
  /** Имена файлов, приложенных к ответу (сохранены в `input/` и доступны через `ctx.files`). */
  files?: string[];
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
  /** Активные вопросы к пользователю (заполнены при `status === 'needs_input'`). */
  questions?: AgentQuestion[];
  /** Пояснение агента к текущему списку вопросов. */
  questionPrompt?: string | null;
  /** История полученных ответов по раундам уточнений. */
  replies?: QuestionReply[];
  /** Сводная карта ответов пользователя по `id` вопроса. */
  answers?: Record<string, string>;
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
  /** Считать оборванную генерацию ошибкой, чтобы вызывающий код мог повторить запрос. */
  requireComplete?: boolean;
  /** Просит модель вернуть JSON-объект (response_format: json_object). */
  json?: boolean;
  signal?: AbortSignal;
}

export type TableRow = Record<string, string | number | boolean | null>;

export interface AgentFiles {
  renderPdf?(definition: Record<string,unknown>): Promise<Buffer>;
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

/** Найденный фрагмент документа. */
export interface RagHit {
  docId: string;
  title: string;
  /** Номер фрагмента внутри документа (с нуля). */
  chunkIndex: number;
  text: string;
  /** Метаданные фрагмента: `file`, `section` (заголовок Markdown), `rowStart`/`rowEnd` для таблиц и всё, что передал агент. */
  meta: Record<string, unknown>;
  /** Релевантность: чем больше, тем лучше. Шкала зависит от режима (платформа или локальный BM25). */
  score: number;
}

/** Документ в хранилище прогона. */
export interface RagDocument {
  docId: string;
  title: string;
  /** Число фрагментов. */
  chunks: number;
  /** ISO-дата добавления. */
  createdAt: string;
}

/**
 * Поиск по документам пользователя в рамках текущего прогона (`runId` подставляет SDK).
 * Хранилище на прогон, автоматически не удаляется. Без платформы (нет `OFFICE_RAG_URL`)
 * работает локальный запасной режим: та же нарезка, поиск BM25 по ключевым словам.
 */
export interface AgentRag {
  /** Настроено ли хранилище платформы (есть OFFICE_RAG_URL). Без него работает локальный запасной режим. */
  readonly available: boolean;
  /**
   * Добавляет или обновляет текст. `docId` задаёт агент; повтор с тем же текстом ничего не делает,
   * с другим — заменяет фрагменты документа. Лимиты: документ до 5 МБ, прогон до 20 МБ и 10 000 фрагментов.
   */
  addText(
    docId: string,
    text: string,
    opts?: { title?: string; meta?: Record<string, unknown> },
  ): Promise<{ docId: string; chunks: number }>;
  /**
   * Читает файл прогона и добавляет его: txt, md, docx, pdf — через `files.readText`;
   * xlsx, csv — через `files.readTable` (строка таблицы → строка «колонка: значение; колонка2: значение2»).
   * `docId` и `title` по умолчанию — имя файла. Если текст не извлёкся — ошибка.
   */
  addFile(
    name: string,
    opts?: { docId?: string; title?: string; meta?: Record<string, unknown> },
  ): Promise<{ docId: string; chunks: number }>;
  /** Ищет самые релевантные фрагменты. `k` по умолчанию 6, максимум 20; `docIds` ограничивает поиск документами. */
  search(query: string, opts?: { k?: number; docIds?: string[] }): Promise<RagHit[]>;
  /** Список документов прогона. */
  list(): Promise<RagDocument[]>;
  /** Удаляет документ (отсутствующий — не ошибка). */
  remove(docId: string): Promise<void>;
  /** Удаляет все документы прогона. */
  clear(): Promise<void>;
}

export interface ToolFetchOptions {
  method?: string;
  headers?: Record<string, string> | Array<[string, string]> | Headers;
  body?: string | Buffer | Uint8Array;
  /** Таймаут запроса в мс (по умолчанию 30 000, максимум 300 000). */
  timeoutMs?: number;
  /** Дополнительный сигнал отмены (объединяется с `ctx.signal` и таймаутом). */
  signal?: AbortSignal;
}

export interface ToolFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly url: string;
  readonly headers: Headers;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface AgentTools {
  /**
   * Безопасный HTTP-запрос строго по белому списку хостов (`allowedHosts` / `tools.allowedHosts` в `agent.json`),
   * с таймаутом, привязкой к `ctx.signal` и маскированием значений `ctx.secrets` в ошибках.
   */
  fetch(url: string | URL, opts?: ToolFetchOptions): Promise<ToolFetchResponse>;
  /**
   * Изолированный запуск Python (`python3 -I -B`) для точных расчётов: пустое окружение, без сети,
   * без подпроцессов, файлы только во временной папке. Данные — в `INPUT`, ответ — в `RESULT`.
   */
  runPython(opts: RunPythonOptions): Promise<RunPythonResult>;
  /**
   * Ожидание долгой внешней задачи короткими опросами без удержания длинного соединения,
   * с индивидуальным таймаутом шага и автоматическим продлением прогона по активности.
   */
  pollJob<T = unknown>(opts: PollJobOptions<T>): Promise<T>;
}

export type PollJobState<T = unknown> =
  | { status: 'pending'; progressPercent?: number; message?: string }
  | { status: 'done'; result: T }
  | { status: 'failed'; error: string };

export interface PollJobProgressInfo {
  jobId: string;
  attempt: number;
  elapsedMs: number;
  progressPercent?: number;
  message?: string;
}

export interface PollJobOptions<T = unknown> {
  /** Запуск внешней задачи; если не задан — используется `jobId = 'job'`. */
  start?: (signal: AbortSignal) => Promise<string>;
  /** Короткая проверка состояния задачи. */
  check: (jobId: string, signal: AbortSignal, attempt: number) => Promise<PollJobState<T>>;
  /** Интервал между опросами в мс (по умолчанию 3 000, минимум 20). */
  intervalMs?: number;
  /** Общий таймаут ожидания задачи в мс (по умолчанию 3 600 000, максимум 14 400 000). */
  timeoutMs?: number;
  /** Таймаут одного вызова `start` / `check` в мс (по умолчанию 30 000). */
  checkTimeoutMs?: number;
  /** Обратный вызов прогресса на каждом опросе. */
  onProgress?: (info: PollJobProgressInfo) => void;
  /** Дополнительный сигнал отмены. */
  signal?: AbortSignal;
}

export interface RunPythonOptions {
  /** Самодостаточный Python-код; входные данные доступны как `INPUT`, ответ кладётся в `RESULT`. */
  code: string;
  /** JSON-сериализуемые входные данные (`INPUT`). */
  input?: Record<string, unknown>;
  /** Таймаут в мс (по умолчанию 15 000, максимум 120 000). */
  timeoutMs?: number;
  /** Лимит адресного пространства в МБ (по умолчанию 512). */
  maxMemoryMb?: number;
  /** Дополнительный сигнал отмены (объединяется с `ctx.signal`). */
  signal?: AbortSignal;
}

export interface RunPythonResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** `RESULT` из кода (или JSON из последней строки stdout). */
  result?: unknown;
  timedOut?: boolean;
  durationMs: number;
}

/**
 * Служебные файлы прогона (состояние агента между ходами). Лежат в `.state/` папки прогона,
 * переживают перезапуск контейнера и не попадают в выдачу, в отличие от `ctx.files.write`.
 */
export interface AgentRunState {
  /** Текст служебного файла или null, если его ещё нет. */
  read(name: string): Promise<string | null>;
  /** Записывает служебный файл атомарно (через временный файл). */
  write(name: string, data: string): Promise<void>;
}

export interface AgentContext extends ReturnType<typeof import('./capabilities.js').createCapabilities> {
  runId: string;
  llm: AgentLlm;
  /** Поиск по документам прогона (RAG). */
  rag: AgentRag;
  /** Служебные файлы прогона вне выдачи. */
  state: AgentRunState;
  secrets: { get(key: string): string };
  files: AgentFiles;
  tools: AgentTools;
  /** Приостанавливает прогон в статус `needs_input` и ждёт ответа пользователя через `POST /runs/:id/reply`. */
  askQuestions(questions: AskQuestionInput[], opts?: AskQuestionsOptions): Promise<QuestionReply>;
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
  /** Жёсткий потолок суммарного активного времени прогона (с учётом heartbeat), сек. */
  maxTotalTimeoutSec?: number;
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
