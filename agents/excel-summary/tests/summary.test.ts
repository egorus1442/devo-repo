import { describe, expect, it } from 'vitest';
import { createTestContext } from '@office/agent-sdk/testing';
import { handler } from '../src/handler';
import { parseAmount, summarize } from '../src/summary';

describe('parseAmount', () => {
  it('понимает числа в разных записях', () => {
    expect(parseAmount(1500)).toBe(1500);
    expect(parseAmount('12 500,50')).toBe(12500.5);
    expect(parseAmount('3000 ₽')).toBe(3000);
    expect(parseAmount('н/д')).toBeNull();
    expect(parseAmount('')).toBeNull();
  });
});

describe('summarize', () => {
  it('группирует по отделам, сортирует по сумме', () => {
    const { summary } = summarize([
      { Отдел: 'ИТ', Сумма: 100 },
      { Отдел: 'Продажи', Сумма: 300 },
      { Отдел: 'ИТ', Сумма: 50.25 },
    ]);
    expect(summary).toEqual([
      { department: 'Продажи', total: 300, count: 1 },
      { department: 'ИТ', total: 150.25, count: 2 },
    ]);
  });

  it('ищет колонки по содержимому, если заголовки нестандартные', () => {
    const { columns } = summarize([
      { Кто: 'ИТ', Деньги: 10 },
      { Кто: 'ИТ', Деньги: 20 },
    ]);
    expect(columns).toEqual({ department: 'Кто', amount: 'Деньги' });
  });

  it('пустые отделы — в «Без отдела», битые суммы — в skipped', () => {
    const result = summarize([
      { Отдел: null, Сумма: 10 },
      { Отдел: 'ИТ', Сумма: 'н/д' },
      { Отдел: null, Сумма: null },
    ]);
    expect(result.summary).toEqual([{ department: 'Без отдела', total: 10, count: 1 }]);
    expect(result.skipped).toBe(1);
  });

  it('падает с понятной ошибкой, если считать нечего', () => {
    expect(() => summarize([{ Отдел: 'ИТ', Сумма: 'н/д' }])).toThrow(/нет строк/);
  });
});

describe('handler', () => {
  it('собирает docx и обходится без LLM', async () => {
    const ctx = createTestContext({ inputFiles: { 'a.csv': 'Отдел;Сумма\nИТ;100\nИТ;50\nHR;70\n' } });
    const out = await handler({ file: 'a.csv' }, ctx);
    expect(out.report).toBe('report.docx');
    expect(out.summary[0]).toEqual({ department: 'ИТ', total: 150, count: 2 });
    expect(out).not.toHaveProperty('insight');
  });
});
