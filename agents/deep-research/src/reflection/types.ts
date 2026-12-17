import type { GroupId, Hypothesis } from '../types';

/** Решение гейта после волны. */
export type GateDecision = 'CONTINUE' | 'STOP' | 'PIVOT';
export const GATE_DECISIONS: readonly GateDecision[] = ['CONTINUE', 'STOP', 'PIVOT'];

/** Итог версии по волне: подтвердилась, опровергнута, дала пустоту или остаётся открытой. */
export type FindingOutcome = 'supported' | 'refuted' | 'empty' | 'open';

/** Назначение follow-up запроса: добрать подтверждение или искать, почему версия неверна. */
export type FollowUpIntent = 'verify' | 'falsify';

/** Срез Доски перед волной: по нему считается, что именно принесла волна. */
export interface WaveSnapshot {
  wave: number;
  facts: number;
  evidence: number;
  questions: number;
  toolCalls: number;
}

/** Шаг 1: находки по одной версии. */
export interface HypothesisFinding {
  id: string;
  title: string;
  outcome: FindingOutcome;
  /** Новых фактов поиска по версии за волну. */
  newFacts: number;
  /** Новых улик (поиск, расчёты, среда), привязанных к версии за волну. */
  newEvidenceIds: string[];
  /** Всего данных по версии за прогон (факты + улики). */
  totalData: number;
  /** Задавались ли в волне запросы по этой версии. */
  probed: boolean;
  note?: string;
}

/** Шаг 1: анализ находок волны. */
export interface WaveAnalysis {
  wave: number;
  newFacts: number;
  newEvidence: number;
  toolCalls: Array<{ tool: string; status: string }>;
  findings: HypothesisFinding[];
}

export interface FollowUp {
  text: string;
  lang: string;
  group: GroupId;
  intent: FollowUpIntent;
  hypothesisId?: string;
}

/** Предложение модели Рефлексии: оценки версий, решение, follow-up и альтернативные версии. */
export interface ReflectorProposal {
  verdicts: Array<{ id: string; outcome: Exclude<FindingOutcome, 'empty'>; note: string }>;
  decision: GateDecision;
  reason: string;
  followUps: FollowUp[];
  pivotHypotheses: Hypothesis[];
}

/** Правило, которое определило итог гейта (для трассировки и тестов). */
export type GateRule =
  | 'wave_limit'
  | 'reflector_unavailable'
  | 'no_progress'
  | 'dead_end_pivot'
  | 'pivot_accepted'
  | 'pivot_limit'
  | 'pivot_without_angle'
  | 'continue_accepted'
  | 'continue_without_followups'
  | 'stop_accepted';

/** Шаг 2: решение гейта. */
export interface GateResult {
  decision: GateDecision;
  rule: GateRule;
  reason: string;
  /** Follow-up, допущенные гейтом в следующую волну. */
  followUps: FollowUp[];
  /** Новые версии (только при PIVOT). */
  pivotHypotheses: Hypothesis[];
}

/** Вызов модуля, который уходит в следующую волну. */
export interface WaveCall {
  tool: string;
  reason: string;
  args: Record<string, unknown>;
}

/** Шаг 3: вход следующей волны. */
export interface NextWaveInput {
  calls: WaveCall[];
  followUps: FollowUp[];
  /** Версии, добавляемые на Доску (PIVOT), с окончательными id. */
  newHypotheses: Hypothesis[];
}

/** Полная запись одного прохода Рефлексии. */
export interface ReflectionRecord {
  wave: number;
  analysis: WaveAnalysis;
  proposal: ReflectorProposal | null;
  gate: GateResult;
  next: NextWaveInput;
}

/** Почему цикл волн завершился. */
export type StopCause = 'stop_streak' | 'wave_limit' | 'no_calls' | 'budget' | 'aborted' | 'supervisor_failed';
