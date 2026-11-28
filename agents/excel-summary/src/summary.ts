export type Row = Record<string, string | number | boolean | null>;

export interface DepartmentSummary {
  department: string;
  total: number;
  count: number;
}

export interface SummaryResult {
  summary: DepartmentSummary[];
  skipped: number;
  columns: { department: string; amount: string };
}

export const NO_DEPARTMENT = 'Без отдела';

const DEPARTMENT_HEADER = /отдел|подраздел|департамент|служб|department|dept|division/i;
const AMOUNT_HEADER = /сумм|выруч|стоимост|amount|total|sum|revenue/i;

/** «1 234,50», «12 000 ₽», «-300» → число; всё остальное — null. */
export function parseAmount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\s\u00a0₽$€р.]*(руб|rub|usd|eur)?[\s.]*$/i, '').replace(/[\s\u00a0]/g, '').replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  return Number(cleaned);
}

/** Колонки ищутся по заголовкам, а если не нашлись — по содержимому (текстовая / числовая). */
export function detectColumns(rows: Row[]): { department: string; amount: string } {
  const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const numericShare = (h: string) => {
    const values = rows.map((r) => r[h]).filter((v) => v !== null && v !== '');
    return values.length === 0 ? 0 : values.filter((v) => parseAmount(v) !== null).length / values.length;
  };
  const amount =
    headers.find((h) => AMOUNT_HEADER.test(h)) ?? headers.find((h) => numericShare(h) >= 0.6);
  const department =
    headers.find((h) => DEPARTMENT_HEADER.test(h) && h !== amount) ??
    headers.find((h) => h !== amount && numericShare(h) < 0.6);
  if (!amount || !department) {
    throw new Error('Не нашёл колонки с отделом и суммой. Нужны заголовки вроде «Отдел» и «Сумма».');
  }
  return { department, amount };
}

/**
 * Пустая строка пропускается молча. Строка без отдела, но с суммой, уходит в «Без отдела».
 * Строка с непонятной суммой считается пропущенной (skipped).
 */
export function summarize(rows: Row[]): SummaryResult {
  const columns = detectColumns(rows);
  const groups = new Map<string, DepartmentSummary>();
  let skipped = 0;
  for (const row of rows) {
    const rawDepartment = row[columns.department];
    const rawAmount = row[columns.amount];
    const department = typeof rawDepartment === 'string' ? rawDepartment.trim() : rawDepartment == null ? '' : String(rawDepartment);
    const isEmpty = department === '' && (rawAmount === null || rawAmount === '');
    if (isEmpty) continue;
    const amount = parseAmount(rawAmount);
    if (amount === null) {
      skipped++;
      continue;
    }
    const key = department || NO_DEPARTMENT;
    const group = groups.get(key) ?? { department: key, total: 0, count: 0 };
    group.total += amount;
    group.count += 1;
    groups.set(key, group);
  }
  if (groups.size === 0) throw new Error('В файле нет строк с суммой, которые можно посчитать.');
  const summary = [...groups.values()]
    .map((g) => ({ ...g, total: Math.round(g.total * 100) / 100 }))
    .sort((a, b) => b.total - a.total || a.department.localeCompare(b.department, 'ru'));
  return { summary, skipped, columns };
}

const money = (n: number) => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(n);

export function buildReportMarkdown(fileName: string, result: SummaryResult, insight: string | null): string {
  const total = result.summary.reduce((s, g) => s + g.total, 0);
  const count = result.summary.reduce((s, g) => s + g.count, 0);
  const lines = [
    '# Сводка по отделам',
    `Источник: ${fileName}. Всего ${money(total)} по ${count} строкам.`,
    '',
    '| Отдел | Сумма | Количество |',
    '| --- | --- | --- |',
    ...result.summary.map((g) => `| ${g.department} | ${money(g.total)} | ${g.count} |`),
    `| **Итого** | **${money(total)}** | **${count}** |`,
  ];
  if (result.skipped > 0) lines.push('', `Пропущено строк с непонятной суммой: ${result.skipped}.`);
  if (insight) lines.push('', '## Вывод', insight.trim());
  return lines.join('\n');
}
