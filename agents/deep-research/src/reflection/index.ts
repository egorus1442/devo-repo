import type { AgentLlm } from '@office/agent-sdk';
import { type Budget, SYNTH_MAX_MS, SYNTH_RESERVE_MS } from '../budget';
import type { InvestigationState } from '../tools/types';
import type { TaskSpec } from '../types';
import { analyzeWave, applyVerdicts, syncHypothesisStatuses } from './analyze';
import type { ReflectionConfig } from './config';
import type { WaveController } from './controller';
import { buildNextWaveInput } from './followups';
import { decideGate } from './gate';
import { requestReflection } from './reflector';
import type { Tracer } from './trace';
import type { ReflectionRecord, WaveSnapshot } from './types';

export { takeSnapshot } from './analyze';
export { DEFAULT_REFLECTION_CONFIG, type ReflectionConfig, resolveReflectionConfig } from './config';
export { createWaveController, type WaveController } from './controller';
export { createTracer, type TraceEvent, type Tracer } from './trace';
export type { GateDecision, NextWaveInput, ReflectionRecord, StopCause, WaveCall } from './types';

/**
 * Один проход Рефлексии после волны:
 * 1) анализ находок (данные Доски + вердикты модели) → статусы версий;
 * 2) гейт CONTINUE / STOP / PIVOT по правилам `decideGate`;
 * 3) вход следующей волны из допущенных follow-up (и новые версии при PIVOT).
 */
export async function runReflection(args: {
  wave: number;
  snapshot: WaveSnapshot;
  spec: TaskSpec;
  state: InvestigationState;
  config: ReflectionConfig;
  controller: WaveController;
  tracer: Tracer;
  llm: AgentLlm;
  budget: Budget;
  log: (text: string) => void;
}): Promise<ReflectionRecord> {
  const { wave, snapshot, spec, state, config, controller, tracer, llm, budget, log } = args;

  const measured = analyzeWave(state, snapshot);
  const limitMs = Math.min(config.limitMs, budget.remaining() - SYNTH_MAX_MS - SYNTH_RESERVE_MS);
  const { proposal, failure } = await requestReflection({ llm, budget, limitMs, spec, state, snapshot, analysis: measured, config });
  if (failure) state.details.push(`Рефлексия (волна ${wave}): ${failure}.`);
  const analysis = { ...measured, findings: applyVerdicts(measured.findings, proposal?.verdicts) };
  syncHypothesisStatuses(state, analysis.findings);
  tracer.emit({
    type: 'reflection.pass',
    wave,
    newFacts: analysis.newFacts,
    newEvidence: analysis.newEvidence,
    toolCalls: analysis.toolCalls,
    findings: analysis.findings.map((f) => ({
      id: f.id,
      outcome: f.outcome,
      newFacts: f.newFacts,
      newEvidence: f.newEvidenceIds.length,
      totalData: f.totalData,
    })),
    proposed: proposal?.decision ?? null,
  });

  const gate = decideGate({ wave, mode: spec.mode, config, analysis, proposal, pivotsUsed: controller.pivots() });
  controller.record(gate.decision);
  tracer.emit({
    type: 'reflection.gate',
    wave,
    proposed: proposal?.decision ?? null,
    decision: gate.decision,
    rule: gate.rule,
    reason: gate.reason,
    stopStreak: controller.stopStreak(),
  });

  const next = buildNextWaveInput({ wave: wave + 1, gate, hypotheses: state.hypotheses, askedQuestions: state.questions, config });
  state.hypotheses.push(...next.newHypotheses);
  tracer.emit({
    type: 'reflection.followups',
    wave,
    followUps: next.followUps.map((f) => tracer.followUp(f)),
    calls: next.calls.map((c) => ({
      tool: c.tool,
      intent: c.args.intent === 'falsify' ? 'falsify' : 'verify',
      queries: Array.isArray(c.args.queries) ? c.args.queries.length : 0,
    })),
    newHypotheses: next.newHypotheses.map((h) => h.id),
  });
  log(`Рефлексия (волна ${wave}): ${gate.decision} — ${gate.reason}; follow-up: ${next.followUps.length}`);

  const record: ReflectionRecord = { wave, analysis, proposal, gate, next };
  state.reflections.push(record);
  return record;
}
