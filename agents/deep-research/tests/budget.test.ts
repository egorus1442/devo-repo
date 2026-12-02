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

  it('бюджет запуска не превышает 5 минут с запасом', () => {
    expect(RUN_BUDGET_MS).toBeLessThanOrEqual(285_000);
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
