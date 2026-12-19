import type { AgentContext } from '@office/agent-sdk';
import { createTavilyProvider } from '@office/agent-sdk/tavily';
import type { SearchProvider } from './types';

export interface ProvidersResult {
  providers: SearchProvider[];
  /** Замечания о подключении сервисов: идут в ограничения запуска (без значений ключей). */
  notes: string[];
  /** Значения полученных секретов — для санитизации вывода. */
  secretValues: string[];
}

const SECRET_KEYS = ['SEARCH_API_KEY', 'SEARCH_API_KEY_2'] as const;

/** Поисковый провайдер — Tavily (ключ формата tvly-…). Второй ключ позволяет распределять вопросы между двумя аккаунтами. */
export function providersFromSecrets(ctx: Pick<AgentContext, 'secrets'>): ProvidersResult {
  const providers: SearchProvider[] = [];
  const notes: string[] = [];
  const secretValues: string[] = [];

  SECRET_KEYS.forEach((key, index) => {
    let value: string;
    try {
      value = ctx.secrets.get(key).trim();
    } catch {
      if (index === 0) notes.push('Ключ поискового сервиса не задан: поиск не выполнялся.');
      return;
    }
    if (!value) {
      if (index === 0) notes.push('Ключ поискового сервиса не задан: поиск не выполнялся.');
      return;
    }
    secretValues.push(value);
    const number = providers.length + 1;
    if (value.startsWith('tvly-')) {
      providers.push(createTavilyProvider(value, `Сервис ${number} · Tavily`));
    } else {
      notes.push(`Ключ ${key}: формат не распознан (ожидается ключ Tavily «tvly-…»), сервис пропущен.`);
    }
  });

  if (providers.length === 0 && notes.length === 0) notes.push('Поисковые сервисы не подключены.');
  return { providers, notes, secretValues };
}
