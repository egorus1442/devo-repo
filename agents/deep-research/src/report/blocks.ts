import { languageName } from '../input';
import { SOURCE_GROUPS } from '../sources';
import type { QueryLogEntry } from '../types';
import type { Report, ReportCited } from './model';

/**
 * Нейтральное представление документа: и docx, и pdf строятся из одного списка блоков,
 * поэтому содержание файлов совпадает.
 */
export interface Inline {
  text: string;
  bold?: boolean;
  italic?: boolean;
  /** Внешняя ссылка (только http/https). */
  link?: string;
  /** Перенос строки перед фрагментом. */
  br?: boolean;
  small?: boolean;
}

export function isHttpUrl(url: string | undefined): url is string {
  return typeof url === 'string' && /^https?:\/\/[^\s]+$/i.test(url);
}

export type Block =
  | { kind: 'title'; text: string }
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'paragraph'; runs: Inline[]; muted?: boolean }
  | { kind: 'bullets'; items: Inline[][] }
  | { kind: 'table'; columns: string[]; rows: Inline[][][]; widths: number[] }
  | { kind: 'pageBreak' };

const text = (value: string, extra: Partial<Inline> = {}): Inline => ({ text: value, ...extra });

function citation(refs: number[]): Inline[] {
  return refs.length > 0 ? [text(` [${refs.join(', ')}]`)] : [];
}

function cited(item: ReportCited): Inline[] {
  return [text(item.text), ...citation(item.refs)];
}

function queryResult(q: QueryLogEntry): string {
  if (q.status === 'ok') return `найдено: ${q.found}`;
  if (q.status === 'empty') return 'ничего не найдено';
  if (q.status === 'skipped') return q.note || 'не отправлен';
  return `ошибка: ${q.note || 'сервис недоступен'}`;
}

export function queryRows(queries: QueryLogEntry[]): string[][] {
  const sent = queries.filter((q) => q.status !== 'skipped').sort((a, b) => a.sentOrder - b.sentOrder);
  const skipped = queries.filter((q) => q.status === 'skipped');
  return [...sent, ...skipped].map((q) => [
    q.sentOrder > 0 ? String(q.sentOrder) : '—',
    String(q.composed),
    q.text,
    languageName(q.lang),
    SOURCE_GROUPS[q.group].title,
    q.service || '—',
    queryResult(q),
  ]);
}

export function reportBlocks(report: Report): Block[] {
  const blocks: Block[] = [];
  const { summary } = report;

  blocks.push({ kind: 'title', text: report.title });
  blocks.push({ kind: 'paragraph', runs: [text(report.meta)], muted: true });
  if (report.assumptions.length > 0) {
    blocks.push({ kind: 'heading', level: 2, text: 'Допущения' });
    blocks.push({ kind: 'bullets', items: report.assumptions.map((a) => [text(a)]) });
  }
  blocks.push({ kind: 'paragraph', runs: [text(report.limitation, { italic: true })], muted: true });

  blocks.push({ kind: 'heading', level: 1, text: 'Краткая сводка' });
  blocks.push({ kind: 'paragraph', runs: [text('Что нашлось. ', { bold: true }), text(summary.found)] });
  blocks.push({ kind: 'paragraph', runs: [text('Разделы отчёта. ', { bold: true }), text(`${summary.sections.join('; ')}.`)] });
  blocks.push({ kind: 'paragraph', runs: [text('Главные выводы', { bold: true })] });
  blocks.push({
    kind: 'bullets',
    items: summary.findings.length > 0 ? summary.findings.map(cited) : [[text('Подтверждённых выводов по найденным источникам нет.')]],
  });
  blocks.push({ kind: 'paragraph', runs: [text(summary.searched)], muted: true });
  blocks.push({ kind: 'pageBreak' });

  if (report.sections.length === 0) {
    blocks.push({ kind: 'heading', level: 1, text: 'Подробная часть' });
    blocks.push({ kind: 'paragraph', runs: [text('Подтверждённых источниками данных для тематических разделов не найдено.')] });
  }
  for (const section of report.sections) {
    blocks.push({ kind: 'heading', level: 1, text: section.title });
    for (const p of section.paragraphs) blocks.push({ kind: 'paragraph', runs: cited(p) });
    for (const table of section.tables) {
      if (table.title) blocks.push({ kind: 'paragraph', runs: [text(table.title, { bold: true }), ...citation(table.refs)] });
      const width = 1 / table.columns.length;
      blocks.push({
        kind: 'table',
        columns: table.columns,
        rows: table.rows.map((row) => row.map((cell) => [text(cell)])),
        widths: table.columns.map(() => width),
      });
    }
  }

  blocks.push({ kind: 'heading', level: 1, text: 'Где искали' });
  blocks.push({ kind: 'paragraph', runs: [text(`Языки поиска: ${report.languages.join(', ')}.`)] });
  blocks.push({
    kind: 'table',
    columns: ['Тип источников', 'Где искали', 'Вопросов', 'Результатов'],
    rows: report.searched.map((r) => [[text(r.group)], [text(r.domains)], [text(String(r.questions))], [text(String(r.results))]]),
    widths: [0.22, 0.52, 0.12, 0.14],
  });
  if (report.suggestions.length > 0) {
    blocks.push({ kind: 'heading', level: 2, text: 'Предлагаемые дополнительные источники' });
    blocks.push({ kind: 'bullets', items: report.suggestions.map((s) => [text(s)]) });
  }

  blocks.push({ kind: 'heading', level: 1, text: 'Источники' });
  if (report.sources.length === 0) {
    blocks.push({ kind: 'paragraph', runs: [text('В отчёт не вошёл ни один источник.')] });
  } else {
    blocks.push({
      kind: 'table',
      columns: ['№', 'Источник', 'Тип', 'Язык', 'Надёжность', 'Почему так'],
      rows: report.sources.map((s) => [
        [text(String(s.n))],
        [text(s.title, { link: s.url }), text(s.url, { br: true, small: true })],
        [text(s.type)],
        [text(s.language)],
        [text(s.reliability, { bold: true })],
        [text(s.reason)],
      ]),
      widths: [0.05, 0.33, 0.13, 0.12, 0.12, 0.25],
    });
  }

  blocks.push({ kind: 'heading', level: 1, text: 'Что не удалось найти' });
  blocks.push({ kind: 'bullets', items: report.notFound.map((n) => [text(n)]) });

  blocks.push({ kind: 'heading', level: 1, text: 'Журнал поисковых вопросов' });
  blocks.push({
    kind: 'paragraph',
    runs: [text('Все вопросы в порядке отправки. Каждый вопрос ушёл в поиск отдельно; тема целиком в поисковые сервисы не передавалась.')],
    muted: true,
  });
  blocks.push({
    kind: 'table',
    columns: ['Отпр.', 'Сост.', 'Вопрос', 'Язык', 'Источники', 'Сервис', 'Результат'],
    rows: queryRows(report.queries).map((row) => row.map((cell) => [text(cell)])),
    widths: [0.06, 0.06, 0.3, 0.1, 0.17, 0.14, 0.17],
  });
  return blocks;
}
