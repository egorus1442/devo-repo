import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import { markdownToDocx } from './docxWriter.js';
import { matrixToRows, parseCsv } from './tables.js';
import type { AgentFiles, TableRow } from './types.js';

/** Приводит значение ячейки exceljs к простому значению. */
function cellValue(v: ExcelJS.CellValue): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v) return cellValue(v.result as ExcelJS.CellValue);
    if ('richText' in v) return v.richText.map((t) => t.text).join('');
    if ('text' in v) return String(v.text);
    if ('error' in v) return null;
    return null;
  }
  return v;
}

export function safeName(name: string): string {
  const base = path.basename(String(name).replace(/\\/g, '/'));
  if (!base || base === '.' || base === '..' || base.startsWith('.')) throw new Error(`Недопустимое имя файла: ${name}`);
  return base;
}

export function createFiles(inputDir: string, outputDir: string): AgentFiles {
  const resolveRead = async (name: string): Promise<string> => {
    const safe = safeName(name);
    for (const dir of [inputDir, outputDir]) {
      const candidate = path.join(dir, safe);
      try {
        await access(candidate);
        return candidate;
      } catch {
        /* пробуем следующий каталог */
      }
    }
    throw new Error(`Файл не найден: ${safe}`);
  };

  const write = async (name: string, data: Buffer | string): Promise<string> => {
    const safe = safeName(name);
    await mkdir(outputDir, { recursive: true });
    await writeFile(path.join(outputDir, safe), data);
    return safe;
  };

  return {
    read: async (name) => readFile(await resolveRead(name)),
    write,
    async readTable(name): Promise<TableRow[]> {
      const file = await resolveRead(name);
      const ext = path.extname(file).toLowerCase();
      if (ext === '.csv' || ext === '.tsv' || ext === '.txt') {
        return matrixToRows(parseCsv(await readFile(file, 'utf8')));
      }
      if (ext !== '.xlsx') throw new Error(`readTable: неподдерживаемый формат ${ext || 'без расширения'} (нужен xlsx или csv)`);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(file);
      const sheet = workbook.worksheets[0];
      if (!sheet) return [];
      const matrix: Array<Array<string | number | boolean | null>> = [];
      sheet.eachRow({ includeEmpty: true }, (row) => {
        const values = (row.values as ExcelJS.CellValue[]).slice(1);
        matrix.push(values.map(cellValue));
      });
      return matrixToRows(matrix);
    },
    async readText(name) {
      const file = await resolveRead(name);
      const ext = path.extname(file).toLowerCase();
      if (ext === '.docx') return (await mammoth.extractRawText({ path: file })).value;
      if (ext === '.pdf') {
        const { extractText } = await import('unpdf');
        const { text } = await extractText(new Uint8Array(await readFile(file)), { mergePages: true });
        return text;
      }
      return readFile(file, 'utf8');
    },
    async writeDocx(name, textOrMarkdown) {
      return write(name, await markdownToDocx(textOrMarkdown));
    },
    async writeXlsx(name, rows) {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('Лист1');
      const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
      sheet.columns = columns.map((key) => ({ header: key, key, width: Math.max(12, key.length + 4) }));
      sheet.getRow(1).font = { bold: true };
      for (const row of rows) sheet.addRow(row);
      return write(name, Buffer.from(await workbook.xlsx.writeBuffer()));
    },
  };
}
