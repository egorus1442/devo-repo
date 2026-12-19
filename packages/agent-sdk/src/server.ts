import http from 'node:http';
import { createReadStream, existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import busboy from 'busboy';
import { createContext } from './context.js';
import { safeName } from './files.js';
import { loadManifest } from './manifest.js';
import { createSecretRedactor } from './redact.js';
import { RUN_ID_PATTERN, RunStore } from './runs.js';
import { TelegramChannel, authorizeTelegram, telegramSettings } from './telegram/index.js';
import type {
  AgentHandler,
  AgentManifest,
  AgentQuestion,
  ManifestField,
  QuestionReply,
  RunRecord,
  RunUser,
  RunningAgent,
  StartOptions,
} from './types.js';

const MAX_JSON_BYTES = 5 * 1024 * 1024;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const DEFAULT_TIMEOUT_SEC = 300;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pdf': 'application/pdf',
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface PendingQuestionWaiter {
  resolve: (reply: QuestionReply) => void;
  reject: (err: Error) => void;
}

class ServerClosingError extends Error {
  constructor() {
    super('Сервер агента остановлен');
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data) });
  res.end(data);
}

function parseUser(header: string | string[] | undefined): RunUser | null {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return null;
  let text = raw;
  if (text.includes('%')) {
    try {
      text = decodeURIComponent(text);
    } catch {
      /* оставляем как есть */
    }
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === 'object') {
      const { id, name } = parsed as { id?: unknown; name?: unknown };
      const idStr = String(id ?? name ?? '');
      if (idStr) return { id: idStr, name: String(name ?? idStr) };
    }
  } catch {
    /* не JSON — строка */
  }
  return { id: text, name: text };
}

/** Значения multipart приходят строками: приводим их к типам из манифеста. */
function coerce(value: unknown, field: ManifestField | undefined): unknown {
  if (typeof value !== 'string' || !field) return value;
  switch (field.type) {
    case 'number':
    case 'integer': {
      if (value.trim() === '') return undefined;
      const n = Number(value.replace(',', '.'));
      if (Number.isNaN(n)) throw new HttpError(400, `Поле «${field.title ?? ''}» должно быть числом`);
      return n;
    }
    case 'boolean':
      return value === 'true' || value === '1' || value === 'on';
    case 'array':
      if (field.items?.format === 'file') {
        const trimmed = value.trim();
        if (!trimmed) return undefined;
        if (trimmed.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmed) as unknown;
            if (Array.isArray(parsed)) return parsed;
          } catch {
            /* одиночное имя файла */
          }
        }
        return [value];
      }
      try {
        return JSON.parse(value);
      } catch {
        throw new HttpError(400, 'Поле должно быть JSON');
      }
    case 'object':
      try {
        return JSON.parse(value);
      } catch {
        throw new HttpError(400, 'Поле должно быть JSON');
      }
    default:
      return value;
  }
}

async function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, 'Слишком большой запрос');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function uniqueName(dir: string, wanted: string): string {
  const ext = path.extname(wanted);
  const stem = path.basename(wanted, ext);
  let name = wanted;
  for (let i = 2; existsSync(path.join(dir, name)); i++) name = `${stem}-${i}${ext}`;
  return name;
}

/** Разбор POST /runs и POST /runs/:id/reply: multipart (поля + файлы) или JSON (только поля). */
async function parseRunRequest(
  req: http.IncomingMessage,
  inputDir: string,
  uploadedFiles?: string[],
  maxFileBytes = MAX_FILE_BYTES,
): Promise<Record<string, unknown>> {
  const type = req.headers['content-type'] ?? '';
  if (type.startsWith('application/json')) {
    try {
      const body = JSON.parse((await readBody(req, MAX_JSON_BYTES)).toString('utf8')) as unknown;
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
      return body as Record<string, unknown>;
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, 'Тело запроса должно быть JSON-объектом');
    }
  }
  if (!type.startsWith('multipart/form-data')) {
    throw new HttpError(415, 'Нужен multipart/form-data или application/json');
  }

  return new Promise((resolve, reject) => {
    const fields: Record<string, unknown> = {};
    const writes: Array<Promise<void>> = [];
    let failure: HttpError | null = null;
    const bb = busboy({ headers: req.headers, limits: { fileSize: maxFileBytes, files: 20, fields: 200 } });

    bb.on('field', (name, value) => {
      fields[name] = value;
    });
    bb.on('file', (name, stream, info) => {
      let fileName: string;
      try {
        fileName = uniqueName(inputDir, safeName(info.filename || name));
      } catch {
        stream.resume();
        failure = new HttpError(400, `Недопустимое имя файла в поле «${name}»`);
        return;
      }
      const target = path.join(inputDir, fileName);
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('limit', () => {
        failure = new HttpError(413, `Файл «${fileName}» больше ${maxFileBytes / 1024 / 1024} МБ`);
      });
      writes.push(
        new Promise<void>((done) => {
          stream.on('end', () => {
            if (!(chunks.length === 0 && info.filename === '')) {
              writeFileSync(target, Buffer.concat(chunks));
              uploadedFiles?.push(fileName);
              const existing = fields[name];
              if (existing === undefined) {
                fields[name] = fileName;
              } else if (Array.isArray(existing)) {
                existing.push(fileName);
              } else {
                fields[name] = [existing, fileName];
              }
            }
            done();
          });
        }),
      );
    });
    bb.on('error', (err) => reject(new HttpError(400, `Некорректный multipart: ${(err as Error).message}`)));
    bb.on('close', () => {
      void Promise.all(writes).then(() => (failure ? reject(failure) : resolve(fields)));
    });
    req.pipe(bb);
  });
}

function normalizeReplyPayload(
  raw: Record<string, unknown>,
  questions: AgentQuestion[],
  uploadedFiles: string[],
): QuestionReply {
  const skipped =
    raw.skipped === true || raw.skipped === 'true' || raw.skip === true || raw.skip === 'true';

  const comment =
    typeof raw.comment === 'string' && raw.comment.trim() !== '' ? raw.comment.trim() : undefined;

  let rawAnswers = raw.answers;
  if (typeof rawAnswers === 'string') {
    try {
      rawAnswers = JSON.parse(rawAnswers) as unknown;
    } catch {
      throw new HttpError(400, 'Поле answers должно быть JSON');
    }
  }

  const answers: Record<string, string> = {};
  if (Array.isArray(rawAnswers)) {
    for (const item of rawAnswers) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      const id = String(entry.id ?? entry.questionId ?? '').trim();
      const val = entry.answer ?? entry.text ?? entry.value;
      if (id && val !== undefined && val !== null) answers[id] = String(val);
    }
  } else if (rawAnswers && typeof rawAnswers === 'object') {
    for (const [k, v] of Object.entries(rawAnswers as Record<string, unknown>)) {
      if (v !== undefined && v !== null) answers[k] = String(v);
    }
  } else if (rawAnswers === undefined) {
    const knownIds = new Set(questions.map((q) => q.id));
    for (const [k, v] of Object.entries(raw)) {
      if (knownIds.has(k) && typeof v === 'string') answers[k] = v;
    }
  } else {
    throw new HttpError(400, 'Поле answers должно быть объектом или массивом');
  }

  if (!skipped) {
    const missing = questions
      .filter((q) => q.required && !(answers[q.id]?.trim()))
      .map((q) => q.id);
    if (missing.length > 0) {
      throw new HttpError(400, `Не заполнены обязательные ответы: ${missing.join(', ')}`);
    }
  }

  return {
    answers,
    skipped,
    ...(comment ? { comment } : {}),
    ...(uploadedFiles.length > 0 ? { files: uploadedFiles } : {}),
  };
}

function listOutputFiles(runDir: string): string[] {
  const dir = path.join(runDir, 'output');
  return existsSync(dir) ? readdirSync(dir).filter((f) => statSync(path.join(dir, f)).isFile()).sort() : [];
}

/** Значения, являющиеся путями к файлам в output/, превращаются в имена файлов. */
function normalizeOutput(output: unknown, runDir: string): Record<string, unknown> {
  if (output === undefined || output === null) return {};
  if (typeof output !== 'object' || Array.isArray(output)) throw new Error('handler должен вернуть объект');
  const outDir = path.join(runDir, 'output');
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(output)) {
    if (typeof value === 'string' && value.length < 1024) {
      const base = path.basename(value);
      const inside = path.isAbsolute(value) ? path.dirname(path.resolve(value)) === outDir : value === base;
      result[key] = inside && existsSync(path.join(outDir, base)) ? base : value;
    } else result[key] = value;
  }
  return JSON.parse(JSON.stringify(result)) as Record<string, unknown>;
}

function publicRun(run: RunRecord, runDir: string): Omit<RunRecord, 'user' | 'replies'> & { files: string[] } {
  const rest: Partial<RunRecord> = { ...run };
  delete rest.user;
  delete rest.replies;
  return { ...(rest as Omit<RunRecord, 'user' | 'replies'>), files: listOutputFiles(runDir) };
}

export async function startAgent(handler: AgentHandler, opts: StartOptions = {}): Promise<RunningAgent> {
  const manifest: AgentManifest = opts.manifest ?? loadManifest(opts.manifestPath);
  const dataDir = opts.dataDir ?? process.env.DATA_DIR ?? '/data';
  const uiDir = path.resolve(opts.uiDir ?? process.env.UI_DIR ?? 'ui/dist');
  const maxFileBytes = manifest.capabilities?.includes('audio') && manifest.slug !== 'meeting-notes-digest'
    ? 512 * 1024 * 1024 : MAX_FILE_BYTES;
  const timeoutSec = manifest.limits?.runTimeoutSec ?? (manifest.capabilities?.includes('audio') ? 14400 : DEFAULT_TIMEOUT_SEC);
  const store = new RunStore(dataDir);
  const waiters = new Map<string, PendingQuestionWaiter>();
  const redact = createSecretRedactor([...(manifest.secrets ?? []).map((s) => s.key), 'TELEGRAM_BOT_TOKEN']);
  const telegram = telegramSettings();

  async function execute(run: RunRecord, signalTimeoutMs: number): Promise<void> {
    const runDir = store.runDir(run.id);
    const controller = new AbortController();
    const idleWindowMs = signalTimeoutMs;
    const maxTotalMs = opts.maxTotalTimeoutSec
      ? opts.maxTotalTimeoutSec * 1000
      : Math.max(idleWindowMs * 4, 14_400_000);
    let remainingMs = Math.min(idleWindowMs, maxTotalMs);
    let activeElapsedMs = 0;
    let sliceStartedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let roundIndex = 0;

    const pauseTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
        const delta = Math.max(0, Date.now() - sliceStartedAt);
        activeElapsedMs += delta;
        remainingMs = Math.max(50, Math.min(Math.max(500, remainingMs - delta), maxTotalMs - activeElapsedMs));
      }
    };
    const startTimer = () => {
      if (timer !== null) clearTimeout(timer);
      sliceStartedAt = Date.now();
      timer = setTimeout(() => controller.abort(), remainingMs);
    };
    const heartbeat = () => {
      if (timer === null || controller.signal.aborted) return;
      activeElapsedMs += Math.max(0, Date.now() - sliceStartedAt);
      if (activeElapsedMs < maxTotalMs) {
        remainingMs = Math.max(50, Math.min(idleWindowMs, maxTotalMs - activeElapsedMs));
        startTimer();
      }
    };

    startTimer();
    store.update(run.id, { status: 'running', questions: [], questionPrompt: null });

    const ctx = createContext({
      manifest,
      runId: run.id,
      runDir,
      user: run.user ?? { id: 'anonymous', name: 'Аноним' },
      signal: controller.signal,
      hooks: {
        heartbeat,
        progress: (percent, text) => store.update(run.id, { progress: { percent, text } }),
        log: (text) => store.appendLog(run.id, text),
        askQuestions: async (questions, askOpts) => {
          const latest = store.get(run.id);
          const savedReply = latest?.replies?.[roundIndex];
          if (savedReply) {
            roundIndex += 1;
            return savedReply;
          }
          if (controller.signal.aborted) {
            throw new Error(`Превышено время прогона (${timeoutSec} с)`);
          }
          roundIndex += 1;
          pauseTimer();

          const currentPercent = latest?.progress.percent ?? 0;
          const promptText = askOpts?.prompt ?? null;
          store.update(run.id, {
            status: 'needs_input',
            questions,
            questionPrompt: promptText,
            progress: {
              percent: currentPercent,
              text: promptText ?? 'Ожидает уточнений от пользователя',
            },
          });

          return new Promise<QuestionReply>((resolve, reject) => {
            const onAbort = () => {
              waiters.delete(run.id);
              reject(new Error(`Превышено время прогона (${timeoutSec} с)`));
            };
            controller.signal.addEventListener('abort', onAbort, { once: true });
            waiters.set(run.id, {
              resolve: (reply) => {
                controller.signal.removeEventListener('abort', onAbort);
                startTimer();
                resolve(reply);
              },
              reject: (err) => {
                controller.signal.removeEventListener('abort', onAbort);
                reject(err);
              },
            });
          });
        },
      },
    });
    try {
      const aborted = new Promise<never>((_, reject) =>
        controller.signal.addEventListener('abort', () =>
          reject(new Error(`Превышено время прогона (${timeoutSec} с)`)),
        ),
      );
      const result = await Promise.race([Promise.resolve().then(() => handler(run.input, ctx)), aborted]);
      const output = normalizeOutput(result, runDir);
      writeFileSync(path.join(runDir, 'output', 'output.json'), JSON.stringify(output, null, 2));
      store.update(run.id, {
        status: 'done',
        output,
        questions: [],
        questionPrompt: null,
        progress: { percent: 100, text: 'Готово' },
      });
    } catch (err) {
      if (err instanceof ServerClosingError) return;
      const rawMessage = err instanceof Error ? err.message : String(err);
      const message = redact(rawMessage);
      store.appendLog(run.id, `Ошибка: ${message}`);
      store.update(run.id, {
        status: 'failed',
        error: message,
        questions: [],
        questionPrompt: null,
      });
    } finally {
      if (timer !== null) clearTimeout(timer);
      waiters.delete(run.id);
    }
  }

  async function createRun(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const run = store.create(parseUser(req.headers['x-office-user']));
    const inputDir = path.join(store.runDir(run.id), 'input');
    try {
      const raw = await parseRunRequest(req, inputDir, undefined, maxFileBytes);
      const input: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(raw)) {
        const coerced = coerce(value, manifest.input.properties[key]);
        if (coerced !== undefined) input[key] = coerced;
      }
      for (const [key, field] of Object.entries(manifest.input.properties)) {
        if (input[key] === undefined && field.default !== undefined) input[key] = field.default;
      }
      const missing = (manifest.input.required ?? []).filter((key) => {
        const v = input[key];
        return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
      });
      if (missing.length > 0) throw new HttpError(400, `Не заполнены обязательные поля: ${missing.join(', ')}`);
      store.update(run.id, { input });
    } catch (err) {
      store.remove(run.id);
      rmSync(store.runDir(run.id), { recursive: true, force: true });
      throw err;
    }
    setImmediate(() => void execute(store.get(run.id)!, timeoutSec * 1000));
    sendJson(res, 202, { runId: run.id });
  }

  async function replyRun(req: http.IncomingMessage, res: http.ServerResponse, id: string): Promise<void> {
    const run = RUN_ID_PATTERN.test(id) ? store.get(id) : undefined;
    if (!run) throw new HttpError(404, 'Прогон не найден');
    if (run.status !== 'needs_input') {
      throw new HttpError(409, 'Прогон не ожидает ответа пользователя');
    }

    const inputDir = path.join(store.runDir(run.id), 'input');
    const uploadedFiles: string[] = [];
    const raw = await parseRunRequest(req, inputDir, uploadedFiles, maxFileBytes);
    const reply = normalizeReplyPayload(raw, run.questions ?? [], uploadedFiles);

    const nextReplies = [...(run.replies ?? []), reply];
    const nextAnswers = { ...(run.answers ?? {}), ...reply.answers };
    const waiter = waiters.get(run.id);

    store.update(run.id, {
      status: 'running',
      questions: [],
      questionPrompt: null,
      replies: nextReplies,
      answers: nextAnswers,
      progress: {
        percent: run.progress.percent,
        text: reply.skipped ? 'Продолжаю без уточнений…' : 'Ответы получены, продолжаю…',
      },
    });

    if (waiter) {
      waiters.delete(run.id);
      setImmediate(() => waiter.resolve(reply));
    } else {
      const resumed = store.get(run.id)!;
      setImmediate(() => void execute(resumed, timeoutSec * 1000));
    }
    sendJson(res, 202, { runId: run.id, status: 'running' });
  }

  function serveFile(res: http.ServerResponse, file: string, download?: string, inline = false): void {
    const stat = statSync(file);
    const headers: http.OutgoingHttpHeaders = {
      'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': stat.size,
    };
    if (download) {
      const disposition = inline ? 'inline' : 'attachment';
      headers['content-disposition'] = `${disposition}; filename*=UTF-8''${encodeURIComponent(download)}`;
    }
    res.writeHead(200, headers);
    createReadStream(file).pipe(res);
  }

  function serveUi(res: http.ServerResponse, pathname: string): void {
    const rel = decodeURIComponent(pathname.replace(/^\/ui\/?/, ''));
    let file = path.resolve(uiDir, rel || 'index.html');
    if (file !== uiDir && !file.startsWith(uiDir + path.sep)) throw new HttpError(403, 'Доступ запрещён');
    if (!existsSync(file) || !statSync(file).isFile()) {
      // SPA: неизвестные пути без расширения отдают index.html.
      file = path.join(uiDir, 'index.html');
      if (path.extname(rel) || !existsSync(file)) throw new HttpError(404, 'UI не собран (ui/dist)');
    }
    serveFile(res, file);
  }

  /**
   * Публичный вход платформы (Telegram Mini App) помечает запросы X-Office-Channel. Статика UI
   * открыта, к данным пускаем только по подписи Telegram пользователя из списка доступа.
   */
  function authorizeChannel(req: http.IncomingMessage, url: URL, method: string): void {
    if (req.headers['x-office-channel'] === undefined) return;
    const { pathname } = url;
    if (pathname.startsWith('/internal/')) throw new HttpError(403, 'Служебный маршрут недоступен извне');
    if (method === 'GET' && (pathname === '/health' || pathname === '/ui' || pathname.startsWith('/ui/'))) return;
    if (req.headers['x-office-channel'] !== 'telegram') throw new HttpError(403, 'Неизвестный канал');
    const header = req.headers['x-telegram-init-data'];
    const initData = (Array.isArray(header) ? header[0] : header) ?? url.searchParams.get('tgInitData') ?? '';
    const auth = authorizeTelegram(telegram, initData);
    if ('status' in auth) throw new HttpError(auth.status, auth.error);
    req.headers['x-office-user'] = JSON.stringify(auth.user);
  }

  async function route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const { pathname } = url;
    const method = req.method ?? 'GET';
    authorizeChannel(req, url, method);

    if (method === 'GET' && pathname === '/health') return sendJson(res, 200, { ok: true });
    if (method === 'POST' && pathname === '/internal/drain') {
      await stopTelegram();
      return sendJson(res, 200, { ok: true, telegramPolling: false });
    }
    if (method === 'POST' && pathname === '/internal/activate') {
      startTelegram();
      return sendJson(res, 200, { ok: true, telegramPolling: channel !== null });
    }
    if (method === 'GET' && pathname === '/manifest') return sendJson(res, 200, manifest);
    if (pathname === '/runs' && method === 'POST') return createRun(req, res);
    if (pathname === '/runs' && method === 'GET') {
      return sendJson(res, 200, store.list(50).map((r) => publicRun(r, store.runDir(r.id))));
    }
    const replyMatch = /^\/runs\/([^/]+)\/reply$/.exec(pathname);
    if (replyMatch && method === 'POST') {
      return replyRun(req, res, replyMatch[1]!);
    }
    const runMatch = /^\/runs\/([^/]+)(?:\/files\/([^/]+))?$/.exec(pathname);
    if (runMatch && method === 'GET') {
      const id = runMatch[1]!;
      const run = RUN_ID_PATTERN.test(id) ? store.get(id) : undefined;
      if (!run) throw new HttpError(404, 'Прогон не найден');
      if (runMatch[2] === undefined) return sendJson(res, 200, publicRun(run, store.runDir(id)));
      let name: string;
      try {
        name = safeName(decodeURIComponent(runMatch[2]));
      } catch {
        throw new HttpError(400, 'Недопустимое имя файла');
      }
      const file = path.join(store.runDir(id), 'output', name);
      if (!existsSync(file) || !statSync(file).isFile()) throw new HttpError(404, 'Файл не найден');
      const inline = url.searchParams.get('inline') === '1' || url.searchParams.get('disposition') === 'inline';
      return serveFile(res, file, name, inline);
    }
    if (method === 'GET' && pathname === '/ui') {
      res.writeHead(301, { location: 'ui/' });
      return void res.end();
    }
    if (method === 'GET' && pathname.startsWith('/ui/')) return serveUi(res, pathname);
    throw new HttpError(404, 'Не найдено');
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((err) => {
      if (res.headersSent) return void res.end();
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      console.error(err);
      sendJson(res, 500, { error: 'Внутренняя ошибка агента' });
    });
  });

  const port = opts.port ?? Number(process.env.PORT ?? 8080);
  let actualPort = port;
  let channel: TelegramChannel | null = null;

  function startTelegram(): void {
    if (!telegram.pollingEnabled || !telegram.token || channel) return;
    channel = new TelegramChannel({
      token: telegram.token,
      allowList: telegram.allowList,
      manifest,
      agentUrl: `http://127.0.0.1:${actualPort}`,
      dataDir,
      appUrl: telegram.appUrl,
    });
    // Сбой Telegram не должен мешать агенту работать через Devo.
    channel.start().catch((err: Error) => console.error(`[telegram] не запустился: ${redact(err.message)}`));
    if (telegram.allowList.empty) console.warn('[telegram] TELEGRAM_ALLOWED_USERS пуст — бот никого не пустит');
  }

  async function stopTelegram(): Promise<void> {
    const prev = channel;
    if (!prev) return;
    channel = null;
    await prev.stop();
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, opts.host ?? '0.0.0.0', () => resolve());
  });
  const address = server.address();
  actualPort = typeof address === 'object' && address ? address.port : port;

  startTelegram();

  return {
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    manifest,
    close: async () => {
      await stopTelegram();
      await new Promise<void>((resolve) => {
        for (const [, waiter] of waiters) {
          waiter.reject(new ServerClosingError());
        }
        waiters.clear();
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
