import type {
  AgentManifest,
  AgentQuestion,
  AgentTools,
  AskQuestionInput,
  ToolFetchOptions,
  ToolFetchResponse,
} from './types.js';
import { createRunPython } from './python.js';
import { createPollJob } from './pollJob.js';

export const DEFAULT_TOOL_FETCH_TIMEOUT_MS = 30_000;
const MAX_TOOL_FETCH_TIMEOUT_MS = 300_000;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SENSITIVE_CROSS_ORIGIN_HEADERS = ['authorization', 'cookie', 'proxy-authorization', 'x-api-key'];

export class ToolFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolFetchError';
  }
}

interface ParsedHostRule {
  host: string;
  port: string | null;
}

function splitHostAndPort(raw: string): ParsedHostRule | null {
  if (!raw || raw !== raw.trim()) return null;
  if (/[\s/?#@\\]/.test(raw) || raw.includes('://')) return null;

  const lower = raw.toLowerCase();
  if (lower.startsWith('[')) {
    const closeIdx = lower.indexOf(']');
    if (closeIdx <= 1) return null;
    const host = lower.slice(0, closeIdx + 1);
    const rest = lower.slice(closeIdx + 1);
    if (!/^[0-9a-f:]+$/.test(host.slice(1, -1))) return null;
    if (rest === '') return { host, port: null };
    if (!/^:\d{1,5}$/.test(rest)) return null;
    const portNum = Number(rest.slice(1));
    if (portNum < 1 || portNum > 65_535) return null;
    return { host, port: String(portNum) };
  }

  const firstColon = lower.indexOf(':');
  const lastColon = lower.lastIndexOf(':');
  if (firstColon !== -1 && firstColon !== lastColon) return null;

  let host = lower;
  let port: string | null = null;
  if (firstColon !== -1) {
    host = lower.slice(0, firstColon);
    const portPart = lower.slice(firstColon + 1);
    if (!/^\d{1,5}$/.test(portPart)) return null;
    const portNum = Number(portPart);
    if (portNum < 1 || portNum > 65_535) return null;
    port = String(portNum);
  }

  if (host.startsWith('*.')) {
    const domain = host.slice(2);
    // Требуем минимум два сегмента после `*.` (например, `*.open-meteo.com`, но не `*` и не `*.com`).
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(domain)) {
      return null;
    }
    return { host, port };
  }

  if (host.includes('*')) return null;
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(host)) {
    return null;
  }
  return { host, port };
}

/** Проверяет корректность записи в `allowedHosts` / `tools.allowedHosts` манифеста. */
export function validateAllowedHostPattern(pattern: string): string | null {
  if (!pattern || pattern !== pattern.trim()) {
    return `пустой или содержащий пробелы шаблон хоста «${pattern}»`;
  }
  if (pattern.includes('://') || /[/?#@]/.test(pattern)) {
    return `укажите хост без протокола и пути («${pattern}»), например api.open-meteo.com`;
  }
  if (!splitHostAndPort(pattern)) {
    return `недопустимый шаблон хоста «${pattern}»`;
  }
  return null;
}

/** Собирает объединённый белый список хостов из `manifest.allowedHosts` и `manifest.tools?.allowedHosts`. */
export function collectAllowedHosts(manifest: Pick<AgentManifest, 'allowedHosts' | 'tools'>): string[] {
  return [...new Set([...(manifest.allowedHosts ?? []), ...(manifest.tools?.allowedHosts ?? [])])];
}

export function isUrlHostAllowed(url: URL, allowedHosts: readonly string[]): boolean {
  const hostname = url.hostname.toLowerCase();
  const effectivePort = url.port || (url.protocol === 'https:' ? '443' : '80');

  for (const raw of allowedHosts) {
    const rule = splitHostAndPort(raw);
    if (!rule) continue;
    if (rule.port !== null && rule.port !== effectivePort) continue;

    if (rule.host.startsWith('*.')) {
      const suffix = rule.host.slice(1); // '.example.com'
      if (hostname.endsWith(suffix) && hostname.length > suffix.length) return true;
    } else if (hostname === rule.host) {
      return true;
    }
  }
  return false;
}

function safeDisplayUrl(url: URL): string {
  return `${url.protocol}//${url.host}${url.pathname}`;
}

export function normalizeQuestions(items: AskQuestionInput[]): AgentQuestion[] {
  const usedIds = new Set<string>();
  const normalized: AgentQuestion[] = [];

  items.forEach((item, index) => {
    const raw = typeof item === 'string' ? { question: item } : item;
    const questionText = String(raw.question ?? ('text' in raw ? raw.text : '') ?? '').trim();
    if (!questionText) return;

    const baseId = String(raw.id ?? '').trim() || `q${index + 1}`;
    let id = baseId;
    for (let n = 2; usedIds.has(id); n++) id = `${baseId}_${n}`;
    usedIds.add(id);

    const entry: AgentQuestion = { id, question: questionText };
    if (raw.hint?.trim()) entry.hint = raw.hint.trim();
    if (Array.isArray(raw.options) && raw.options.length > 0) {
      entry.options = raw.options.map((o) => String(o)).filter((o) => o.trim() !== '');
    }
    if (raw.required) entry.required = true;
    if (raw.placeholder?.trim()) entry.placeholder = raw.placeholder.trim();
    normalized.push(entry);
  });

  return normalized;
}

export function createTools(params: {
  manifest: AgentManifest;
  signal: AbortSignal;
  redact: (text: string) => string;
  onHeartbeat?: () => void;
}): AgentTools {
  const { manifest, signal: runSignal, redact, onHeartbeat } = params;
  const allowedHosts = collectAllowedHosts(manifest);
  const defaultTimeoutMs = manifest.tools?.fetchTimeoutMs ?? DEFAULT_TOOL_FETCH_TIMEOUT_MS;

  const assertTargetUrl = (rawUrl: string | URL, base?: URL): URL => {
    let parsed: URL;
    try {
      parsed = rawUrl instanceof URL ? new URL(rawUrl.toString()) : new URL(rawUrl, base);
    } catch {
      throw new ToolFetchError(redact(`Некорректный URL в ctx.tools.fetch: ${String(rawUrl)}`));
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ToolFetchError(
        redact(`Протокол «${parsed.protocol}» запрещён в ctx.tools.fetch (разрешены только http: и https:)`),
      );
    }
    if (parsed.username || parsed.password) {
      throw new ToolFetchError('Передача логина или пароля в URL запрещена в ctx.tools.fetch');
    }
    if (!isUrlHostAllowed(parsed, allowedHosts)) {
      throw new ToolFetchError(
        redact(
          `Доступ к хосту «${parsed.host}» запрещён: добавьте его в allowedHosts манифеста agent.json`,
        ),
      );
    }
    return parsed;
  };

  return {
    runPython: createRunPython({ signal: runSignal, redact }),
    pollJob: createPollJob({ signal: runSignal, redact, onHeartbeat }),
    async fetch(url: string | URL, opts: ToolFetchOptions = {}): Promise<ToolFetchResponse> {
      let currentUrl = assertTargetUrl(url);
      if (runSignal.aborted) {
        throw new ToolFetchError('Запрос прерван: прогон уже остановлен по таймауту');
      }

      const rawTimeout = opts.timeoutMs ?? defaultTimeoutMs;
      const timeoutMs = Math.max(50, Math.min(MAX_TOOL_FETCH_TIMEOUT_MS, Math.round(rawTimeout)));
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const signals: AbortSignal[] = [runSignal, timeoutSignal];
      if (opts.signal) signals.push(opts.signal);
      const combinedSignal = AbortSignal.any(signals);

      let method = (opts.method ?? 'GET').toUpperCase();
      const headers = new Headers(opts.headers);
      let body: string | Uint8Array | undefined =
        opts.body === undefined
          ? undefined
          : typeof opts.body === 'string'
            ? opts.body
            : new Uint8Array(opts.body);

      let res: Response | null = null;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        try {
          res = await fetch(currentUrl, {
            method,
            headers,
            body,
            redirect: 'manual',
            signal: combinedSignal,
          });
        } catch (err) {
          if (runSignal.aborted) {
            throw new ToolFetchError('Запрос прерван: превышено время прогона');
          }
          if (timeoutSignal.aborted) {
            throw new ToolFetchError(
              redact(`Запрос к ${safeDisplayUrl(currentUrl)} превысил таймаут (${timeoutMs} мс)`),
            );
          }
          const rawMsg = err instanceof Error ? err.message : String(err);
          throw new ToolFetchError(redact(`Ошибка запроса к ${safeDisplayUrl(currentUrl)}: ${rawMsg}`));
        }

        if (!REDIRECT_STATUSES.has(res.status)) break;
        const location = res.headers.get('location');
        if (!location) break;
        if (hop === MAX_REDIRECTS) {
          throw new ToolFetchError(
            redact(`Слишком много перенаправлений при обращении к ${safeDisplayUrl(currentUrl)}`),
          );
        }

        const nextUrl = assertTargetUrl(location, currentUrl);
        if (nextUrl.origin !== currentUrl.origin) {
          for (const h of SENSITIVE_CROSS_ORIGIN_HEADERS) headers.delete(h);
        }
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
          method = 'GET';
          body = undefined;
          headers.delete('content-length');
          headers.delete('content-type');
        }
        currentUrl = nextUrl;
      }

      const finalResponse = res!;
      const finalDisplayUrl = safeDisplayUrl(currentUrl);
      const wrapRead = async <T>(fn: () => Promise<T>): Promise<T> => {
        try {
          return await fn();
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err);
          throw new ToolFetchError(redact(`Ошибка чтения ответа от ${finalDisplayUrl}: ${rawMsg}`));
        }
      };

      return {
        ok: finalResponse.ok,
        status: finalResponse.status,
        statusText: finalResponse.statusText,
        url: finalDisplayUrl,
        headers: finalResponse.headers,
        text: () => wrapRead(() => finalResponse.text()),
        json: <T = unknown>() =>
          wrapRead(async () => {
            const raw = await finalResponse.text();
            return JSON.parse(raw) as T;
          }),
        arrayBuffer: () => wrapRead(() => finalResponse.arrayBuffer()),
      };
    },
  };
}
