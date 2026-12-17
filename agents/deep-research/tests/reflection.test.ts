import { describe, expect, it } from 'vitest';
import { createBudget } from '../src/budget';
import { createInitialState, runInvestigationGraph } from '../src/graph';
import { normalizeInput } from '../src/input';
import { analyzeWave, applyVerdicts, takeSnapshot } from '../src/reflection/analyze';
import { DEFAULT_REFLECTION_CONFIG, resolveReflectionConfig } from '../src/reflection/config';
import { createWaveController } from '../src/reflection/controller';
import { buildNextWaveInput } from '../src/reflection/followups';
import { decideGate, type GateInput } from '../src/reflection/gate';
import { parseReflectorResponse } from '../src/reflection/reflector';
import type { FollowUp, GateResult, ReflectorProposal, WaveAnalysis } from '../src/reflection/types';
import { deepSearchTool, toFalsifyQuery } from '../src/tools/deepSearch';
import type { Hypothesis, TaskSpec } from '../src/types';
import { fakeLlm, fakeProvider, INVESTIGATION_TOPIC, makeDeps, testContext, type ProviderCall } from './helpers';

const config = resolveReflectionConfig();

function makeSpec(): TaskSpec {
  return {
    mode: 'investigation',
    originalTopic: INVESTIGATION_TOPIC,
    objective: INVESTIGATION_TOPIC,
    knownFacts: [],
    attachments: [],
    clarifications: [],
    skippedClarification: false,
    assumptions: [],
    notes: [],
  };
}

const hyp = (id: string, title = `Версия ${id}`): Hypothesis => ({ id, title, thesis: title, verifyWhat: [] });
const fu = (text: string, extra: Partial<FollowUp> = {}): FollowUp => ({ text, lang: 'en', group: 'web', intent: 'verify', ...extra });

function analysis(outcomes: Array<WaveAnalysis['findings'][number]['outcome']>, progress = 3): WaveAnalysis {
  return {
    wave: 1,
    newFacts: progress,
    newEvidence: 0,
    toolCalls: [{ tool: 'deep_search', status: 'ok' }],
    findings: outcomes.map((outcome, i) => ({
      id: `H${i + 1}`,
      title: `Версия H${i + 1}`,
      outcome,
      newFacts: 1,
      newEvidenceIds: [],
      totalData: outcome === 'empty' ? 0 : 2,
      probed: true,
    })),
  };
}

function proposal(decision: ReflectorProposal['decision'], extra: Partial<ReflectorProposal> = {}): ReflectorProposal {
  return { verdicts: [], decision, reason: `модель: ${decision}`, followUps: [], pivotHypotheses: [], ...extra };
}

function gate(partial: Partial<GateInput>): GateResult {
  return decideGate({ wave: 1, mode: 'investigation', config, analysis: analysis(['open', 'open']), proposal: null, pivotsUsed: 0, ...partial });
}

describe('конфиг Рефлексии', () => {
  it('по умолчанию 3 волны и 2 STOP подряд; значения из конфига ограничиваются разумными рамками', () => {
    expect(DEFAULT_REFLECTION_CONFIG.maxWaves).toBe(3);
    expect(DEFAULT_REFLECTION_CONFIG.stopStreak).toBe(2);
    expect(resolveReflectionConfig({ maxWaves: 5 }).maxWaves).toBe(5);
    expect(resolveReflectionConfig({ maxWaves: 0 }).maxWaves).toBe(1);
    expect(resolveReflectionConfig({ maxWaves: 1 }).stopStreak).toBe(1);
  });
});

describe('гейт CONTINUE / STOP / PIVOT', () => {
  it('CONTINUE с follow-up и новыми данными пропускается', () => {
    const r = gate({ proposal: proposal('CONTINUE', { followUps: [fu('connector housing material test')] }) });
    expect(r).toMatchObject({ decision: 'CONTINUE', rule: 'continue_accepted' });
    expect(r.followUps).toHaveLength(1);
  });

  it('CONTINUE без follow-up или без новых данных превращается в STOP', () => {
    expect(gate({ proposal: proposal('CONTINUE') })).toMatchObject({ decision: 'STOP', rule: 'continue_without_followups' });
    expect(
      gate({ analysis: analysis(['open'], 0), proposal: proposal('CONTINUE', { followUps: [fu('a b c')] }) }),
    ).toMatchObject({ decision: 'STOP', rule: 'no_progress' });
  });

  it('STOP пропускает только follow-up «почему это неверно» как контрольную проверку', () => {
    const r = gate({
      proposal: proposal('STOP', { followUps: [fu('verify query one'), fu('falsify query one', { intent: 'falsify', hypothesisId: 'H1' })] }),
    });
    expect(r).toMatchObject({ decision: 'STOP', rule: 'stop_accepted' });
    expect(r.followUps.map((f) => f.intent)).toEqual(['falsify']);
  });

  it('PIVOT принимается с новыми версиями и упирается в лимит смен угла', () => {
    const pivot = proposal('PIVOT', { pivotHypotheses: [hyp('H4')], followUps: [fu('relay station enclosure heater')] });
    expect(gate({ proposal: pivot })).toMatchObject({ decision: 'PIVOT', rule: 'pivot_accepted' });
    expect(gate({ proposal: pivot, pivotsUsed: 1 })).toMatchObject({ decision: 'CONTINUE', rule: 'pivot_limit' });
    expect(gate({ proposal: proposal('PIVOT'), pivotsUsed: 0 })).toMatchObject({ decision: 'STOP', rule: 'pivot_without_angle' });
  });

  it('тупик (все версии опровергнуты или пусты) переводит STOP в PIVOT, если есть альтернативы', () => {
    const r = gate({ analysis: analysis(['refuted', 'empty']), proposal: proposal('STOP', { pivotHypotheses: [hyp('H3')] }) });
    expect(r).toMatchObject({ decision: 'PIVOT', rule: 'dead_end_pivot' });
  });

  it('лимит волн и отсутствие ответа модели всегда дают STOP', () => {
    const p = proposal('CONTINUE', { followUps: [fu('a b c')] });
    expect(gate({ wave: config.maxWaves, proposal: p })).toMatchObject({ decision: 'STOP', rule: 'wave_limit' });
    expect(gate({ proposal: null })).toMatchObject({ decision: 'STOP', rule: 'reflector_unavailable' });
  });
});

describe('контроллер волн', () => {
  it('останавливает цикл на двух STOP подряд, но не на STOP через CONTINUE', () => {
    const c = createWaveController(resolveReflectionConfig({ maxWaves: 6 }));
    c.record('STOP');
    expect(c.stopCause(1)).toBeNull();
    c.record('CONTINUE');
    c.record('STOP');
    expect(c.stopCause(3)).toBeNull();
    c.record('STOP');
    expect(c.stopCause(4)).toBe('stop_streak');
  });

  it('останавливает цикл на лимите волн из конфига', () => {
    const c = createWaveController(resolveReflectionConfig({ maxWaves: 2 }));
    c.record('CONTINUE');
    expect(c.stopCause(1)).toBeNull();
    c.record('CONTINUE');
    expect(c.stopCause(2)).toBe('wave_limit');
  });
});

describe('вход следующей волны из follow-up', () => {
  const asked = [{ text: 'already asked connector query', lang: 'en', group: 'web' as const }];

  it('раскладывает follow-up на добор и проверку на опровержение, убирает повторы и лимитирует', () => {
    const followUps = [
      fu('connector housing material test', { hypothesisId: 'H1' }),
      fu('test material housing connector', { hypothesisId: 'H1' }),
      fu('already asked connector query'),
      fu('oscillator heater failure reports', { intent: 'falsify', hypothesisId: 'H2' }),
      fu('unknown hypothesis query here', { hypothesisId: 'H8' }),
    ];
    const next = buildNextWaveInput({
      wave: 2,
      gate: { decision: 'CONTINUE', rule: 'continue_accepted', reason: '', followUps, pivotHypotheses: [] },
      hypotheses: [hyp('H1'), hyp('H2')],
      askedQuestions: asked,
      config,
    });
    expect(next.followUps.map((f) => f.text)).toEqual([
      'connector housing material test',
      'oscillator heater failure reports',
      'unknown hypothesis query here',
    ]);
    expect(next.followUps[2]!.hypothesisId).toBeUndefined();
    expect(next.calls).toEqual([
      {
        tool: 'deep_search',
        reason: 'Рефлексия, волна 2: добор подтверждений по H1',
        args: {
          mode: 'targeted',
          queries: [
            { q: 'connector housing material test', lang: 'en', group: 'web', hypothesisId: 'H1' },
            { q: 'unknown hypothesis query here', lang: 'en', group: 'web' },
          ],
        },
      },
      {
        tool: 'deep_search',
        reason: 'Рефлексия, волна 2: проверка «почему это неверно» по H2',
        args: {
          mode: 'targeted',
          intent: 'falsify',
          queries: [{ q: 'oscillator heater failure reports', lang: 'en', group: 'web', hypothesisId: 'H2' }],
        },
      },
    ]);
    expect(next.newHypotheses).toEqual([]);

    const capped = buildNextWaveInput({
      wave: 2,
      gate: {
        decision: 'CONTINUE',
        rule: 'continue_accepted',
        reason: '',
        followUps: Array.from({ length: 12 }, (_, i) => fu(`unique query number ${i} alpha`)),
        pivotHypotheses: [],
      },
      hypotheses: [],
      askedQuestions: [],
      config: resolveReflectionConfig({ maxFollowUps: 10 }),
    });
    expect(capped.followUps).toHaveLength(10);
    expect(capped.calls.map((c) => (c.args.queries as unknown[]).length)).toEqual([8, 2]);
  });

  it('PIVOT получает свободные id, ссылки на занятый id остаются за существующей версией', () => {
    const next = buildNextWaveInput({
      wave: 2,
      gate: {
        decision: 'PIVOT',
        rule: 'pivot_accepted',
        reason: '',
        followUps: [fu('relay station enclosure heater', { hypothesisId: 'H7' }), fu('legacy hypothesis query text', { hypothesisId: 'H2' })],
        pivotHypotheses: [hyp('H7', 'Ретранслятор'), hyp('H2', 'Повтор id')],
      },
      hypotheses: [hyp('H1'), hyp('H2'), hyp('H3')],
      askedQuestions: [],
      config,
    });
    expect(next.newHypotheses.map((h) => [h.id, h.title, h.status])).toEqual([
      ['H4', 'Ретранслятор', 'testing'],
      ['H5', 'Повтор id', 'testing'],
    ]);
    expect(next.followUps.map((f) => f.hypothesisId)).toEqual(['H4', 'H2']);
  });
});

describe('анализ находок и ответ модели', () => {
  it('разбирает решение, отбрасывает вердикты по неизвестным версиям и без решения возвращает null', () => {
    const ctx = { spec: makeSpec(), knownIds: new Set(['H1', 'H2']), fallbackLang: 'en' };
    const parsed = parseReflectorResponse(
      {
        decision: 'continue',
        verdicts: [
          { id: 'h1', outcome: 'supported', note: 'подтверждено [S1]' },
          { id: 'H9', outcome: 'refuted' },
        ],
        followUps: [{ q: 'heater failure statistics report', lang: 'xx', group: 'science', intent: 'falsify', hypothesisId: 'h2' }],
      },
      ctx,
    );
    expect(parsed?.decision).toBe('CONTINUE');
    expect(parsed?.verdicts).toEqual([{ id: 'H1', outcome: 'supported', note: 'подтверждено [S1]' }]);
    expect(parsed?.followUps).toEqual([
      { text: 'heater failure statistics report', lang: 'en', group: 'science', intent: 'falsify', hypothesisId: 'H2' },
    ]);
    expect(parseReflectorResponse({ decision: 'MAYBE' }, ctx)).toBeNull();
  });

  it('версия без данных остаётся «пустой», даже если модель её подтверждает', () => {
    const settings = normalizeInput({ topic: INVESTIGATION_TOPIC });
    const state = createInitialState(makeSpec(), settings);
    state.hypotheses = [hyp('H1'), hyp('H2')];
    const snapshot = takeSnapshot(state, 1);
    state.questions.push({ text: 'q one two', lang: 'en', group: 'web', hypothesisId: 'H1' });
    state.facts.push({ text: 'факт', sources: [1], question: 0 });
    const measured = analyzeWave(state, snapshot);
    expect(measured.findings.map((f) => f.outcome)).toEqual(['open', 'empty']);
    const judged = applyVerdicts(measured.findings, [
      { id: 'H1', outcome: 'supported', note: 'ok' },
      { id: 'H2', outcome: 'supported', note: 'без данных' },
    ]);
    expect(judged.map((f) => f.outcome)).toEqual(['supported', 'empty']);
  });
});

describe('deep_search: режим «почему это неверно»', () => {
  const settings = normalizeInput({ topic: INVESTIGATION_TOPIC });

  it('добавляет маркер опровержения на языке запроса и не трогает запросы с маркером', () => {
    expect(toFalsifyQuery('oscillator heater module', 'en')).toBe('oscillator heater module criticism');
    expect(toFalsifyQuery('генератор подогрев модуль', 'ru')).toBe('генератор подогрев модуль критика');
    expect(toFalsifyQuery('known limitations of heated oscillators', 'en')).toBe('known limitations of heated oscillators');
  });

  it('без intent прицельный поиск работает как раньше; с intent=falsify помечает вопросы', () => {
    const state = createInitialState(makeSpec(), settings);
    const queries = [{ q: 'oscillator heater module', lang: 'en', group: 'science' }];
    const plain = deepSearchTool.blindInput({ mode: 'targeted', queries }, makeSpec(), state) as { intent: string; accepted: Array<Record<string, unknown>> };
    expect(plain.intent).toBe('verify');
    expect(plain.accepted[0]).toEqual({ text: 'oscillator heater module', lang: 'en', group: 'science' });

    const falsify = deepSearchTool.blindInput({ mode: 'targeted', intent: 'falsify', queries }, makeSpec(), state) as {
      intent: string;
      accepted: Array<Record<string, unknown>>;
    };
    expect(falsify.intent).toBe('falsify');
    expect(falsify.accepted[0]).toEqual({ text: 'oscillator heater module criticism', lang: 'en', group: 'science', intent: 'falsify' });
  });
});

describe('цикл волн с Рефлексией', () => {
  const settings = normalizeInput({ topic: INVESTIGATION_TOPIC, depth: 'brief' });

  async function run(
    reflection: (pass: number, user: string) => Record<string, unknown>,
    opts: { maxWaves?: number; traceQueryText?: boolean } = {},
  ) {
    const ctx = testContext();
    const providerCalls: ProviderCall[] = [];
    const logs: string[] = [];
    const deps = makeDeps({ providers: [fakeProvider('Tavily', providerCalls)], llm: fakeLlm({ reflection }) });
    const state = await runInvestigationGraph({
      spec: makeSpec(),
      settings,
      ctx,
      deps,
      budget: createBudget(deps.now, ctx.signal),
      tools: [deepSearchTool],
      reflection: { ...(opts.maxWaves ? { maxWaves: opts.maxWaves } : {}), ...(opts.traceQueryText ? { traceQueryText: true } : {}) },
      progress: () => {},
      log: (t) => logs.push(t),
    });
    return { state, providerCalls, logs };
  }

  const continueEach = (pass: number) => ({
    decision: 'CONTINUE',
    reason: 'копаем глубже',
    followUps: [{ q: `connector housing material test ${pass}`, lang: 'en', group: 'web', hypothesisId: 'H1' }],
  });

  it('останавливается на лимите волн (по умолчанию 3)', async () => {
    const { state } = await run(continueEach);
    expect(state.reflections.map((r) => `${r.wave}:${r.gate.decision}:${r.gate.rule}`)).toEqual([
      '1:CONTINUE:continue_accepted',
      '2:CONTINUE:continue_accepted',
      '3:STOP:wave_limit',
    ]);
    expect([...new Set(state.toolHistory.map((h) => h.step))]).toEqual([1, 2, 3]);
    expect(state.trace.at(-1)).toEqual({ type: 'reflection.stop', wave: 3, cause: 'wave_limit' });
  });

  it('лимит волн берётся из конфига', async () => {
    const { state } = await run(continueEach, { maxWaves: 2 });
    expect(state.reflections).toHaveLength(2);
    expect(state.trace.at(-1)).toMatchObject({ cause: 'wave_limit', wave: 2 });
  });

  it('два STOP подряд: между ними контрольная волна «почему это неверно»', async () => {
    const { state, providerCalls } = await run((pass) => ({
      decision: 'STOP',
      reason: `достаточно (${pass})`,
      verdicts: [{ id: 'H1', outcome: 'supported', note: 'подтверждено [S1]' }],
      followUps:
        pass === 1
          ? [
              { q: 'heated oscillator module drift', lang: 'en', group: 'science', hypothesisId: 'H1', intent: 'falsify' },
              { q: 'connector supplier catalog listing', lang: 'en', group: 'web', hypothesisId: 'H1', intent: 'verify' },
            ]
          : [],
    }));
    expect(state.reflections.map((r) => r.gate.decision)).toEqual(['STOP', 'STOP']);
    expect(state.trace.at(-1)).toEqual({ type: 'reflection.stop', wave: 2, cause: 'stop_streak' });
    const wave2 = state.toolHistory.filter((h) => h.step === 2);
    expect(wave2.map((h) => h.tool)).toEqual(['deep_search']);
    expect(providerCalls.some((c) => c.query === 'heated oscillator module drift criticism')).toBe(true);
    expect(providerCalls.some((c) => c.query === 'connector supplier catalog listing')).toBe(false);
    expect(state.evidence.some((e) => e.stance === 'counter' && e.title.startsWith('Проверка на опровержение по H1'))).toBe(true);
    expect(state.hypotheses.find((h) => h.id === 'H1')?.status).toBe('supported');
  });

  it('PIVOT добавляет альтернативную версию и проверяет её в следующей волне', async () => {
    const { state } = await run((pass) =>
      pass === 1
        ? {
            decision: 'PIVOT',
            reason: 'нужен новый угол',
            pivotHypotheses: [{ id: 'H4', title: 'Гражданский ретранслятор', thesis: 'Узел из сельской радиосвязи', verifyWhat: ['каталоги'] }],
            followUps: [{ q: 'rural radio relay enclosure heater', lang: 'en', group: 'web', hypothesisId: 'H4' }],
          }
        : { decision: 'STOP', reason: 'достаточно' },
    );
    expect(state.reflections[0]?.gate).toMatchObject({ decision: 'PIVOT', rule: 'pivot_accepted' });
    expect(state.hypotheses.find((h) => h.id === 'H4')).toMatchObject({ title: 'Гражданский ретранслятор', status: 'testing' });
    expect(state.questions.some((q) => q.text === 'rural radio relay enclosure heater' && q.hypothesisId === 'H4')).toBe(true);
    expect(state.trace.at(-1)).toMatchObject({ type: 'reflection.stop', cause: 'no_calls' });
  });

  it('пишет структурированную трассировку каждого прохода, решения гейта и follow-up', async () => {
    const { state, logs } = await run(continueEach, { maxWaves: 2 });
    expect(state.trace.map((e) => `${e.type}:${e.wave}`)).toEqual([
      'wave.start:1',
      'reflection.pass:1',
      'reflection.gate:1',
      'reflection.followups:1',
      'wave.start:2',
      'reflection.pass:2',
      'reflection.gate:2',
      'reflection.followups:2',
      'reflection.stop:2',
    ]);
    const gateEvent = state.trace.find((e) => e.type === 'reflection.gate');
    expect(gateEvent).toMatchObject({ proposed: 'CONTINUE', decision: 'CONTINUE', rule: 'continue_accepted', stopStreak: 0 });
    const fuEvent = state.trace.find((e) => e.type === 'reflection.followups');
    expect(fuEvent).toMatchObject({ calls: [{ tool: 'deep_search', intent: 'verify', queries: 1 }] });
    const traced = fuEvent?.type === 'reflection.followups' ? fuEvent.followUps[0] : undefined;
    expect(traced).toMatchObject({ hypothesisId: 'H1', intent: 'verify', lang: 'en', group: 'web' });
    expect(traced?.hash).toMatch(/^[0-9a-f]{12}$/);
    expect(traced?.text).toBeUndefined();
    expect(logs.filter((l) => l.startsWith('[trace] '))).toHaveLength(state.trace.length);
    expect(JSON.parse(logs.find((l) => l.startsWith('[trace] '))!.slice(8))).toEqual(state.trace[0]);

    const withText = await run(continueEach, { maxWaves: 2, traceQueryText: true });
    const tracedText = withText.state.trace.find((e) => e.type === 'reflection.followups');
    expect(tracedText?.type === 'reflection.followups' ? tracedText.followUps[0]?.text : null).toBe('connector housing material test 1');
  });
});
