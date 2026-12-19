import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { RagError, RagStore, type RagStoreSnapshot } from './ragStore.js';
import type { AgentFiles, AgentRag, RagDocument, RagHit } from './types.js';

export { RagError } from './ragStore.js';

const REQUEST_TIMEOUT_MS = 120_000;
const MASK = '[скрыто]';
const TABLE_EXTS = new Set(['.xlsx', '.csv', '.tsv']);

/** Операции хранилища без валидации аргументов: платформа, локальный диск или память. */
interface RagBackend {
  put(docId: string, doc: { title: string; text: string; meta?: Record<string, unknown> }): Promise<{ docId: string; chunks: number }>;
  search(query: string, opts: { k?: number; docIds?: string[] }): Promise<RagHit[]>;
  list(): Promise<RagDocument[]>;
  remove(docId: string): Promise<void>;
  clear(): Promise<void>;
}

function storeBackend(store: RagStore): RagBackend {
  return {
    put: async (docId, d) => store.put(docId, d.text, d.title, d.meta),
    search: async (q, o) => store.search(q, o),
    list: async () => store.list(),
    remove: async (docId) => store.remove(docId),
    clear: async () => store.clear(),
  };
}

/** Строки таблицы → «колонка: значение; колонка2: значение2», одна строка таблицы — одна строка текста. */
export function tableToText(rows: Array<Record<string, unknown>>): string {
  return rows
    .map((row) =>
      Object.entries(row)
        .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
        .map(([k, v]) => `${k}: ${String(v).replace(/\s*\n\s*/g, ' ').trim()}`)
        .join('; '),
    )
    .filter(Boolean)
    .join('\n');
}

/** Публичный `AgentRag` поверх бэкенда: проверка аргументов и `addFile`. */
function buildRag(backend: () => RagBackend, files: AgentFiles, available: boolean): AgentRag {
  const addText: AgentRag['addText'] = async (docId, text, opts) => {
    if (typeof docId !== 'string' || docId.trim() === '') throw new RagError('rag.addText: пустой docId', 400, 'bad_request');
    if (typeof text !== 'string' || text.trim() === '') throw new RagError(`rag.addText: пустой текст документа «${docId}»`, 400, 'bad_request');
    return backend().put(docId, { title: opts?.title ?? docId, text, ...(opts?.meta ? { meta: opts.meta } : {}) });
  };
  return {
    available,
    addText,
    async addFile(name, opts) {
      const ext = path.extname(name).toLowerCase();
      const isTable = TABLE_EXTS.has(ext);
      const text = isTable ? tableToText(await files.readTable(name)) : await files.readText(name);
      if (text.trim() === '') throw new RagError(`Из файла «${name}» не извлёкся текст`, 400, 'empty_text');
      return addText(opts?.docId ?? name, text, {
        title: opts?.title ?? name,
        meta: { ...(opts?.meta ?? {}), ...(isTable ? { format: 'table', file: name } : { file: name }) },
      });
    },
    async search(query, opts) {
      return backend().search(String(query ?? ''), opts ?? {});
    },
    list: () => backend().list(),
    remove: (docId) => backend().remove(docId),
    clear: () => backend().clear(),
  };
}

/** In-memory `AgentRag` с тем же интерфейсом: мок для тестов (`createTestContext`). */
export function createMemoryRag(files: AgentFiles): AgentRag {
  const backend = storeBackend(new RagStore());
  return buildRag(() => backend, files, false);
}

function localBackend(runDir: string): RagBackend {
  const file = path.join(runDir, '.rag', 'store.json');
  let snapshot: RagStoreSnapshot | undefined;
  try {
    if (existsSync(file)) snapshot = JSON.parse(readFileSync(file, 'utf8')) as RagStoreSnapshot;
  } catch {
    /* битый файл — начинаем с пустого хранилища */
  }
  const store = new RagStore(snapshot, (snap) => {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(snap));
    renameSync(tmp, file);
  });
  return storeBackend(store);
}

/**
 * `ctx.rag` текущего прогона: клиент RAG-сервиса платформы (`OFFICE_RAG_URL`) с локальным запасным режимом.
 * Локальный режим включается, если URL не задан, платформа ответила 503, либо сеть недоступна при самом первом
 * обращении (до первого успешного ответа платформы); после успешного ответа сетевые сбои — ошибка, не fallback.
 */
export function createRag(params: {
  env: NodeJS.ProcessEnv;
  runId: string;
  runDir: string;
  files: AgentFiles;
  signal: AbortSignal;
  /** Уже замаскированный секретами лог прогона. */
  warn: (text: string) => void;
  redact?: (text: string) => string;
}): AgentRag {
  const { env, runId, files, signal } = params;
  const base = env.OFFICE_RAG_URL?.replace(/\/+$/, '');
  const token = env.OFFICE_AGENT_TOKEN ?? '';
  const redactBase = params.redact ?? ((s: string) => s);
  const redact = (s: string): string => {
    const out = redactBase(s);
    return token.length >= 4 ? out.split(token).join(MASK) : out;
  };

  let local: RagBackend | undefined;
  let warned = false;
  let remoteConfirmed = false;
  const useLocal = (reason: string): RagBackend => {
    local ??= localBackend(params.runDir);
    if (!warned) {
      warned = true;
      params.warn(`RAG: ${reason}; работает локальный режим (поиск BM25, данные в .rag/ папки прогона)`);
    }
    return local;
  };

  class Fallback extends Error {}

  const request = async (method: string, subPath: string, body?: unknown): Promise<unknown> => {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(`${base}/runs/${encodeURIComponent(runId)}${subPath}`, {
        method,
        // Fastify отвечает 400 на content-type: application/json без тела (DELETE).
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          authorization: `Bearer ${token}`,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.any([signal, timeout]),
      });
    } catch (err) {
      if (signal.aborted) throw new RagError('RAG: прогон отменён или истёк его таймаут');
      if (timeout.aborted) throw new RagError(`RAG: платформа не ответила за ${REQUEST_TIMEOUT_MS / 1000} с`);
      if (!remoteConfirmed) throw new Fallback(`сервис недоступен (${redact((err as Error).message)})`);
      throw new RagError(`RAG: сервис недоступен: ${redact((err as Error).message)}`);
    }
    const raw = await res.text();
    if (res.status === 503) throw new Fallback('платформа ответила 503 (RAG не настроен)');
    remoteConfirmed = true;
    if (!res.ok) {
      let code = 'http_error';
      let message = raw.slice(0, 300);
      try {
        const parsed = JSON.parse(raw) as { error?: { code?: string; message?: string } };
        if (parsed.error?.message) message = parsed.error.message.slice(0, 300);
        if (parsed.error?.code) code = parsed.error.code;
      } catch {
        /* не JSON — оставляем обрезанный текст */
      }
      const prefix = res.status === 413 ? 'RAG: превышен лимит хранилища' : `RAG: платформа вернула ${res.status}`;
      throw new RagError(redact(`${prefix}: ${message}`), res.status, code);
    }
    if (res.status === 204 || raw === '') return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      throw new RagError('RAG: платформа вернула не JSON', res.status, 'bad_response');
    }
  };

  /** Выполняет операцию на платформе; при Fallback — переключает прогон на локальный режим. */
  const run = async <T>(remote: () => Promise<T>, localOp: (b: RagBackend) => Promise<T>): Promise<T> => {
    if (!base) return localOp(useLocal('OFFICE_RAG_URL не задан'));
    if (local && warned) return localOp(local);
    try {
      return await remote();
    } catch (err) {
      if (err instanceof Fallback) return localOp(useLocal(err.message));
      throw err;
    }
  };

  const backend: RagBackend = {
    put: (docId, doc) =>
      run(
        async () => (await request('PUT', `/documents/${encodeURIComponent(docId)}`, doc)) as { docId: string; chunks: number },
        (b) => b.put(docId, doc),
      ),
    search: (query, opts) =>
      run(
        async () => {
          const out = await request('POST', '/search', { query, ...opts });
          if (!Array.isArray(out)) throw new RagError('RAG: платформа вернула неожиданный ответ поиска', 200, 'bad_response');
          return out as RagHit[];
        },
        (b) => b.search(query, opts),
      ),
    list: () =>
      run(
        async () => {
          const out = await request('GET', '/documents');
          if (!Array.isArray(out)) throw new RagError('RAG: платформа вернула неожиданный список документов', 200, 'bad_response');
          return out as RagDocument[];
        },
        (b) => b.list(),
      ),
    remove: (docId) =>
      run(
        async () => void (await request('DELETE', `/documents/${encodeURIComponent(docId)}`)),
        (b) => b.remove(docId),
      ),
    clear: () =>
      run(
        async () => void (await request('DELETE', '')),
        (b) => b.clear(),
      ),
  };

  return buildRag(() => backend, files, Boolean(base));
}
