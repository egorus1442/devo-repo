// Генерирует входные xlsx и expected/output.json примеров. Запуск: node scripts/generate-examples.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../requirements/examples');

async function example(id, { title, header, rows, fileName, expected, fields }) {
  const dir = path.join(root, id);
  mkdirSync(path.join(dir, 'input'), { recursive: true });
  mkdirSync(path.join(dir, 'expected'), { recursive: true });
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('Лист1');
  sheet.addRow(header);
  rows.forEach((r) => sheet.addRow(r));
  await wb.xlsx.writeFile(path.join(dir, 'input', fileName));
  writeFileSync(path.join(dir, 'input', 'input.json'), JSON.stringify({ file: fileName }, null, 2) + '\n');
  writeFileSync(path.join(dir, 'expected', 'output.json'), JSON.stringify(expected, null, 2) + '\n');
  writeFileSync(path.join(dir, 'case.json'), JSON.stringify({ title, compare: 'fields', fields }, null, 2) + '\n');
}

await example('01-october', {
  title: 'Октябрь: суммы и количество по отделам',
  fileName: 'october.xlsx',
  header: ['Дата', 'Отдел', 'Сотрудник', 'Сумма'],
  rows: [
    ['2025-10-01', 'Продажи', 'Иванов', 120000],
    ['2025-10-02', 'Маркетинг', 'Петрова', 45000.5],
    ['2025-10-03', 'ИТ', 'Сидоров', 80000],
    ['2025-10-05', 'Продажи', 'Смирнова', 95000],
    ['2025-10-07', 'ИТ', 'Кузнецов', 30000],
    ['2025-10-09', 'Маркетинг', 'Орлова', 15000],
    ['2025-10-12', 'Продажи', 'Иванов', 60000],
    ['2025-10-15', 'ИТ', 'Сидоров', 12000.25],
  ],
  fields: ['summary'],
  expected: {
    summary: [
      { department: 'Продажи', total: 275000, count: 3 },
      { department: 'ИТ', total: 122000.25, count: 3 },
      { department: 'Маркетинг', total: 60000.5, count: 2 },
    ],
  },
});

await example('02-empty-departments', {
  title: 'Плохой случай: пустые отделы, пустые и битые строки',
  fileName: 'messy.xlsx',
  header: ['Подразделение', 'Комментарий', 'Сумма, ₽'],
  rows: [
    ['Склад', 'аренда', '12 500,50'],
    [null, 'без отдела', 7000],
    [null, null, null],
    ['Склад', 'ремонт', 2500],
    ['Бухгалтерия', 'н/д', 'н/д'],
    ['  Бухгалтерия ', 'оплата', 4000],
    ['Склад', null, null],
    [null, null, null],
  ],
  fields: ['summary', 'skipped'],
  expected: {
    summary: [
      { department: 'Склад', total: 15000.5, count: 2 },
      { department: 'Без отдела', total: 7000, count: 1 },
      { department: 'Бухгалтерия', total: 4000, count: 1 },
    ],
    skipped: 2,
  },
});
console.log('Примеры сгенерированы');
