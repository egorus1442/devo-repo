import http from 'node:http';
import { createReadStream, existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import busboy from 'busboy';
import { createContext } from './context.js';
import { safeName } from './files.js';
import { loadManifest } from './manifest.js';
import { RUN_ID_PATTERN, RunStore } from './runs.js';
import type {
  AgentHandler,
  AgentManifest,
  ManifestField,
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

/** Разбор POST /runs: multipart (поля + файлы) или JSON (только поля). */
async function parseRunRequest(
  req: http.IncomingMessage,
  inputDir: string,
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
    const bb = busboy({ headers: req.headers, limits: { fileSize: MAX_FILE_BYTES, files: 20, fields: 200 } });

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
      fields[name] = fileName;
      const target = path.join(inputDir, fileName);
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('limit', () => {
        failure = new HttpError(413, `Файл «${fileName}» больше ${MAX_FILE_BYTES / 1024 / 1024} МБ`);
      });
      writes.push(
        new Promise<void>((done) => {
          stream.on('end', () => {
            if (chunks.length === 0 && info.filename === '') delete fields[name];
            else writeFileSync(target, Buffer.concat(chunks));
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

function publicRun(run: RunRecord, runDir: string): Omit<RunRecord, 'user'> & { files: string[] } {
  const rest: Partial<RunRecord> = { ...run };
  delete rest.user;
  return { ...(rest as Omit<RunRecord, 'user'>), files: listOutputFiles(runDir) };
}

export async function startAgent(handler: AgentHandler, opts: StartOptions = {}): Promise<RunningAgent> {
  const manifest: AgentManifest = opts.manifest ?? loadManifest(opts.manifestPath);
  const dataDir = opts.dataDir ?? process.env.DATA_DIR ?? '/data';
  const uiDir = path.resolve(opts.uiDir ?? process.env.UI_DIR ?? 'ui/dist');
  const timeoutSec = manifest.limits?.runTimeoutSec ?? DEFAULT_TIMEOUT_SEC;
  const store = new RunStore(dataDir);

  async function execute(run: RunRecord, signalTimeoutMs: number): Promise<void> {
    const runDir = store.runDir(run.id);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), signalTimeoutMs);
    store.update(run.id, { status: 'running' });
    const ctx = createContext({
      manifest,
      runId: run.id,
      runDir,
      user: run.user ?? { id: 'anonymous', name: 'Аноним' },
      signal: controller.signal,
      hooks: {
        progress: (percent, text) => store.update(run.id, { progress: { percent, text } }),
        log: (text) => store.appendLog(run.id, text),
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
      store.update(run.id, { status: 'done', output, progress: { percent: 100, text: 'Готово' } });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      store.appendLog(run.id, `Ошибка: ${message}`);
      store.update(run.id, { status: 'failed', error: message });
    } finally {
      clearTimeout(timer);
    }
  }

  async function createRun(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const run = store.create(parseUser(req.headers['x-office-user']));
    const inputDir = path.join(store.runDir(run.id), 'input');
    try {
      const raw = await parseRunRequest(req, inputDir);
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
        return v === undefined || v === null || v === '';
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

  function serveFile(res: http.ServerResponse, file: string, download?: string): void {
    const stat = statSync(file);
    const headers: http.OutgoingHttpHeaders = {
      'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': stat.size,
    };
    if (download) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(download)}`;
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

  async function route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const { pathname } = url;
    const method = req.method ?? 'GET';

    if (method === 'GET' && pathname === '/health') return sendJson(res, 200, { ok: true });
    if (method === 'GET' && pathname === '/manifest') return sendJson(res, 200, manifest);
    if (pathname === '/runs' && method === 'POST') return createRun(req, res);
    if (pathname === '/runs' && method === 'GET') {
      return sendJson(res, 200, store.list(50).map((r) => publicRun(r, store.runDir(r.id))));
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
      return serveFile(res, file, name);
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
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, opts.host ?? '0.0.0.0', () => resolve());
  });
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;

  return {
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    manifest,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
