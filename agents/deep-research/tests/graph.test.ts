import { describe, expect, it } from 'vitest';
import { createBudget } from '../src/budget';
import { runInvestigationGraph, stateToPlan } from '../src/graph';
import { normalizeInput } from '../src/input';
import { stripCitations } from '../src/report/compose';
import { buildPrompt } from '../src/synthesis';
import { deepSearchTool } from '../src/tools/deepSearch';
import type { ToolModule } from '../src/tools/types';
import type { TaskSpec } from '../src/types';
import { fakeLlm, fakeProvider, INVESTIGATION_TOPIC, makeDeps, testContext, type ProviderCall } from './helpers';

function makeSpec(topic = INVESTIGATION_TOPIC): TaskSpec {
  return {
    mode: 'investigation',
    originalTopic: topic,
    objective: topic,
    knownFacts: ['Герметичный 12-пиновый разъём', 'Обогрев кварца'],
    attachments: [],
    clarifications: [],
    skippedClarification: false,
    assumptions: [],
    notes: [],
  };
}

describe('runInvestigationGraph', () => {
  it.each([
    ['оборванный JSON', '{"action":"call_tools","hypotheses":[{"title":"test', 2],
    ['раннее завершение', '{"action":"write_report"}', 1],
    ['пустые команды', '{"action":"call_tools","calls":[]}', 1],
  ] as const)('первичный поиск запускается один раз, если диспетчер вернул %s', async (_case, answer, expectedAttempts) => {
    const ctx = testContext();
    const calls: ProviderCall[] = [];
    const llm = fakeLlm();
    const chat = llm.chat.bind(llm);
    let attempts = 0;
    llm.chat = async (messages, options) => {
      if (String(messages[0]?.content).includes('Главный агент-диспетчер')) {
        attempts++;
        return answer;
      }
      return chat(messages, options);
    };
    const deps = makeDeps({ llm, providers: [fakeProvider('Tavily', calls)] });
    const spec = makeSpec('Форматы электронных книг для библиотек');
    const state = await runInvestigationGraph({
      spec, ctx, deps, tools: [deepSearchTool], reflection: { maxWaves: 1 },
      settings: normalizeInput({ topic: spec.objective, depth: 'brief' }),
      budget: createBudget(deps.now, ctx.signal), progress: () => {}, log: () => {},
    });
    expect(attempts).toBe(expectedAttempts);
    expect(state.toolHistory.map((entry) => entry.tool)).toEqual(['deep_search']);
    expect(calls.length).toBeGreaterThan(0);
    expect(state.facts.length).toBeGreaterThan(0);
  });

  it('выполняет многошаговый цикл: параллельный broad + calc -> targeted -> два STOP Рефлексии', async () => {
    const ctx = testContext();
    const calls: ProviderCall[] = [];
    const baseLlm = fakeLlm();
    let supStep = 0;
    const llm = {
      ...baseLlm,
      async chat(messages: Parameters<typeof baseLlm.chat>[0], opts?: Parameters<typeof baseLlm.chat>[1]) {
        if (String(messages[0]?.content).includes('Главный агент-диспетчер')) {
          supStep += 1;
          if (supStep === 1) {
            return JSON.stringify({
              action: 'call_tools',
              calls: [
                { tool: 'deep_search', reason: 'Широкий сбор', args: { mode: 'broad' } },
                { tool: 'calc', reason: 'Тепловой баланс', args: { voltage: 12 } },
              ],
            });
          }
          if (supStep === 2) {
            return JSON.stringify({
              action: 'call_tools',
              hypotheses: [
                {
                  id: 'H1',
                  title: 'Бортовой модем с OCXO',
                  thesis: 'Совпадает мощность подогрева',
                  verifyWhat: ['даташит разъёма'],
                  status: 'supported',
                  verdictNote: 'Подтверждено тепловым расчётом C1',
                },
              ],
              calls: [
                {
                  tool: 'deep_search',
                  reason: 'Проверка стандарта разъёма',
                  args: {
                    mode: 'targeted',
                    queries: [{ q: 'circular connector 12 contact specification', lang: 'en', group: 'patents', hypothesisId: 'H1' }],
                  },
                },
              ],
            });
          }
          return JSON.stringify({ action: 'write_report' });
        }
        return baseLlm.chat(messages, opts);
      },
    };
    const mockCalc: ToolModule = {
      id: 'calc',
      title: 'Расчёты',
      promptCard: '- `calc`: инженерные расчёты',
      isAvailable: () => true,
      blindInput: (raw) => raw,
      async run(_args, toolCtx) {
        const id = toolCtx.nextEvidenceId('C');
        return {
          status: 'ok',
          summary: 'Мощность нагревателя 4.8 Вт',
          evidence: [{ id, kind: 'calc', title: 'Тепловой расчёт OCXO', summary: 'Потребление 4.8 Вт при -40C', data: { watts: 4.8 } }],
        };
      },
    };

    const deps = makeDeps({ providers: [fakeProvider('Tavily', calls)], llm });
    const settings = normalizeInput({ topic: INVESTIGATION_TOPIC, depth: 'brief' });
    const spec = makeSpec();
    const state = await runInvestigationGraph({
      spec,
      settings,
      ctx,
      deps,
      budget: createBudget(deps.now, ctx.signal),
      tools: [deepSearchTool, mockCalc],
      progress: () => {},
      log: () => {},
    });

    // Две волны → два STOP Рефлексии подряд: третий вызов Главного агента не нужен.
    expect(supStep).toBe(2);
    expect(state.trace.at(-1)).toEqual({ type: 'reflection.stop', wave: 2, cause: 'stop_streak' });
    expect(state.toolHistory.map((h) => `${h.step}:${h.tool}:${h.status}`)).toEqual([
      '1:deep_search:ok',
      '1:calc:ok',
      '2:deep_search:ok',
    ]);
    expect(state.evidence.some((e) => e.id === 'C1' && e.kind === 'calc')).toBe(true);
    expect(state.evidence.filter((e) => e.id.startsWith('S')).length).toBeGreaterThanOrEqual(2);
    expect(state.hypotheses.find((h) => h.id === 'H1')?.status).toBe('supported');

    const prompt = buildPrompt({
      settings,
      plan: stateToPlan(state, settings),
      sources: state.registry.all(),
      facts: state.facts,
      evidence: state.evidence,
      spec,
    });
    expect(prompt.user).toContain('[C1]');
    expect(prompt.user).toContain('"watts":4.8');
    expect(prompt.user).toContain('статус: supported');
    expect(stripCitations('Вывод подтверждён [C1, E2] в [2024] году.')).toBe('Вывод подтверждён в [2024] году.');
  });

  it('изолирует таймаут и ошибку модуля в toolHistory, не роняя прогон', async () => {
    const ctx = testContext();
    let step = 0;
    const baseLlm = fakeLlm();
    const llm = {
      ...baseLlm,
      async chat() {
        step += 1;
        return step === 1
          ? JSON.stringify({
              action: 'call_tools',
              calls: [
                { tool: 'slow_env', reason: 'Погода', args: {} },
                { tool: 'bad_calc', reason: 'Расчёт', args: {} },
              ],
            })
          : JSON.stringify({ action: 'write_report' });
      },
    };
    const slowEnv: ToolModule = {
      id: 'slow_env',
      title: 'Среда',
      promptCard: '- `slow_env`',
      defaultTimeoutMs: 25,
      isAvailable: () => true,
      blindInput: (r) => r,
      run: () => new Promise((resolve) => setTimeout(resolve, 250)) as never,
    };
    const badCalc: ToolModule = {
      id: 'bad_calc',
      title: 'Сбойный расчёт',
      promptCard: '- `bad_calc`',
      isAvailable: () => true,
      blindInput: (r) => r,
      async run() {
        throw new Error('деление на ноль');
      },
    };

    const deps = makeDeps({ providers: [], llm });
    const settings = normalizeInput({ topic: INVESTIGATION_TOPIC });
    const state = await runInvestigationGraph({
      spec: makeSpec(),
      settings,
      ctx,
      deps,
      budget: createBudget(deps.now, ctx.signal),
      tools: [slowEnv, badCalc],
      progress: () => {},
      log: () => {},
    });

    expect(state.toolHistory.map((h) => `${h.tool}:${h.status}`)).toEqual(['slow_env:timeout', 'bad_calc:error']);
    expect(state.details.some((d) => d.includes('slow_env'))).toBe(true);
    expect(state.details.some((d) => d.includes('деление на ноль'))).toBe(true);
  });

  it('блокирует ненейтральный targeted-запрос с исходной темой фильтром приватности', async () => {
    const ctx = testContext();
    const providerCalls: ProviderCall[] = [];
    let step = 0;
    const baseLlm = fakeLlm();
    const llm = {
      ...baseLlm,
      async chat(messages: Parameters<typeof baseLlm.chat>[0], opts?: Parameters<typeof baseLlm.chat>[1]) {
        if (String(messages[0]?.content).includes('Главный агент-диспетчер')) {
          step += 1;
          return step === 1
            ? JSON.stringify({
                action: 'call_tools',
                calls: [
                  {
                    tool: 'deep_search',
                    reason: 'Попытка утечки темы',
                    args: {
                      mode: 'targeted',
                      queries: [
                        { q: INVESTIGATION_TOPIC, lang: 'ru', group: 'web' },
                        { q: 'блок телеметрии 12-пиновым разъёмом обогревом кварца падения изделие', lang: 'ru', group: 'web' },
                      ],
                    },
                  },
                ],
              })
            : JSON.stringify({ action: 'write_report' });
        }
        return baseLlm.chat(messages, opts);
      },
    };

    const deps = makeDeps({ providers: [fakeProvider('Tavily', providerCalls)], llm });
    const settings = normalizeInput({ topic: INVESTIGATION_TOPIC });
    const state = await runInvestigationGraph({
      spec: makeSpec(),
      settings,
      ctx,
      deps,
      budget: createBudget(deps.now, ctx.signal),
      tools: [deepSearchTool],
      progress: () => {},
      log: () => {},
    });

    expect(providerCalls).toHaveLength(0);
    expect(state.toolHistory[0]?.status).toBe('empty');
  });
});
