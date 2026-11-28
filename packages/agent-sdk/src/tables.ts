import type { TableRow } from './types.js';

/** Разбор CSV: BOM, разделитель `,` `;` или табуляция (по первой строке), кавычки с экранированием "". */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = [';', '\t', ','].reduce(
    (best, d) => (firstLine.split(d).length > firstLine.split(best).length ? d : best),
    ',',
  );
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Первая непустая строка — заголовки; пустые заголовки получают имя «Колонка N». Полностью пустые строки пропускаются. */
export function matrixToRows(matrix: Array<Array<string | number | boolean | null>>): TableRow[] {
  const isBlank = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
  const headerIdx = matrix.findIndex((r) => r.some((v) => !isBlank(v)));
  if (headerIdx < 0) return [];
  const headers = matrix[headerIdx]!.map((h, i) => (isBlank(h) ? `Колонка ${i + 1}` : String(h).trim()));
  const rows: TableRow[] = [];
  for (const raw of matrix.slice(headerIdx + 1)) {
    if (raw.every(isBlank)) continue;
    const row: TableRow = {};
    headers.forEach((h, i) => {
      const v = raw[i];
      row[h] = isBlank(v) ? null : (v as string | number | boolean);
    });
    rows.push(row);
  }
  return rows;
}
