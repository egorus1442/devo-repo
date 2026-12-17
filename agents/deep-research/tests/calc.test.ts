import { describe, expect, it } from 'vitest';
import type { AgentLlm, ChatMessage } from '@office/agent-sdk';
import { createBudget } from '../src/budget';
import { createInitialState } from '../src/graph';
import { normalizeInput } from '../src/input';
import { calcTool } from '../src/tools/calc';
import type { EvidencePrefix, ToolExecutionContext } from '../src/tools/types';
import type { TaskSpec } from '../src/types';
import { makeDeps, testContext } from './helpers';

function buildToolCtx(llm: AgentLlm, inputFiles: Record<string, string> = {}): { tc: ToolExecutionContext; spec: TaskSpec } {
  const ctx = testContext({}, { inputFiles });
  const settings = normalizeInput({ topic: 'Инженерный расчёт дальности и расхода' });
  const spec: TaskSpec = {
    mode: 'investigation',
    originalTopic: settings.topic,
    objective: settings.topic,
    knownFacts: [],
    attachments: Object.keys(inputFiles).map((name) => ({ name, kind: 'table', summary: 'Таблица замеров' })),
    clarifications: [],
    skippedClarification: false,
    assumptions: [],
    notes: [],
  };
  const state = createInitialState(spec, settings);
  const counts: Record<EvidencePrefix, number> = { S: 0, C: 0, E: 0 };
  const tc: ToolExecutionContext = {
    ctx,
    deps: makeDeps({ providers: [], llm }),
    spec,
    settings,
    budget: createBudget(Date.now, ctx.signal),
    signal: ctx.signal,
    state,
    nextEvidenceId: (p) => `${p}${++counts[p]}`,
    progress: () => {},
    log: () => {},
  };
  return { tc, spec };
}

describe('calcTool', () => {
  it('обезличивает вход и обсчитывает полную CSV-таблицу из 80 строк (а не превью на 60)', async () => {
    const csv = ['step,consumption', ...Array.from({ length: 80 }, (_, i) => `${i + 1},2.5`)].join('\n');
    const llm: AgentLlm = {
      available: true,
      async chat() {
        return JSON.stringify({
          title: 'Суммарный расход и дальность',
          code: [
            'rows = INPUT.get("tableRows", [])',
            'params = INPUT.get("parameters", {})',
            'total = sum(float(r["consumption"]) for r in rows)',
            'RESULT = {"rows": len(rows), "total_fuel": round(total, 2), "range_km": round(total * float(params["km_per_unit"]), 1)}',
          ].join('\n'),
        });
      },
      async chatRaw() {
        throw new Error('unused');
      },
    };
    const { tc, spec } = buildToolCtx(llm, { 'fuel.csv': csv });
    const clean = calcTool.blindInput(
      { task: 'Посчитай расход https://secret.example/doc', parameters: { km_per_unit: 3 }, tableAttachment: 'fuel.csv', hypothesisIds: ['H1', 'BAD'] },
      spec,
      tc.state,
    );
    expect(clean.task).not.toContain('https://');
    expect(clean.hypothesisIds).toEqual(['H1']);

    const res = await calcTool.run(clean, tc);
    expect(res.status).toBe('ok');
    expect(res.evidence[0]?.id).toBe('C1');
    expect(res.evidence[0]?.data).toEqual({ rows: 80, total_fuel: 200, range_km: 600 });
  });

  it('исправляет ZeroDivisionError со 2-й попытки (ремонтный повтор) и возвращает [C1]', async () => {
    let attempts = 0;
    let secondPrompt = '';
    const llm: AgentLlm = {
      available: true,
      async chat(messages: ChatMessage[]) {
        attempts += 1;
        if (attempts === 1) {
          return JSON.stringify({ title: 'Деление', code: 'RESULT = {"val": 100 / 0}' });
        }
        secondPrompt = String(messages[1]?.content ?? '');
        return JSON.stringify({ title: 'Исправленный расчёт', code: 'RESULT = {"val": round(float(INPUT["parameters"]["x"]) / 4, 2)}' });
      },
      async chatRaw() {
        throw new Error('unused');
      },
    };
    const { tc, spec } = buildToolCtx(llm);
    const clean = calcTool.blindInput({ task: 'Раздели x на 4', parameters: { x: 50 }, hypothesisIds: ['H2'] }, spec, tc.state);
    const res = await calcTool.run(clean, tc);

    expect(attempts).toBe(2);
    expect(secondPrompt).toContain('ZeroDivisionError');
    expect(res.status).toBe('ok');
    expect(res.summary).toContain('[C1]');
    expect(res.evidence[0]?.data).toEqual({ val: 12.5 });
  });
});
