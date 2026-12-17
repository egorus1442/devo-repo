import type { ResearchMode } from '../types';
import type { ReflectionConfig } from './config';
import type { FollowUp, GateDecision, GateResult, GateRule, ReflectorProposal, WaveAnalysis } from './types';

export interface GateInput {
  wave: number;
  mode: ResearchMode;
  config: ReflectionConfig;
  analysis: WaveAnalysis;
  proposal: ReflectorProposal | null;
  /** Сколько PIVOT уже было за прогон. */
  pivotsUsed: number;
}

function result(
  decision: GateDecision,
  rule: GateRule,
  reason: string,
  followUps: readonly FollowUp[] = [],
  pivot: ReflectorProposal['pivotHypotheses'] = [],
): GateResult {
  return { decision, rule, reason, followUps: [...followUps], pivotHypotheses: [...pivot] };
}

/**
 * Шаг 2: гейт-решение. Модель предлагает решение, гейт применяет правила по порядку:
 * 1. лимит волн → STOP;
 * 2. нет предложения модели → STOP;
 * 3. PIVOT допускается, только если остался запас смен угла и есть новый угол (версии или запросы в обзоре);
 * 4. CONTINUE без единой новой находки в волне → STOP (поиск буксует); без follow-up → STOP;
 * 5. тупик (все версии опровергнуты или пусты) при STOP/CONTINUE и готовых альтернативах → PIVOT;
 * 6. STOP пропускает только follow-up «почему это неверно» — контрольную проверку перед остановкой.
 */
export function decideGate(input: GateInput): GateResult {
  const { wave, mode, config, analysis, proposal, pivotsUsed } = input;
  if (wave >= config.maxWaves) {
    return result('STOP', 'wave_limit', `Достигнут лимит волн (${config.maxWaves})`);
  }
  if (!proposal) {
    return result('STOP', 'reflector_unavailable', 'Модуль Рефлексии не дал решения: цикл не расширяется');
  }

  const followUps = proposal.followUps.slice(0, config.maxFollowUps);
  const pivotHypotheses = proposal.pivotHypotheses.slice(0, config.maxPivotHypotheses);
  const canPivot = pivotsUsed < config.maxPivots;
  const hasAngle = pivotHypotheses.length > 0 || (mode === 'overview' && followUps.length > 0);
  const findings = analysis.findings;
  const deadEnd = findings.length > 0 && findings.every((f) => f.outcome === 'refuted' || f.outcome === 'empty');
  const progressed = analysis.newFacts + analysis.newEvidence > 0;
  const deadEndPivot = () =>
    result('PIVOT', 'dead_end_pivot', 'Все версии опровергнуты или не дали данных — смена угла', followUps, pivotHypotheses);

  if (proposal.decision === 'PIVOT') {
    if (!canPivot) {
      return followUps.length > 0
        ? result('CONTINUE', 'pivot_limit', `Лимит смен угла (${config.maxPivots}) исчерпан — добор по текущим версиям`, followUps)
        : result('STOP', 'pivot_limit', `Лимит смен угла (${config.maxPivots}) исчерпан`);
    }
    if (!hasAngle) {
      return followUps.length > 0
        ? result('CONTINUE', 'pivot_without_angle', 'PIVOT без новых версий — добор по текущим', followUps)
        : result('STOP', 'pivot_without_angle', 'PIVOT без новых версий и запросов');
    }
    return result('PIVOT', 'pivot_accepted', proposal.reason, followUps, pivotHypotheses);
  }

  if (proposal.decision === 'CONTINUE') {
    if (!progressed) return result('STOP', 'no_progress', 'Волна не принесла новых данных — дальнейший поиск буксует');
    if (deadEnd && canPivot && pivotHypotheses.length > 0) return deadEndPivot();
    if (followUps.length === 0) return result('STOP', 'continue_without_followups', 'CONTINUE без follow-up запросов');
    return result('CONTINUE', 'continue_accepted', proposal.reason, followUps);
  }

  if (deadEnd && canPivot && pivotHypotheses.length > 0) return deadEndPivot();
  return result(
    'STOP',
    'stop_accepted',
    proposal.reason,
    followUps.filter((f) => f.intent === 'falsify'),
  );
}
