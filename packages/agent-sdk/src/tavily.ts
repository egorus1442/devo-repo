import { tavily } from '@tavily/core';
export interface SearchOptions {
  lang: string;
  group: string;
  /** Искать только на этих доменах (пусто — обычный интернет). */
  includeDomains: string[];
  /** Платные и логин-сайты: исключаются из выдачи. */
  excludeDomains: string[];
  maxResults: number;
  /** Только материалы за последний период. */
  recency?: 'day'|'week'|'month'|'year';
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


/** Сколько релевантных фрагментов страницы (по ~500 символов) брать при чтении. */
const CHUNKS_PER_PAGE = 4;

export function createTavilyProvider(apiKey: string, label: string): SearchProvider {
  const client = tavily({ apiKey });
  return {
    id: 'tavily',
    label,
    async search(query: string, opts: SearchOptions): Promise<SearchHit[]> {
      const response = await abortable(
        client.search(query, {
          searchDepth: 'basic',
          maxResults: opts.maxResults,
          topic: opts.group === 'news' ? 'news' : 'general',
          ...(opts.includeDomains.length > 0
            ? { includeDomains: opts.includeDomains }
            : { excludeDomains: opts.excludeDomains }),
          ...(opts.recency ? { timeRange: opts.recency } : {}),
          ...(opts.exactMatch ? { exactMatch: true } : {}),
          timeout: 15,
        }),
        opts.signal,
      );
      return (response.results ?? []).map((r) => ({
        url: r.url,
        title: r.title ?? '',
        snippet: r.content ?? '',
        date: r.publishedDate || undefined,
      }));
    },
    async read(urls: string[], opts: ReadOptions): Promise<PageText[]> {
      if (urls.length === 0) return [];
      const response = await abortable(
        client.extract(urls, {
          extractDepth: 'basic',
          format: 'text',
          query: opts.query,
          chunksPerSource: CHUNKS_PER_PAGE,
          timeout: 20,
        }),
        opts.signal,
      );
      return (response.results ?? [])
        .filter((r) => typeof r.rawContent === 'string' && r.rawContent.trim().length > 0)
        .map((r) => ({ url: r.url, text: r.rawContent }));
    },
  };
}
