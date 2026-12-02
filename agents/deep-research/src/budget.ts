/**
 * Бюджет времени запуска. Сервер SDK убивает прогон на 300 с и помечает его failed,
 * поэтому укладываемся в 270 с и оставляем запас на рендер и запись файлов.
 */
export const RUN_BUDGET_MS = 270_000;
export const PLAN_LIMIT_MS = 70_000;
/** После этой отметки новые поисковые вопросы не отправляются. */
export const SEARCH_STOP_MS = 175_000;
/** До этой отметки ждём незавершённое извлечение фактов. */
export const EXTRACT_DEADLINE_MS = 185_000;
/** Запас на рендер файлов после сведения. */
export const SYNTH_RESERVE_MS = 12_000;
export const SYNTH_MAX_MS = 140_000;
export const EXTRACT_CALL_LIMIT_MS = 25_000;

export interface Budget {
  /** Миллисекунд с начала запуска. */
  elapsed(): number;
  /** Сколько осталось до RUN_BUDGET_MS. */
  remaining(): number;
  /** Сигнал отмены: срабатывает по сигналу запуска или через `ms` (но не позже конца бюджета). */
  signalFor(ms: number): AbortSignal;
}

export function createBudget(now: () => number, runSignal: AbortSignal): Budget {
  const start = now();
  const elapsed = () => now() - start;
  const remaining = () => RUN_BUDGET_MS - elapsed();
  return {
    elapsed,
    remaining,
    signalFor(ms) {
      const limit = Math.max(1, Math.min(ms, remaining()));
      return AbortSignal.any([runSignal, AbortSignal.timeout(limit)]);
    },
  };
}

/** «3 мин 40 с». */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return min > 0 ? `${min} мин ${sec} с` : `${sec} с`;
}
