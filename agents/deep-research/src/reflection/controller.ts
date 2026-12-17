import type { ReflectionConfig } from './config';
import type { GateDecision, StopCause } from './types';

/** Счётчик волн: копит решения гейта и говорит, пора ли завершать цикл. */
export function createWaveController(config: ReflectionConfig) {
  const decisions: GateDecision[] = [];

  const stopStreak = (): number => {
    let n = 0;
    for (let i = decisions.length - 1; i >= 0 && decisions[i] === 'STOP'; i -= 1) n += 1;
    return n;
  };

  return {
    record(decision: GateDecision): void {
      decisions.push(decision);
    },
    decisions: (): readonly GateDecision[] => decisions,
    pivots: (): number => decisions.filter((d) => d === 'PIVOT').length,
    stopStreak,
    /** Завершение: `stopStreak` решений STOP подряд или исчерпан лимит волн. */
    stopCause(wave: number): StopCause | null {
      if (wave >= config.maxWaves) return 'wave_limit';
      if (stopStreak() >= config.stopStreak) return 'stop_streak';
      return null;
    },
  };
}

export type WaveController = ReturnType<typeof createWaveController>;
