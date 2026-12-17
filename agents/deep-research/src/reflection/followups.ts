import { isKnownLanguage } from '../input';
import { parseQuestions } from '../plan';
import { tokens } from '../privacy';
import { MAX_TARGETED_QUERIES } from '../tools/deepSearch';
import type { Hypothesis, PlanQuestion } from '../types';
import { MAX_HYPOTHESIS_NUMBER, type ReflectionConfig } from './config';
import type { FollowUp, FollowUpIntent, GateResult, NextWaveInput, WaveCall } from './types';

const queryKey = (text: string) => [...new Set(tokens(text))].sort().join(' ');

/** Разбор follow-up из ответа модели: тот же формат вопроса, что и в плане, плюс `intent`. */
export function parseFollowUps(value: unknown, fallbackLang: string): FollowUp[] {
  if (!Array.isArray(value)) return [];
  const out: FollowUp[] = [];
  for (const item of value) {
    const q = parseQuestions([item])[0];
    if (!q) continue;
    const raw = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const intent: FollowUpIntent = raw.intent === 'falsify' ? 'falsify' : 'verify';
    const hypothesisId = q.hypothesisId?.toUpperCase();
    out.push({
      text: q.text,
      lang: isKnownLanguage(q.lang) ? q.lang : fallbackLang,
      group: q.group,
      intent,
      ...(hypothesisId ? { hypothesisId } : {}),
    });
  }
  return out;
}

/**
 * Новым версиям PIVOT — следующие свободные номера H*, чтобы не перезаписать уже проверенные.
 * Если модель дала новой версии занятый id, ссылки follow-up на него остаются за существующей версией.
 */
export function assignPivotIds(
  existing: readonly Hypothesis[],
  proposed: readonly Hypothesis[],
): { hypotheses: Hypothesis[]; idMap: Map<string, string> } {
  const existingIds = new Set(existing.map((h) => h.id));
  const used = new Set(existing.map((h) => Number(h.id.slice(1))).filter(Number.isFinite));
  const idMap = new Map<string, string>();
  const hypotheses: Hypothesis[] = [];
  let next = 1;
  for (const h of proposed) {
    while (used.has(next)) next += 1;
    if (next > MAX_HYPOTHESIS_NUMBER) break;
    const id = `H${next}`;
    used.add(next);
    const proposedId = h.id.toUpperCase();
    if (!existingIds.has(proposedId)) idMap.set(proposedId, id);
    hypotheses.push({ ...h, id, status: 'testing' });
  }
  return { hypotheses, idMap };
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function toQuery(f: FollowUp): Record<string, unknown> {
  return { q: f.text, lang: f.lang, group: f.group, ...(f.hypothesisId ? { hypothesisId: f.hypothesisId } : {}) };
}

function callReason(wave: number, intent: FollowUpIntent, items: readonly FollowUp[]): string {
  const ids = [...new Set(items.map((f) => f.hypothesisId).filter(Boolean))];
  const scope = ids.length > 0 ? ` по ${ids.join(', ')}` : '';
  return intent === 'falsify'
    ? `Рефлексия, волна ${wave}: проверка «почему это неверно»${scope}`
    : `Рефлексия, волна ${wave}: добор подтверждений${scope}`;
}

/**
 * Шаг 3: вход следующей волны. Follow-up переносятся на окончательные id версий, отсеиваются повторы
 * (между собой и с уже заданными вопросами) и собираются в прицельные вызовы `deep_search`:
 * отдельно добор подтверждений и отдельно проверка на опровержение.
 */
export function buildNextWaveInput(args: {
  wave: number;
  gate: GateResult;
  hypotheses: readonly Hypothesis[];
  askedQuestions: readonly PlanQuestion[];
  config: ReflectionConfig;
}): NextWaveInput {
  const { wave, gate, hypotheses, askedQuestions, config } = args;
  const { hypotheses: newHypotheses, idMap } =
    gate.decision === 'PIVOT' ? assignPivotIds(hypotheses, gate.pivotHypotheses) : { hypotheses: [], idMap: new Map<string, string>() };
  const validIds = new Set([...hypotheses.map((h) => h.id), ...newHypotheses.map((h) => h.id)]);

  const seen = new Set(askedQuestions.map((q) => queryKey(q.text)));
  const followUps: FollowUp[] = [];
  for (const f of gate.followUps) {
    const key = queryKey(f.text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const mapped = f.hypothesisId ? (idMap.get(f.hypothesisId) ?? f.hypothesisId) : undefined;
    followUps.push({
      text: f.text,
      lang: f.lang,
      group: f.group,
      intent: f.intent,
      ...(mapped && validIds.has(mapped) ? { hypothesisId: mapped } : {}),
    });
    if (followUps.length >= config.maxFollowUps) break;
  }

  const calls: WaveCall[] = [];
  for (const intent of ['verify', 'falsify'] as const) {
    const own = followUps.filter((f) => f.intent === intent);
    for (const part of chunk(own, MAX_TARGETED_QUERIES)) {
      calls.push({
        tool: 'deep_search',
        reason: callReason(wave, intent, part),
        args: { mode: 'targeted', ...(intent === 'falsify' ? { intent: 'falsify' } : {}), queries: part.map(toQuery) },
      });
    }
  }
  return { calls, followUps, newHypotheses };
}
