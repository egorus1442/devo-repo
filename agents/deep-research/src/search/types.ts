import { SearchError } from '@office/agent-sdk/tavily';
export { SearchError } from '@office/agent-sdk/tavily';
export type { SearchOptions,SearchHit,ReadOptions,PageText,SearchProvider } from '@office/agent-sdk/tavily';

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
