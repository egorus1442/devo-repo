import type { InvestigationState } from '../tools/types';
import type { HypothesisStatus } from '../types';
import type { FindingOutcome, HypothesisFinding, ReflectorProposal, WaveAnalysis, WaveSnapshot } from './types';

/** Срез Доски перед волной. */
export function takeSnapshot(state: InvestigationState, wave: number): WaveSnapshot {
  return {
    wave,
    facts: state.facts.length,
    evidence: state.evidence.length,
    questions: state.questions.length,
    toolCalls: state.toolHistory.length,
  };
}

/**
 * Базовый итог версии по данным: статус Главного агента приоритетен; версия без данных за прогон
 * или прощупанная в волне без единой новой находки — «пустота»; остальное — открытый вопрос.
 */
export function baseOutcome(
  status: HypothesisStatus | undefined,
  newData: number,
  totalData: number,
  probed: boolean,
): FindingOutcome {
  if (status === 'refuted') return 'refuted';
  if (status === 'supported') return 'supported';
  if (totalData === 0 || (probed && newData === 0)) return 'empty';
  return 'open';
}

/** Шаг 1 (данные): что принесла волна — по Доске целиком и по каждой версии. */
export function analyzeWave(state: InvestigationState, snapshot: WaveSnapshot): WaveAnalysis {
  const newFacts = state.facts.slice(snapshot.facts);
  const newEvidence = state.evidence.slice(snapshot.evidence);
  const newQuestions = state.questions.slice(snapshot.questions);
  const hypothesisOf = (questionIdx: number) => state.questions[questionIdx]?.hypothesisId;

  const findings: HypothesisFinding[] = state.hypotheses.map((h) => {
    const factsNew = newFacts.filter((f) => hypothesisOf(f.question) === h.id).length;
    const factsTotal = state.facts.filter((f) => hypothesisOf(f.question) === h.id).length;
    const evidenceNew = newEvidence.filter((e) => e.hypothesisIds?.includes(h.id)).map((e) => e.id);
    const evidenceTotal = state.evidence.filter((e) => e.hypothesisIds?.includes(h.id)).length;
    const probed = newQuestions.some((q) => q.hypothesisId === h.id) || evidenceNew.length > 0;
    const totalData = factsTotal + evidenceTotal;
    return {
      id: h.id,
      title: h.title,
      outcome: baseOutcome(h.status, factsNew + evidenceNew.length, totalData, probed),
      newFacts: factsNew,
      newEvidenceIds: evidenceNew,
      totalData,
      probed,
    };
  });

  return {
    wave: snapshot.wave,
    newFacts: newFacts.length,
    newEvidence: newEvidence.length,
    toolCalls: state.toolHistory.slice(snapshot.toolCalls).map((h) => ({ tool: h.tool, status: h.status })),
    findings,
  };
}

/**
 * Шаг 1 (оценка): вердикты модели уточняют итог версии. Версию без единой находки за прогон
 * модель не может ни подтвердить, ни опровергнуть — она остаётся «пустой».
 */
export function applyVerdicts(
  findings: readonly HypothesisFinding[],
  verdicts: ReflectorProposal['verdicts'] = [],
): HypothesisFinding[] {
  const byId = new Map(verdicts.map((v) => [v.id, v]));
  return findings.map((f) => {
    const v = byId.get(f.id);
    if (!v) return f;
    if (f.totalData === 0) return { ...f, outcome: 'empty', ...(v.note ? { note: v.note } : {}) };
    return { ...f, outcome: v.outcome, ...(v.note ? { note: v.note } : {}) };
  });
}

/** Переносит итоги волны в статусы версий на Доске (их видят Главный агент и сведение). */
export function syncHypothesisStatuses(state: InvestigationState, findings: readonly HypothesisFinding[]): void {
  const byId = new Map(findings.map((f) => [f.id, f]));
  state.hypotheses = state.hypotheses.map((h) => {
    const f = byId.get(h.id);
    if (!f) return h;
    const status: HypothesisStatus | undefined =
      f.outcome === 'supported' ? 'supported' : f.outcome === 'refuted' ? 'refuted' : (h.status ?? 'testing');
    return { ...h, status, ...(f.note ? { verdictNote: f.note } : {}) };
  });
}
