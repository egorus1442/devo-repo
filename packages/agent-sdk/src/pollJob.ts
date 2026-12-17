import type { PollJobOptions } from './types.js';

const DEFAULT_INTERVAL_MS = 3_000;
const MIN_INTERVAL_MS = 20;
const DEFAULT_TIMEOUT_MS = 3_600_000;
const MAX_TIMEOUT_MS = 14_400_000;
const DEFAULT_CHECK_TIMEOUT_MS = 30_000;

export class PollJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PollJobError';
  }
}

export class PollJobTimeoutError extends PollJobError {
  constructor(message: string) {
    super(message);
    this.name = 'PollJobTimeoutError';
  }
}

function sleepWithSignal(ms: number, signal: AbortSignal, redact: (s: string) => string): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new PollJobError(redact('Опрос задачи прерван по сигналу отмены')));
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new PollJobError(redact('Опрос задачи прерван по сигналу отмены')));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function createPollJob(params: {
  signal: AbortSignal;
  redact: (text: string) => string;
  onHeartbeat?: () => void;
}) {
  const { signal: runSignal, redact, onHeartbeat } = params;

  return async function pollJob<T = unknown>(opts: PollJobOptions<T>): Promise<T> {
    const intervalMs = Math.max(MIN_INTERVAL_MS, Math.round(opts.intervalMs ?? DEFAULT_INTERVAL_MS));
    const timeoutMs = Math.max(50, Math.min(MAX_TIMEOUT_MS, Math.round(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)));
    const checkTimeoutMs = Math.max(20, Math.round(opts.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS));
    const baseSignal = opts.signal ? AbortSignal.any([runSignal, opts.signal]) : runSignal;

    if (baseSignal.aborted) {
      throw new PollJobError(redact('Опрос задачи прерван: прогон уже остановлен'));
    }

    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    onHeartbeat?.();

    const runStep = async <R>(stepName: string, fn: (sig: AbortSignal) => Promise<R>): Promise<R> => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new PollJobTimeoutError(redact(`Превышено время ожидания задачи (${timeoutMs} мс)`));
      }
      const stepLimit = Math.max(10, Math.min(checkTimeoutMs, remaining));
      const stepTimeout = AbortSignal.timeout(stepLimit);
      const stepSignal = AbortSignal.any([baseSignal, stepTimeout]);
      let onAbort: (() => void) | undefined;
      try {
        return await Promise.race([
          fn(stepSignal),
          new Promise<never>((_, reject) => {
            onAbort = () => reject(stepSignal.reason ?? new Error('aborted'));
            if (stepSignal.aborted) onAbort();
            else stepSignal.addEventListener('abort', onAbort, { once: true });
          }),
        ]);
      } catch (err) {
        if (baseSignal.aborted) {
          throw new PollJobError(redact('Опрос задачи прерван по сигналу отмены'));
        }
        if (Date.now() >= deadline) {
          throw new PollJobTimeoutError(redact(`Превышено время ожидания задачи (${timeoutMs} мс)`));
        }
        if (stepTimeout.aborted) {
          throw new PollJobTimeoutError(redact(`Шаг ${stepName} превысил таймаут (${stepLimit} мс)`));
        }
        if (err instanceof PollJobError) throw err;
        const raw = err instanceof Error ? err.message : String(err);
        throw new PollJobError(redact(`Ошибка при выполнении ${stepName}: ${raw}`));
      } finally {
        if (onAbort) stepSignal.removeEventListener('abort', onAbort);
      }
    };

    const rawId = opts.start ? await runStep('start', (sig) => opts.start!(sig)) : 'job';
    const jobId = String(rawId || 'job');
    onHeartbeat?.();

    for (let attempt = 1; ; attempt += 1) {
      const state = await runStep('check', (sig) => opts.check(jobId, sig, attempt));
      onHeartbeat?.();
      if (state.status === 'done') return state.result;
      if (state.status === 'failed') {
        throw new PollJobError(redact(`Задача ${jobId} завершилась ошибкой: ${state.error}`));
      }
      opts.onProgress?.({
        jobId,
        attempt,
        elapsedMs: Math.max(0, Date.now() - startedAt),
        progressPercent: state.progressPercent,
        message: state.message !== undefined ? redact(state.message) : undefined,
      });
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new PollJobTimeoutError(redact(`Задача ${jobId} не завершилась за ${timeoutMs} мс`));
      }
      await sleepWithSignal(Math.min(intervalMs, left), baseSignal, redact);
    }
  };
}
