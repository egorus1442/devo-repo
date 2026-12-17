/** Настройки модуля «Рефлексия»: волны цикла расследования и пороги гейта. */
export interface ReflectionConfig {
  /** Сколько волн «вызов модулей → рефлексия» допускается за прогон. */
  maxWaves: number;
  /** Сколько решений STOP подряд завершают цикл. */
  stopStreak: number;
  /** Сколько раз за прогон можно сменить угол (PIVOT). */
  maxPivots: number;
  /** Сколько новых версий допускается за один PIVOT. */
  maxPivotHypotheses: number;
  /** Сколько follow-up запросов уходит в следующую волну. */
  maxFollowUps: number;
  /** Лимит ожидания ответа модели Рефлексии, мс. */
  limitMs: number;
  /** Писать ли в трассировку тексты follow-up запросов (по умолчанию — только хэш и длина). */
  traceQueryText: boolean;
}

export const DEFAULT_REFLECTION_CONFIG: Readonly<ReflectionConfig> = {
  maxWaves: 3,
  stopStreak: 2,
  maxPivots: 1,
  maxPivotHypotheses: 2,
  maxFollowUps: 8,
  limitMs: 120_000,
  traceQueryText: false,
};

/** Верхняя граница номера версии: id версий H1…H9 проверяются модулями calc и weather. */
export const MAX_HYPOTHESIS_NUMBER = 9;

const clampInt = (value: number | undefined, min: number, max: number, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : fallback;

export function resolveReflectionConfig(partial: Partial<ReflectionConfig> = {}): ReflectionConfig {
  const d = DEFAULT_REFLECTION_CONFIG;
  const maxWaves = clampInt(partial.maxWaves, 1, 10, d.maxWaves);
  return {
    maxWaves,
    stopStreak: clampInt(partial.stopStreak, 1, maxWaves, Math.min(d.stopStreak, maxWaves)),
    maxPivots: clampInt(partial.maxPivots, 0, 5, d.maxPivots),
    maxPivotHypotheses: clampInt(partial.maxPivotHypotheses, 1, 4, d.maxPivotHypotheses),
    maxFollowUps: clampInt(partial.maxFollowUps, 1, 16, d.maxFollowUps),
    limitMs: clampInt(partial.limitMs, 5_000, 600_000, d.limitMs),
    traceQueryText: partial.traceQueryText ?? d.traceQueryText,
  };
}
