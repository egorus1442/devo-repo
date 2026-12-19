import { toolClient } from './toolClient.js';
import type { AgentFiles, AgentLlm, AgentTools } from './types.js';
import { createPdf } from './documents/pdf.js';
import { renderDocument, type DocumentSpec } from './documents/document.js';
import { calculate, CalculationError, type Calculation } from './compute.js';
import type { Transcript, Segment } from './speech/types.js';

interface Search {
  query: string;
  limit?: number;
  category?: 'news' | 'general';
  period?: 'day' | 'week' | 'month' | 'year';
  includeDomains?: string[];
  excludeDomains?: string[];
  exactMatch?: boolean;
}
interface Hit {
  url: string;
  title: string;
  snippet: string;
  date?: string;
}
interface OcrOptions {
  dpi?: 150 | 200 | 300;
  concurrency?: number;
  retries?: number;
  format?: 'text' | 'markdown' | 'json';
  tables?: boolean;
  cache?: boolean;
}
interface OcrResult {
  text: string;
  pages: { page: number; text: string; error?: string }[];
  failedPages: number[];
  cost: number | null;
  durationMs: number;
}
// Только данные самого расчёта. Строки таблиц и диагностический вывод Python в журнал не передаём.
function traceCalculation(input: Calculation, result: unknown, redact: (text: string) => string) {
  const { task, parameters = {}, tableAttachment } = input;
  const details = { task, parameters, tableAttachment, ...(result as object) };
  const raw = JSON.stringify(details, (key, value) => {
    if (/(?:password|secret|authorization|token|api[_-]?key|пароль)/i.test(key)) return '[скрыто]';
    return typeof value === 'string' ? redact(value) : value;
  });
  if (Buffer.byteLength(raw) > 512 * 1024) return { task: redact(task).slice(0, 2000), omitted: true };
  return JSON.parse(redact(raw));
}

export function createCapabilities(
  env: NodeJS.ProcessEnv,
  runId: string,
  signal: AbortSignal,
  files: AgentFiles,
  llm: AgentLlm,
  tools: AgentTools,
  heartbeat?: () => void,
  redact: (text: string) => string = (text) => text,
) {
  const { call, enabled } = toolClient(env, runId, signal, heartbeat);
  async function measure<T>(id: string, fn: () => Promise<T>, calculation?: Calculation) {
    const start = Date.now();
    let ok = false;
    let details: unknown;
    try {
      const result = await fn();
      ok = true;
      details = result;
      return result;
    } catch (error) {
      if (error instanceof CalculationError) details = error.script;
      throw error;
    } finally {
      if (enabled) {
        const metric = { id, ms: Date.now() - start, ok };
        if (calculation) {
          // Дожидаемся отправки до завершения прогона. Недоступность журнала не меняет результат.
          try {
            const trace = traceCalculation(calculation, details, redact);
            await call('metrics', { ...metric, calculation: trace }, AbortSignal.timeout(3000));
          } catch {
            // Отдельно повторно метрику не посылаем, чтобы не задвоить завершённый вызов.
          }
        } else {
          void call('metrics', metric, AbortSignal.timeout(3000)).catch(() => {});
        }
      }
    }
  }
  const readText = files.readText;
  files.renderPdf = (definition) => measure('documents.pdf', () => createPdf(definition));
  const writeDocx = files.writeDocx;

  files.readText = (name) => measure('documents.read', () => readText(name));
  files.writeDocx = (name, text) => measure('documents.docx', () => writeDocx(name, text));

  return {
    embeddings: { embed: (texts: string[]) => call<number[][]>('embeddings', { texts }) },
    documents: {
      read: files.readText,
      pdf: (spec: DocumentSpec | string) => measure('documents.pdf', () => renderDocument('pdf', spec, files.read)),
      docx: (spec: DocumentSpec | string) => measure('documents.docx', () => renderDocument('docx', spec, files.read)),
      async ocr(file: string, options: OcrOptions = {}) {
        return call<OcrResult>(
          'ocr?' + new URLSearchParams(Object.entries(options).map(([k, v]) => [k, String(v)] as [string, string])),
          await files.read(file),
        );
      },
    },
    compute: {
      calculate: (
        input: Calculation,
        options: { llm?: AgentLlm; signal?: AbortSignal; maxTokens?: number | null; requireComplete?: boolean } = {},
      ) => measure('compute', () => calculate(input, {
        maxTokens: options.maxTokens,
        requireComplete: options.requireComplete,
        llm: options.llm ?? llm,
        signal: options.signal ?? signal,
        files,
        tools,
      }), input),
    },
    audio: {
      enabled,
      async transcribe(
        file: string | Buffer,
        options: {
          diarization?: boolean;
          pcm?: boolean;
          onProgress?: (fraction: number) => void;
          signal?: AbortSignal;
        } = {},
      ) {
        const query = new URLSearchParams({ diarization: String(!!options.diarization), pcm: String(!!options.pcm) });
        return call<Transcript & { segments: Segment[] }>(
          'audio?' + query,
          typeof file === 'string' ? await files.read(file) : file,
          options.signal ?? signal,
          options.onProgress,
        );
      },
    },
    web: {
      available: async () =>
        enabled &&
        (await call<boolean>('web/available', {}, AbortSignal.any([signal, AbortSignal.timeout(3000)])).catch(() => false)),
      search: (options: Search, abort?: AbortSignal) => call<Hit[]>('web/search', options, abort),
      extract: (options: { urls: string[]; query: string }, abort?: AbortSignal) =>
        call<{ url: string; text: string }[]>('web/extract', options, abort),
    },
  };
}
