import { createHash } from 'node:crypto';
import {
  chunkRagText,
  RAG_MAX_DOC_BYTES,
  RAG_MAX_RUN_BYTES,
  RAG_MAX_RUN_CHUNKS,
  type RagChunkInput,
} from './ragChunker.js';
import type { RagDocument, RagHit } from './types.js';

/** Ошибка RAG: `status` — HTTP-статус платформы (0 — сеть/локальная проверка), `code` — код платформы или локальный. */
export class RagError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly code = 'rag_error',
  ) {
    super(message);
    this.name = 'RagError';
  }
}

export const RAG_DEFAULT_K = 6;
export const RAG_MAX_K = 20;

interface StoredDoc {
  docId: string;
  title: string;
  hash: string;
  bytes: number;
  createdAt: string;
  chunks: RagChunkInput[];
}

export interface RagStoreSnapshot {
  version: 1;
  docs: StoredDoc[];
}

/** Токены для BM25: нижний регистр, слова из букв и цифр (юникод, кириллица). */
export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Хранилище документов прогона в памяти: нарезка как на платформе, лимиты, идемпотентность по docId + sha256,
 * поиск BM25. Ядро локального запасного режима (с сохранением на диск через `onChange`) и мока в тестах.
 */
export class RagStore {
  private docs = new Map<string, StoredDoc>();

  constructor(
    snapshot?: RagStoreSnapshot,
    private readonly onChange?: (snapshot: RagStoreSnapshot) => void,
  ) {
    for (const d of snapshot?.docs ?? []) this.docs.set(d.docId, d);
  }

  private notify(): void {
    this.onChange?.({ version: 1, docs: [...this.docs.values()] });
  }

  put(docId: string, text: string, title: string, meta?: Record<string, unknown>): { docId: string; chunks: number } {
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > RAG_MAX_DOC_BYTES) {
      throw new RagError(`Документ «${docId}» слишком большой: лимит ${RAG_MAX_DOC_BYTES / 1024 / 1024} МБ текста`, 413, 'payload_too_large');
    }
    const hash = createHash('sha256').update(text).digest('hex');
    const existing = this.docs.get(docId);
    if (existing && existing.hash === hash) return { docId, chunks: existing.chunks.length };

    const chunks = chunkRagText(text, meta);
    if (chunks.length === 0) throw new RagError(`В документе «${docId}» нет текста`, 400, 'bad_request');

    let totalBytes = bytes;
    let totalChunks = chunks.length;
    for (const d of this.docs.values()) {
      if (d.docId === docId) continue;
      totalBytes += d.bytes;
      totalChunks += d.chunks.length;
    }
    if (totalBytes > RAG_MAX_RUN_BYTES) {
      throw new RagError(`Хранилище прогона переполнено: лимит ${RAG_MAX_RUN_BYTES / 1024 / 1024} МБ текста`, 413, 'payload_too_large');
    }
    if (totalChunks > RAG_MAX_RUN_CHUNKS) {
      throw new RagError(`Хранилище прогона переполнено: лимит ${RAG_MAX_RUN_CHUNKS} фрагментов`, 413, 'payload_too_large');
    }

    this.docs.set(docId, {
      docId,
      title,
      hash,
      bytes,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      chunks,
    });
    this.notify();
    return { docId, chunks: chunks.length };
  }

  list(): RagDocument[] {
    return [...this.docs.values()].map((d) => ({
      docId: d.docId,
      title: d.title,
      chunks: d.chunks.length,
      createdAt: d.createdAt,
    }));
  }

  remove(docId: string): void {
    if (this.docs.delete(docId)) this.notify();
  }

  clear(): void {
    if (this.docs.size === 0) return;
    this.docs.clear();
    this.notify();
  }

  /** BM25 (k1 = 1.5, b = 0.75) по фрагментам; в выдаче только фрагменты с совпадением слов. Порядок детерминирован. */
  search(query: string, opts: { k?: number; docIds?: string[] } = {}): RagHit[] {
    const k = Math.max(1, Math.min(RAG_MAX_K, Math.floor(opts.k ?? RAG_DEFAULT_K)));
    const queryTerms = [...new Set(tokenize(query))];
    if (queryTerms.length === 0) return [];
    const filter = opts.docIds ? new Set(opts.docIds) : null;

    const entries: Array<{ doc: StoredDoc; chunk: RagChunkInput; tf: Map<string, number>; len: number }> = [];
    for (const doc of this.docs.values()) {
      if (filter && !filter.has(doc.docId)) continue;
      for (const chunk of doc.chunks) {
        const tokens = tokenize(chunk.text);
        const tf = new Map<string, number>();
        for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
        entries.push({ doc, chunk, tf, len: tokens.length });
      }
    }
    if (entries.length === 0) return [];

    const n = entries.length;
    const avgLen = entries.reduce((s, e) => s + e.len, 0) / n || 1;
    const idf = new Map<string, number>();
    for (const term of queryTerms) {
      const df = entries.reduce((s, e) => s + (e.tf.has(term) ? 1 : 0), 0);
      idf.set(term, Math.log(1 + (n - df + 0.5) / (df + 0.5)));
    }

    const k1 = 1.5;
    const b = 0.75;
    const hits: RagHit[] = [];
    for (const e of entries) {
      let score = 0;
      for (const term of queryTerms) {
        const f = e.tf.get(term);
        if (!f) continue;
        score += idf.get(term)! * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * e.len) / avgLen)));
      }
      if (score > 0) {
        hits.push({
          docId: e.doc.docId,
          title: e.doc.title,
          chunkIndex: e.chunk.chunkIndex,
          text: e.chunk.text,
          meta: e.chunk.meta,
          score,
        });
      }
    }
    hits.sort((a, c) => c.score - a.score || (a.docId < c.docId ? -1 : a.docId > c.docId ? 1 : 0) || a.chunkIndex - c.chunkIndex);
    return hits.slice(0, k);
  }
}
