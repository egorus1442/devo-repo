import { describe, expect, it } from 'vitest';
import { createBudget } from '../src/budget';
import { normalizeInput } from '../src/input';
import { buildOrchestratedPlan, parseHypotheses } from '../src/orchestrator';
import { createPrivacyChecker } from '../src/privacy';
import { runResearch } from '../src/research';
import type { TaskSpec } from '../src/types';
import { fakeLlm, fakeProvider, INVESTIGATION_TOPIC, makeDeps, outputFiles, type ProviderCall, testContext } from './helpers';

function sampleInvestigationSpec(): TaskSpec {
  return {
    mode: 'investigation',
    originalTopic: INVESTIGATION_TOPIC,
    objective: 'Установить вероятное изделие и происхождение блока телеметрии с 12-пиновым разъёмом и обогревом кварца',
    knownFacts: ['Питание 27 В', 'Разъём СНЦ23-12', 'Термостабилизация кварцевого генератора'],
    attachments: [],
    clarifications: [{ id: 'voltage', question: 'Питание?', answer: '27 В' }],
    skippedClarification: false,
    assumptions: [],
    notes: [],
  };
}

describe('Главный исследователь с версиями (src/orchestrator.ts)', () => {
  it('выдвигает 3–5 проверяемых версий и строит обезличенные подзадачи под каждую версию', async () => {
    const spec = sampleInvestigationSpec();
    const settings = normalizeInput({ topic: INVESTIGATION_TOPIC });
    const budget = createBudget(Date.now, new AbortController().signal);

    const plan = await buildOrchestratedPlan({
      llm: fakeLlm(),
      spec,
      settings,
      budget,
    });

    expect(plan.hypotheses).toBeDefined();
    expect(plan.hypotheses!.length).toBeGreaterThanOrEqual(3);
    expect(plan.hypotheses!.length).toBeLessThanOrEqual(5);

    const checker = createPrivacyChecker(settings.topic, plan.concepts);
    for (const q of plan.questions) {
      expect(checker.check(q.text), q.text).toEqual({ ok: true });
      expect(q.hypothesisId).toMatch(/^H\d+$/);
    }

    // Все выдвинутые версии обеспечены поисковыми подзадачами
    for (const h of plan.hypotheses!) {
      expect(plan.questions.some((q) => q.hypothesisId === h.id), h.id).toBe(true);
    }
  });

  it('при сбое модели формирует 3 запасные версии и валидный обезличенный план поиска', async () => {
    const spec = sampleInvestigationSpec();
    const settings = normalizeInput({ topic: INVESTIGATION_TOPIC });
    const budget = createBudget(Date.now, new AbortController().signal);

    const plan = await buildOrchestratedPlan({
      llm: fakeLlm({ failOn: ['orchestrator'] }),
      spec,
      settings,
      budget,
    });

    expect(plan.hypotheses).toHaveLength(3);
    expect(plan.questions.length).toBeGreaterThanOrEqual(15);
    expect(plan.questions.every((q) => Boolean(q.hypothesisId))).toBe(true);

    // parseHypotheses всегда дополняет список до минимум 3 версий и режет максимум до 5
    expect(parseHypotheses([{ title: 'Только одна', thesis: 'Описание' }], spec)).toHaveLength(3);
    expect(
      parseHypotheses(
        Array.from({ length: 8 }, (_, i) => ({ title: `Версия ${i + 1}`, thesis: 'Суть' })),
        spec,
      ),
    ).toHaveLength(5);
  });

  it('полный цикл расследования: Секретарь (пауза + ответы) → 3 версии → поиск Tavily → разбор версий в отчёте, источники в конце', async () => {
    const ctx = testContext(
      {},
      {
        replies: [{ answers: { voltage: '24–28 В', markings: 'СНЦ23-12' } }],
      },
    );
    const calls: ProviderCall[] = [];
    const provider = fakeProvider('Сервис 1 · Tavily', calls);

    const llmCalls: Array<{ kind: string; model?: string; text: string }> = [];
    const out = await runResearch({ topic: INVESTIGATION_TOPIC }, ctx, makeDeps({ providers: [provider], llm: fakeLlm({ calls: llmCalls }) }));

    expect(ctx.askedQuestions).toHaveLength(1);
    expect(outputFiles(ctx)).toEqual(['report.md', 'report.pdf']);

    // Поисковик получил только короткие обезличенные запросы
    expect(calls.length).toBeGreaterThanOrEqual(15);
    for (const c of calls) {
      expect(c.query.toLowerCase()).not.toContain(INVESTIGATION_TOPIC.toLowerCase());
    }

    // Модель получила все версии и вводные Секретаря, а отчёт разбирает версии своей таблицей
    const synth = llmCalls.find((c) => c.kind === 'synth')!;
    for (const id of ['[H1]', '[H2]', '[H3]']) expect(synth.text).toContain(id);
    expect(synth.text).toContain('Режим: расследование с версиями.');
    const norm = (s: string) => s.replace(/\s+/g, ' ');
    const md = String(out.markdown);
    const pdf = norm(await ctx.files.readText('report.pdf'));
    for (const doc of [norm(md), pdf]) {
      expect(doc).toContain('Версии');
      expect(doc).toContain('Бортовой модем с термостабилизацией');
      expect(doc.indexOf('Версии')).toBeLessThan(doc.lastIndexOf('Источники'));
      expect(doc).not.toContain('Где искали');
    }
  });
});
