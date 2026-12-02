import { languageName, type RunSettings } from '../input';
import { GROUP_ORDER, SOURCE_GROUPS } from '../sources';
import { citedSourceIds, type Synthesis } from '../synthesis';
import type { GroupId, QueryLogEntry, Reliability, ResearchPlan, Source } from '../types';

export interface ReportCited {
  text: string;
  /** Номера источников в списке отчёта. */
  refs: number[];
}

export interface ReportTable {
  title: string;
  columns: string[];
  rows: string[][];
  refs: number[];
}

export interface ReportSource {
  n: number;
  title: string;
  url: string;
  type: string;
  language: string;
  reliability: Reliability;
  reason: string;
}

export interface SearchedRow {
  group: string;
  domains: string;
  questions: number;
  results: number;
}

export interface Report {
  title: string;
  meta: string;
  assumptions: string[];
  limitation: string;
  summary: {
    found: string;
    sections: string[];
    findings: ReportCited[];
    searched: string;
    lowData: boolean;
    /** Ограничения запуска: короткие честные пометки, идут в начало краткой сводки. */
    notices: string[];
  };
  sections: Array<{ title: string; paragraphs: ReportCited[]; tables: ReportTable[] }>;
  searched: SearchedRow[];
  languages: string[];
  suggestions: string[];
  sources: ReportSource[];
  /** Использовано в отчёте / найдено всего. */
  counts: { cited: number; found: number; sent: number; planned: number };
}

export interface ReportInput {
  settings: RunSettings;
  plan: ResearchPlan;
  synthesis: Synthesis;
  sources: Source[];
  /** Вопросы плана с итогами отправки: нужны для «Где искали» и счётчиков, в отчёт не выводятся. */
  queries: QueryLogEntry[];
  /** Ограничения запуска для начала сводки (до 3 коротких фраз). */
  notices: string[];
  /** Домены, по которым искали, по группам. */
  domainsByGroup: Partial<Record<GroupId, string[]>>;
  date: Date;
}

export const LIMITATION =
  'Ограничение: поисковые сервисы видели только отдельные мелкие вопросы; языковая модель видела тему целиком. Закрытые и платные источники, сайты с входом по логину не использовались.';
/** Сколько ограничений запуска и какой длины попадает в сводку. */
export const MAX_NOTICES = 3;
export const MAX_NOTICE_CHARS = 200;
export const MAX_SUMMARY_CHARS = 2200;
/** Минимум источников и разделов, ниже которого данных считаем «мало». */
export const LOW_DATA_SOURCES = 8;
export const LOW_DATA_SECTIONS = 2;

export function plural(n: number, forms: [string, string, string]): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return forms[0];
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return forms[1];
  return forms[2];
}

const sources = (n: number) => `${n} ${plural(n, ['источник', 'источника', 'источников'])}`;
const questions = (n: number) => `${n} ${plural(n, ['вопрос', 'вопроса', 'вопросов'])}`;

function formatDate(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(date.getDate())}.${p(date.getMonth() + 1)}.${date.getFullYear()}`;
}

function limitDomains(domains: string[]): string {
  const shown = domains.slice(0, 6).join(', ');
  return domains.length > 6 ? `${shown} и др.` : shown;
}

function searchedRows(input: ReportInput): SearchedRow[] {
  return GROUP_ORDER.flatMap((group) => {
    const own = input.queries.filter((q) => q.group === group && q.status !== 'skipped');
    if (own.length === 0) return [];
    const domains = input.domainsByGroup[group] ?? [];
    return [
      {
        group: SOURCE_GROUPS[group].title,
        domains: domains.length > 0 ? limitDomains(domains) : 'весь открытый интернет (без платных и закрытых сайтов)',
        questions: own.length,
        results: own.reduce((sum, q) => sum + q.found, 0),
      },
    ];
  });
}

function suggestionsFor(input: ReportInput, rows: SearchedRow[], manual: string[]): string[] {
  const out: string[] = [];
  for (const s of input.plan.extraSources) {
    out.push(`${s.name}${s.domain ? ` (${s.domain})` : ''}${s.why ? ` — ${s.why}` : ''}`);
  }
  out.push(...manual);
  const withResults = new Set(rows.filter((r) => r.results > 0).map((r) => r.group));
  for (const group of GROUP_ORDER) {
    const info = SOURCE_GROUPS[group];
    if (!withResults.has(info.title)) out.push(`${info.title}: ${info.manual}`);
  }
  return [...new Set(out.filter(Boolean))].slice(0, 14);
}

function shortNotice(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > MAX_NOTICE_CHARS ? `${clean.slice(0, MAX_NOTICE_CHARS - 1).trimEnd()}…` : clean;
}

function capSummary(summary: Report['summary']): Report['summary'] {
  const result = { ...summary, findings: [...summary.findings] };
  // Ограничения запуска не урезаются: сначала отбрасываются выводы, затем хвост `found`.
  const total = () =>
    result.found.length +
    result.notices.reduce((sum, n) => sum + n.length + 1, 0) +
    result.sections.join(', ').length +
    result.searched.length +
    result.findings.reduce((sum, f) => sum + f.text.length + 12, 0);
  while (total() > MAX_SUMMARY_CHARS && result.findings.length > 1) result.findings.pop();
  if (total() > MAX_SUMMARY_CHARS) {
    const excess = total() - MAX_SUMMARY_CHARS;
    result.found = `${result.found.slice(0, Math.max(80, result.found.length - excess - 1)).trimEnd()}…`;
  }
  return result;
}

/** Собирает модель отчёта: нумерует процитированные источники, считает «мало данных», ограничивает длину сводки. */
export function buildReport(input: ReportInput): Report {
  const { settings, plan, synthesis } = input;
  const order = citedSourceIds(synthesis);
  const number = new Map(order.map((id, i) => [id, i + 1]));
  const byId = new Map(input.sources.map((s) => [s.id, s]));
  const refs = (ids: number[]) =>
    [...new Set(ids.map((id) => number.get(id)).filter((n): n is number => n !== undefined))].sort((a, b) => a - b);

  /**
   * Модель могла вписать номера источников в текст как `[S3]`: заменяем на номера отчёта, неизвестные убираем.
   * Трогаем только скобки с префиксом S — «S400», «[2022]» и прочие данные остаются как есть.
   */
  const fixRefs = (text: string) =>
    text
      .replace(/\s*\[\s*S\d+(?:\s*[,;]\s*S\d+)*\s*\]/gi, (match) => {
        const mapped = refs([...match.matchAll(/\d+/g)].map((m) => Number(m[0])));
        return mapped.length > 0 ? ` [${mapped.join(', ')}]` : '';
      })
      .trim();

  const reportSources: ReportSource[] = order.flatMap((id) => {
    const s = byId.get(id);
    if (!s) return [];
    const rating = synthesis.ratings.get(id)!;
    return [
      {
        n: number.get(id)!,
        title: s.title,
        url: s.url,
        type: SOURCE_GROUPS[s.group].title,
        language: languageName(s.language),
        reliability: rating.level,
        reason: rating.reason,
      },
    ];
  });

  const sections = synthesis.sections.map((section) => ({
    title: section.title,
    paragraphs: section.paragraphs.map((p) => ({ text: fixRefs(p.text), refs: refs(p.sources) })),
    tables: section.tables.map((t) => ({ title: fixRefs(t.title), columns: t.columns, rows: t.rows.map((row) => row.map(fixRefs)), refs: refs(t.sources) })),
  }));

  const sent = input.queries.filter((q) => q.status !== 'skipped').length;
  const searched = searchedRows(input);
  const lowData = reportSources.length < LOW_DATA_SOURCES || sections.length < LOW_DATA_SECTIONS;
  const typeCounts = GROUP_ORDER.map((g) => ({
    title: SOURCE_GROUPS[g].title,
    n: reportSources.filter((s) => s.type === SOURCE_GROUPS[g].title).length,
  })).filter((t) => t.n > 0);

  const noSearch = sent === 0;
  const counters = `в отчёте использовано ${sources(reportSources.length)} из ${input.sources.length} найденных по ${questions(sent)}`;
  const found = noSearch
    ? 'Поиск не выполнялся: вопросы в поисковые сервисы не отправлялись. Отчёт не содержит найденных данных.'
    : lowData
    ? `Открытых данных по теме мало: ${counters}; разделов с подтверждёнными данными — ${sections.length}. Выводы ниже ограничены найденным.`
    : `Найдено и сведено: ${counters}.${synthesis.found ? ` ${fixRefs(synthesis.found)}` : ''}`;

  const planned = plan.questions.length;
  const languages = plan.languages.map(languageName);
  const searchedLine = `Искали: ${searched.map((r) => r.group.toLowerCase()).join(', ') || 'нигде (поиск не выполнялся)'}. Языки: ${languages.join(', ')}.${
    typeCounts.length > 0 ? ` В отчёте: ${typeCounts.map((t) => `${t.title.toLowerCase()} — ${t.n}`).join('; ')}.` : ''
  }`;

  const summary = capSummary({
    found,
    sections: [...sections.map((s) => s.title), 'Где искали', 'Источники'],
    findings: synthesis.keyFindings.map((f) => ({ text: fixRefs(f.text), refs: refs(f.sources) })),
    searched: searchedLine,
    lowData,
    notices: input.notices
      .map((n) => shortNotice(fixRefs(n)))
      .filter(Boolean)
      .slice(0, MAX_NOTICES),
  });

  const manual = synthesis.manualSearch.map((m) => fixRefs(m).replace(/[.;]+$/, '')).filter(Boolean);

  return {
    title: `Исследование: ${settings.topic}`,
    meta: [
      `Дата: ${formatDate(input.date)}`,
      `глубина: ${settings.depth}`,
      `языки поиска: ${languages.join(', ')}`,
      `вопросов отправлено: ${sent} из ${planned}`,
      `источников: найдено ${input.sources.length}, в отчёте ${reportSources.length}`,
    ].join(' · '),
    assumptions: plan.assumptions.slice(0, 3),
    limitation: LIMITATION,
    summary,
    sections,
    searched,
    languages,
    suggestions: suggestionsFor(input, searched, manual),
    sources: reportSources,
    counts: { cited: reportSources.length, found: input.sources.length, sent, planned },
  };
}

/** Краткая сводка одним текстом — для поля output.summary. */
export function summaryText(report: Report): string {
  const cite = (f: ReportCited) => `${f.text}${f.refs.length > 0 ? ` [${f.refs.join(', ')}]` : ''}`;
  return [
    report.summary.found,
    ...(report.summary.notices.length > 0 ? [`Ограничения запуска: ${report.summary.notices.join(' ')}`] : []),
    `Разделы: ${report.summary.sections.join(', ')}.`,
    report.summary.findings.length > 0 ? `Главные выводы:\n${report.summary.findings.map((f) => `- ${cite(f)}`).join('\n')}` : 'Подтверждённых выводов нет.',
    report.summary.searched,
  ].join('\n');
}
