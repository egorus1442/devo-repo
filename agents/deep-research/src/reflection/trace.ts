import { createHash } from 'node:crypto';
import type { FollowUp, FollowUpIntent, GateDecision, GateRule, StopCause } from './types';

/** Follow-up в трассировке: по умолчанию без текста запроса (хэш и длина достаточно для сверки). */
export interface TracedFollowUp {
  hypothesisId?: string;
  intent: FollowUpIntent;
  lang: string;
  group: string;
  chars: number;
  hash: string;
  text?: string;
}

export type TraceEvent =
  | { type: 'wave.start'; wave: number; calls: Array<{ tool: string; source: 'reflection' | 'supervisor' }> }
  | {
      type: 'reflection.pass';
      wave: number;
      newFacts: number;
      newEvidence: number;
      toolCalls: Array<{ tool: string; status: string }>;
      findings: Array<{ id: string; outcome: string; newFacts: number; newEvidence: number; totalData: number }>;
      proposed: GateDecision | null;
    }
  | { type: 'reflection.gate'; wave: number; proposed: GateDecision | null; decision: GateDecision; rule: GateRule; reason: string; stopStreak: number }
  | {
      type: 'reflection.followups';
      wave: number;
      followUps: TracedFollowUp[];
      calls: Array<{ tool: string; intent: FollowUpIntent; queries: number }>;
      newHypotheses: string[];
    }
  | { type: 'reflection.stop'; wave: number; cause: StopCause };

export interface Tracer {
  readonly events: TraceEvent[];
  emit(event: TraceEvent): void;
  followUp(f: FollowUp): TracedFollowUp;
}

/** Структурированная трассировка: событие на Доске и строка `[trace] {json}` в журнале прогона. */
export function createTracer(log: (text: string) => void, events: TraceEvent[], opts: { includeQueryText: boolean }): Tracer {
  return {
    events,
    emit(event) {
      events.push(event);
      log(`[trace] ${JSON.stringify(event)}`);
    },
    followUp(f) {
      return {
        ...(f.hypothesisId ? { hypothesisId: f.hypothesisId } : {}),
        intent: f.intent,
        lang: f.lang,
        group: f.group,
        chars: f.text.length,
        hash: createHash('sha256').update(f.text).digest('hex').slice(0, 12),
        ...(opts.includeQueryText ? { text: f.text } : {}),
      };
    },
  };
}
