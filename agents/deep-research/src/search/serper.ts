import { Serper } from 'serper';
import { abortable, SearchError, type SearchHit, type SearchOptions, type SearchProvider } from './types';

/** Страна выдачи по языку вопроса; для остальных языков — без привязки к стране. */
const COUNTRY_BY_LANG: Record<string, string> = { uk: 'ua', pl: 'pl', de: 'de', fr: 'fr', it: 'it', es: 'es', cs: 'cz', lt: 'lt', lv: 'lv', et: 'ee', fi: 'fi', sv: 'se', tr: 'tr' };

const MAX_SITES = 6;

export function createSerperProvider(apiKey: string, label: string): SearchProvider {
  const client = new Serper({ apiKey, timeout: 15_000, cache: false });
  return {
    id: 'serper',
    label,
    async search(query: string, opts: SearchOptions): Promise<SearchHit[]> {
      const sites = opts.includeDomains.slice(0, MAX_SITES).map((d) => `site:${d}`);
      const q = sites.length > 0 ? `${query} (${sites.join(' OR ')})` : query;
      // Клиент передаёт тело как есть: ключи gl/hl/num — параметры API Serper.
      const request = { q, num: opts.maxResults, hl: opts.lang, ...(COUNTRY_BY_LANG[opts.lang] ? { gl: COUNTRY_BY_LANG[opts.lang] } : {}), autocorrect: false };
      const response = await abortable(client.search(request as unknown as { q: string }), opts.signal);
      if (!Array.isArray(response.organic)) {
        // Serper при ошибке отвечает JSON без organic; детали (message) в журнал не пишем.
        throw new SearchError('сервис вернул ответ без результатов');
      }
      return response.organic.map((r) => ({ url: r.link, title: r.title ?? '', snippet: r.snippet ?? '', date: r.date }));
    },
  };
}
