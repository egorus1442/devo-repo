/**
 * Бюджет времени активной работы запуска.
 * Сервер SDK ограничивает активное время прогона `limits.runTimeoutSec` (7200 с = 2 часа)
 * и ставит таймер на паузу во время ожидания ответов человека (`needs_input`).
 * Оставляем запас 120 с на сборку и запись PDF.
 */
export const RUN_BUDGET_MS = 7_080_000;
export const SECRETARY_LIMIT_MS = 60_000;
export const PLAN_LIMIT_MS = 75_000;
/** После этой отметки вопросы первого раунда не отправляются: остаётся время на добор по пробелам. */
export const ROUND1_STOP_MS = 420_000;
/** До этой отметки ждём извлечение фактов первого раунда перед поиском пробелов. */
export const ROUND1_SETTLE_MS = 470_000;
/** Добор по пробелам не начинается позже этой отметки. */
export const FOLLOWUP_START_MS = 500_000;
export const FOLLOWUP_LIMIT_MS = 60_000;
/** После этой отметки новые поисковые вопросы не отправляются. */
export const SEARCH_STOP_MS = 600_000;
export const READ_CALL_LIMIT_MS = 25_000;
/** До этой отметки ждём незавершённое извлечение фактов. */
export const EXTRACT_DEADLINE_MS = 630_000;
/** Запас на рендер файлов после сведения. */
export const SYNTH_RESERVE_MS = 20_000;
export const SYNTH_MAX_MS = 300_000;
export const EXTRACT_CALL_LIMIT_MS = 25_000;

export interface Budget {
  /** Миллисекунд активной работы (без учёта ожидания ответа человека в `needs_input`). */
  elapsed(): number;
  /** Сколько осталось до RUN_BUDGET_MS. */
  remaining(): number;
  /** Приостанавливает отсчёт бюджета на время ожидания пользователя. */
  pause(): void;
  /** Возобновляет отсчёт бюджета после получения ответа пользователя. */
  resume(): void;
  /** Сигнал отмены: срабатывает по сигналу запуска или через `ms` (но не позже конца бюджета). */
  signalFor(ms: number): AbortSignal;
}

export function createBudget(now: () => number, runSignal: AbortSignal, budgetMs: number = RUN_BUDGET_MS): Budget {
  const start = now();
  let pausedMs = 0;
  let pausedAt: number | null = null;

  const elapsed = () => {
    const current = now();
    const activePause = pausedAt !== null ? Math.max(0, current - pausedAt) : 0;
    return Math.max(0, current - start - pausedMs - activePause);
  };
  const remaining = () => budgetMs - elapsed();

  return {
    elapsed,
    remaining,
    pause() {
      if (pausedAt === null) pausedAt = now();
    },
    resume() {
      if (pausedAt !== null) {
        pausedMs += Math.max(0, now() - pausedAt);
        pausedAt = null;
      }
    },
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
