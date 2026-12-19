import { defineAgent, type AgentContext } from '@office/agent-sdk';
import { realSleep, runResearch } from './research';
import { providersFromSecrets } from './search';

import type { SearchProvider } from './search/types';

function platformProvider(web: AgentContext['web']): SearchProvider {
  return {
    id: 'tavily',
    label: 'Devo · Tavily',
    search: (query, opts) =>
      web.search(
        {
          query,
          limit: opts.maxResults,
          category: opts.group === 'news' ? 'news' : 'general',
          includeDomains: opts.includeDomains,
          excludeDomains: opts.excludeDomains,
          period: opts.recency,
          exactMatch: opts.exactMatch,
        },
        opts.signal,
      ),
    read: (urls, opts) => web.extract({ urls, query: opts.query }, opts.signal),
  };
}
export interface HandlerInput {
  topic: string;
  attachments?: string[] | string;
  depth?: string;
  languages?: string;
}

/** Тонкий вход: собирает реальные зависимости (поисковые сервисы Tavily из секретов, LLM, время) и запускает исследование. */
export async function handler(input: HandlerInput, ctx: AgentContext) {
  const { providers, notes, secretValues } = (await ctx.web.available())
    ? { providers: [platformProvider(ctx.web)], notes: [], secretValues: [] }
    : providersFromSecrets(ctx);
  return runResearch(input, ctx, {
    providers,
    providerNotes: notes,
    secretValues,
    llm: ctx.llm,
    rng: Math.random,
    sleep: realSleep,
    now: Date.now,
  });
}

export default defineAgent(handler);
