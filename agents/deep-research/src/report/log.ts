import { queryRows } from './blocks';
import type { Report } from './model';

const cell = (value: string) => value.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();

function mdTable(columns: string[], rows: string[][]): string[] {
  return [
    `| ${columns.join(' | ')} |`,
    `| ${columns.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`),
  ];
}

/** Компактный журнал поиска для сотрудника: вопросы, где искали, источники с надёжностью, пробелы. */
export function renderLog(report: Report): string {
  const lines: string[] = [
    '# Журнал поиска',
    '',
    report.meta,
    '',
    '## Поисковые вопросы (в порядке отправки)',
    '',
    ...mdTable(['Отпр.', 'Сост.', 'Вопрос', 'Язык', 'Источники', 'Сервис', 'Результат'], queryRows(report.queries)),
    '',
    '## Где искали',
    '',
    `Языки: ${report.languages.join(', ')}.`,
    '',
    ...mdTable(
      ['Тип источников', 'Где искали', 'Вопросов', 'Результатов'],
      report.searched.map((r) => [r.group, r.domains, String(r.questions), String(r.results)]),
    ),
    '',
    '## Источники и надёжность',
    '',
    ...(report.sources.length > 0
      ? mdTable(
          ['№', 'Источник', 'Тип', 'Язык', 'Надёжность', 'Ссылка'],
          report.sources.map((s) => [String(s.n), s.title.slice(0, 90), s.type, s.language, s.reliability, s.url]),
        )
      : ['В отчёт не вошёл ни один источник.']),
    '',
    '## Что не удалось найти',
    '',
    ...report.notFound.map((n) => `- ${n}`),
    '',
  ];
  return lines.join('\n');
}
