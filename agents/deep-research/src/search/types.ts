import type { GroupId, Recency } from '../types';

export interface SearchOptions {
  lang: string;
  group: GroupId;
  /** Искать только на этих доменах (пусто — обычный интернет). */
  includeDomains: string[];
  /** Платные и логин-сайты: исключаются из выдачи. */
  excludeDomains: string[];
  maxResults: number;
  /** Только материалы за последний период. */
  recency?: Recency;
  /** Только результаты с точным совпадением фраз в кавычках. */
  exactMatch?: boolean;
  signal: AbortSignal;
}

export interface SearchHit {
  url: string;
  title: string;
  snippet: string;
  date?: string;
}

export interface ReadOptions {
  /** Вопрос, под который отбираются фрагменты страницы (тот же, что ушёл в поиск). */
  query: string;
  signal: AbortSignal;
}

export interface PageText {
  url: string;
  /** Относящиеся к вопросу фрагменты текста страницы. */
  text: string;
}

export interface SearchProvider {
  readonly id: 'tavily';
  /** Название для журнала: «Сервис 1 · Tavily». */
  readonly label: string;
  search(query: string, opts: SearchOptions): Promise<SearchHit[]>;
  /** Читает страницы и возвращает фрагменты, относящиеся к вопросу; недоступные страницы пропускаются. */
  read?(urls: string[], opts: ReadOptions): Promise<PageText[]>;
}

/** Ошибка поиска с короткой причиной без деталей запроса и заголовков (в них может быть ключ). */
export class SearchError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'SearchError';
  }
}

/** Короткая причина сбоя: только статус или тип ошибки, никогда не объект ошибки целиком. */
export function describeError(err: unknown): string {
  if (err instanceof SearchError) return err.message;
  const e = err as { name?: string; status?: unknown; code?: unknown; response?: { status?: unknown } } | null;
  const status = typeof e?.status === 'number' ? e.status : typeof e?.response?.status === 'number' ? e.response.status : null;
  if (status === 401 || status === 403) return `отказ в доступе (HTTP ${status}): проверьте ключ`;
  if (status === 429 || status === 432 || status === 433) return `лимит запросов исчерпан (HTTP ${status})`;
  if (status !== null) return `ошибка сервиса (HTTP ${status})`;
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError' || e?.code === 'ECONNABORTED') return 'таймаут ответа';
  if (typeof e?.code === 'string') return `сеть недоступна (${e.code})`;
  return 'ошибка сервиса';
}

/** Прерывает ожидание промиса по сигналу (клиенты поиска не принимают AbortSignal). */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(new SearchError('таймаут ответа'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new SearchError('таймаут ответа'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}
