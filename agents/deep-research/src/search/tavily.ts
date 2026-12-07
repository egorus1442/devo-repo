import { tavily } from '@tavily/core';
import { abortable, type PageText, type ReadOptions, type SearchHit, type SearchOptions, type SearchProvider } from './types';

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
