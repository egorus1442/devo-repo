import { tavily } from '@tavily/core';
import { abortable, type SearchHit, type SearchOptions, type SearchProvider } from './types';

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
  };
}
