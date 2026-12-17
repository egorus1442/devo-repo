import type { AgentLlm, ChatMessage } from '@office/agent-sdk';
import type { Budget } from '../budget';
import { shorten, spreadFacts } from '../extract';
import { languageName } from '../input';
import { asString, chatJson } from '../llmJson';
import { parseHypotheses } from '../orchestrator';
import { FILTERS_HELP } from '../plan';
import { GROUP_ORDER, SOURCE_GROUPS } from '../sources';
import type { InvestigationState } from '../tools/types';
import type { TaskSpec } from '../types';
import type { ReflectionConfig } from './config';
import { parseFollowUps } from './followups';
import { GATE_DECISIONS, type GateDecision, type ReflectorProposal, type WaveAnalysis, type WaveSnapshot } from './types';

const VERDICT_OUTCOMES = ['supported', 'refuted', 'open'] as const;
const NEW_FACTS_IN_PROMPT = 40;
const EVIDENCE_IN_PROMPT = 24;
const ASKED_IN_PROMPT = 60;

export function buildReflectionMessages(args: {
  spec: TaskSpec;
  state: InvestigationState;
  snapshot: WaveSnapshot;
  analysis: WaveAnalysis;
  config: ReflectionConfig;
}): ChatMessage[] {
  const { spec, state, snapshot, analysis, config } = args;
  const investigation = spec.mode === 'investigation';
  const system = [
    'Ты — модуль Рефлексии аналитического расследования. После каждой волны вызовов модулей ты разбираешь находки и решаешь, как продолжать.',
    'Шаги:',
    investigation
      ? '1. verdicts: для каждой версии — outcome "supported" (подтверждена уликами), "refuted" (опровергнута) или "open" (данных недостаточно), note — одно предложение со ссылками на улики [S1], [C1], [E1]. Версию без данных не подтверждай.'
      : '1. verdicts: оставь пустым — это обзор без версий; оцени, какие разделы отчёта уже покрыты фактами.',
    '2. decision:',
    '   - "CONTINUE" — копать глубже по текущему направлению; обязательно followUps;',
    '   - "STOP" — данных достаточно для отчёта;',
    investigation
      ? '   - "PIVOT" — текущие версии в тупике (опровергнуты или пусты): pivotHypotheses — 1–2 новые альтернативные версии (id, title, thesis, verifyWhat) и followUps под них.'
      : '   - "PIVOT" — текущий угол исчерпан: followUps под новый угол темы.',
    `3. followUps: до ${config.maxFollowUps} МЕЛКИХ ОБЕЗЛИЧЕННЫХ поисковых запросов (3–9 слов). intent "verify" — добрать подтверждение; intent "falsify" — искать, почему версия неверна: критика, ограничения, контрпримеры, опровержения. Перед STOP по подтверждённой версии предложи хотя бы один falsify-запрос.`,
    '4. Приватность: каждый запрос уходит во внешний поисковик отдельно. Запрос не должен содержать задачу целиком и не должен сочетать больше половины ключевых концептов задачи. Пиши нейтральные справочные, инженерные, тендерные или патентные запросы на языке поиска.',
    `5. lang — один из языков поиска: ${state.languages.map((c) => `${c} (${languageName(c)})`).join(', ') || 'en (английский)'}. group — из списка: ${GROUP_ORDER.map((g) => `${g} — ${SOURCE_GROUPS[g].title}`).join('; ')}.`,
    `6. ${FILTERS_HELP}`,
    '7. Не повторяй уже заданные запросы.',
    'Ответ — только JSON без пояснений:',
    '{"verdicts":[{"id":"H1","outcome":"open","note":"…"}],"decision":"CONTINUE","reason":"…","followUps":[{"q":"…","lang":"en","group":"patents","hypothesisId":"H1","intent":"falsify"}],"pivotHypotheses":[{"id":"H4","title":"…","thesis":"…","verifyWhat":["…"]}]}',
  ].join('\n');

  const findingLines = analysis.findings.map((f) => {
    const h = state.hypotheses.find((x) => x.id === f.id);
    const ev = f.newEvidenceIds.length > 0 ? `, новые улики [${f.newEvidenceIds.join(', ')}]` : '';
    return `- [${f.id}] (${h?.status ?? 'testing'}; по данным: ${f.outcome}) ${f.title}: ${h?.thesis ?? ''} — новых фактов ${f.newFacts}${ev}, всего данных ${f.totalData}`;
  });
  const newEvidence = state.evidence.slice(snapshot.evidence).slice(-EVIDENCE_IN_PROMPT);
  const newFacts = spreadFacts(state.facts.slice(snapshot.facts), NEW_FACTS_IN_PROMPT);
  const asked = state.questions.slice(-ASKED_IN_PROMPT);
  const user = [
    `Волна ${analysis.wave} из ${config.maxWaves} · Режим: ${spec.mode}`,
    `Цель: ${spec.objective}`,
    findingLines.length > 0 ? `Версии и итоги волны:\n${findingLines.join('\n')}` : '',
    `Вызовы модулей в волне: ${analysis.toolCalls.map((c) => `${c.tool} (${c.status})`).join(', ') || 'нет'}`,
    newEvidence.length > 0
      ? `Новые улики:\n${newEvidence.map((e) => `- [${e.id}] (${e.kind}) ${e.title}: ${shorten(e.summary, 260)}`).join('\n')}`
      : 'Новых улик нет.',
    newFacts.length > 0
      ? `Новые факты (${newFacts.length} из ${analysis.newFacts}):\n${newFacts.map((f) => `- ${shorten(f.text, 220)}`).join('\n')}`
      : 'Новых фактов нет.',
    asked.length > 0 ? `Уже заданные запросы:\n${asked.map((q) => `- ${q.text}`).join('\n')}` : '',
    state.sections.length > 0 ? `Разделы отчёта: ${state.sections.join('; ')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

/** Разбор ответа модели. Без корректного `decision` предложения нет — гейт сам примет STOP. */
export function parseReflectorResponse(
  value: Record<string, unknown>,
  ctx: { spec: TaskSpec; knownIds: ReadonlySet<string>; fallbackLang: string },
): ReflectorProposal | null {
  const decision = asString(value.decision, 12).toUpperCase() as GateDecision;
  if (!GATE_DECISIONS.includes(decision)) return null;

  const verdicts: ReflectorProposal['verdicts'] = [];
  for (const item of Array.isArray(value.verdicts) ? value.verdicts : []) {
    const obj = item as Record<string, unknown> | null;
    const id = asString(obj?.id, 12).toUpperCase();
    const outcome = asString(obj?.outcome, 12).toLowerCase() as (typeof VERDICT_OUTCOMES)[number];
    if (!ctx.knownIds.has(id) || !VERDICT_OUTCOMES.includes(outcome) || verdicts.some((v) => v.id === id)) continue;
    verdicts.push({ id, outcome, note: asString(obj?.note ?? obj?.reason, 260) });
  }

  return {
    verdicts,
    decision,
    reason: asString(value.reason, 300) || 'без пояснения',
    followUps: parseFollowUps(value.followUps ?? value.followups, ctx.fallbackLang),
    pivotHypotheses: parseHypotheses(value.pivotHypotheses, ctx.spec, { padToMin: false }),
  };
}

/** Предложение модели Рефлексии; `null` — модель недоступна, не успела или ответила не по формату. */
export async function requestReflection(args: {
  llm: AgentLlm;
  budget: Budget;
  limitMs: number;
  spec: TaskSpec;
  state: InvestigationState;
  snapshot: WaveSnapshot;
  analysis: WaveAnalysis;
  config: ReflectionConfig;
}): Promise<{ proposal: ReflectorProposal | null; failure?: string }> {
  const { llm, budget, limitMs, spec, state } = args;
  if (!llm.available) return { proposal: null, failure: 'языковая модель недоступна' };
  if (limitMs < 5_000) return { proposal: null, failure: 'не хватило времени' };
  const res = await chatJson(llm, buildReflectionMessages(args), {
    model: 'smart',
    temperature: 0.2,
    maxTokens: 2500,
    retries: 1,
    signal: budget.signalFor(limitMs),
  });
  if (!res.ok) return { proposal: null, failure: res.reason };
  const proposal = parseReflectorResponse(res.value, {
    spec,
    knownIds: new Set(state.hypotheses.map((h) => h.id)),
    fallbackLang: state.languages[0] ?? 'en',
  });
  return proposal ? { proposal } : { proposal: null, failure: 'ответ без корректного решения' };
}
