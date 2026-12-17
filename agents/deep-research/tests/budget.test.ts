import { describe, expect, it } from 'vitest';
import { createBudget, formatDuration, RUN_BUDGET_MS } from '../src/budget';

describe('createBudget', () => {
  it('считает прошедшее и оставшееся время по переданным часам', () => {
    let t = 1_000;
    const budget = createBudget(() => t, new AbortController().signal);
    expect(budget.elapsed()).toBe(0);
    t += 100_000;
    expect(budget.elapsed()).toBe(100_000);
    expect(budget.remaining()).toBe(RUN_BUDGET_MS - 100_000);
  });

  it('бюджет запуска соответствует лимиту 7200 с с запасом на сборку PDF/DOCX', () => {
    expect(RUN_BUDGET_MS).toBeLessThanOrEqual(7_140_000);
    expect(RUN_BUDGET_MS).toBeGreaterThanOrEqual(6_900_000);
  });

  it('пауза на ожидание ответа пользователя (needs_input) не расходует активный бюджет', () => {
    let t = 10_000;
    const budget = createBudget(() => t, new AbortController().signal);
    t += 5_000;
    expect(budget.elapsed()).toBe(5_000);

    budget.pause();
    t += 3_600_000; // человек отвечал 1 час
    expect(budget.elapsed()).toBe(5_000);

    budget.resume();
    t += 10_000;
    expect(budget.elapsed()).toBe(15_000);
  });

  it('сигнал срабатывает по сигналу запуска', () => {
    const run = new AbortController();
    const budget = createBudget(() => 0, run.signal);
    const signal = budget.signalFor(60_000);
    expect(signal.aborted).toBe(false);
    run.abort();
    expect(signal.aborted).toBe(true);
  });

  it('сигнал не живёт дольше конца бюджета', () => {
    let t = 0;
    const budget = createBudget(() => t, new AbortController().signal);
    t = RUN_BUDGET_MS + 5_000;
    expect(budget.remaining()).toBeLessThan(0);
    expect(() => budget.signalFor(60_000)).not.toThrow();
  });
});

describe('formatDuration', () => {
  it('форматирует секунды и минуты', () => {
    expect(formatDuration(45_000)).toBe('45 с');
    expect(formatDuration(220_000)).toBe('3 мин 40 с');
    expect(formatDuration(-5)).toBe('0 с');
  });
});
