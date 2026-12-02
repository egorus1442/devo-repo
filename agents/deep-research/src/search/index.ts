import type { AgentContext } from '@office/agent-sdk';
import { createSerperProvider } from './serper';
import { createTavilyProvider } from './tavily';
import type { SearchProvider } from './types';

export interface ProvidersResult {
  providers: SearchProvider[];
  /** Замечания о подключении сервисов: идут в ограничения запуска (без значений ключей). */
  notes: string[];
  /** Значения полученных секретов — для санитизации вывода. */
  secretValues: string[];
}

const SECRET_KEYS = ['SEARCH_API_KEY', 'SEARCH_API_KEY_2'] as const;

/** Сервис определяется по формату ключа: tvly-… → Tavily, 40 hex → Serper, BSA… → Brave (не поддерживается). */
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
    secretValues.push(value);
    const number = providers.length + 1;
    if (value.startsWith('tvly-')) {
      providers.push(createTavilyProvider(value, `Сервис ${number} · Tavily`));
    } else if (/^[a-f0-9]{40}$/i.test(value)) {
      providers.push(createSerperProvider(value, `Сервис ${number} · Serper`));
    } else if (/^BSA/.test(value)) {
      notes.push(`Ключ ${key}: Brave Search пока не поддерживается (нет клиента с подходящей лицензией), сервис пропущен.`);
    } else {
      notes.push(`Ключ ${key}: формат не распознан (ожидается Tavily «tvly-…» или Serper из 40 hex-символов), сервис пропущен.`);
    }
  });

  if (providers.length === 0 && notes.length === 0) notes.push('Поисковые сервисы не подключены.');
  return { providers, notes, secretValues };
}
