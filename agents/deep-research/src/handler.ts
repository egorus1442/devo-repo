import { defineAgent, type AgentContext } from '@office/agent-sdk';
import { realSleep, runResearch } from './research';
import { providersFromSecrets } from './search';

export interface HandlerInput {
  topic: string;
  attachments?: string[] | string;
  depth?: string;
  languages?: string;
}

/** Тонкий вход: собирает реальные зависимости (поисковые сервисы Tavily из секретов, LLM, время) и запускает исследование. */
export async function handler(input: HandlerInput, ctx: AgentContext) {
  const { providers, notes, secretValues } = providersFromSecrets(ctx);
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
