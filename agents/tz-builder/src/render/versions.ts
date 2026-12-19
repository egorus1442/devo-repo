import type { AgentFiles } from '@office/agent-sdk';
import {
  SECTION_TITLES,
  type DocMeta,
  type Fact,
  type InterviewState,
  type OpenQuestion,
  type TzDocument,
  type VersionFiles,
} from '../types.js';
import { buildMarkdown, EMPTY_SECTION, formatDateRu, HISTORY_TITLE } from './markdown.js';
import { markdownToPdf } from './pdf.js';
import { stripServiceBlock } from './serviceBlock.js';

export function versionFileNames(version: number, final: boolean): { md: string; docx: string; pdf: string } {
  const base = `ТЗ_v${version}${final ? '_итог' : ''}`;
  return { md: `${base}.md`, docx: `${base}.docx`, pdf: `${base}.pdf` };
}

function clip(text: string, max = 120): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

const sectionOf = (s: Fact['section'] | OpenQuestion['section']) => SECTION_TITLES[s] ?? s;

/** Что изменилось между состояниями — человеческим языком. */
export function diffStates(prev: InterviewState | null, next: InterviewState): string[] {
  if (!prev) return ['Первая версия'];
  const changes: string[] = [];
  const prevFacts = new Map(prev.facts.map((f) => [f.id, f]));
  const nextFacts = new Map(next.facts.map((f) => [f.id, f]));
  for (const f of next.facts) {
    const old = prevFacts.get(f.id);
    if (!old) changes.push(`Добавлено (${sectionOf(f.section)}): ${clip(f.text)}`);
    else if (old.text !== f.text) changes.push(`Изменено (${sectionOf(f.section)}): «${clip(old.text, 60)}» → «${clip(f.text, 60)}»`);
  }
  for (const f of prev.facts) {
    if (!nextFacts.has(f.id)) changes.push(`Удалено (${sectionOf(f.section)}): ${clip(f.text)}`);
  }
  const nextQ = new Set(next.openQuestions.map((q) => q.id));
  const prevQ = new Set(prev.openQuestions.map((q) => q.id));
  for (const q of prev.openQuestions) {
    if (!nextQ.has(q.id)) changes.push(`Закрыт открытый вопрос (${sectionOf(q.section)}): ${clip(q.text)}`);
  }
  for (const q of next.openQuestions) {
    if (!prevQ.has(q.id)) changes.push(`Новый открытый вопрос${q.blocker ? ' (блокер)' : ''} (${sectionOf(q.section)}): ${clip(q.text)}`);
  }
  const prevC = new Map(prev.contradictions.map((c) => [c.id, c]));
  for (const c of next.contradictions) {
    if (c.status === 'resolved' && prevC.get(c.id)?.status !== 'resolved') {
      changes.push(`Разрешено противоречие: ${clip(c.a, 60)} / ${clip(c.b, 60)}${c.resolution ? ` — ${clip(c.resolution, 60)}` : ''}`);
    }
  }
  return changes;
}

const META_LINE_RE = /^- (?:Статус|Версия|Дата|Автор):/;
const TABLE_RULE_RE = /^\|?[\s:|-]+\|?$/;

/** Содержательные строки ТЗ с разделом: без шапки, заголовков, заглушек и приложения «История версий». */
function contentLines(md: string): Array<{ section: string; text: string }> {
  const out: Array<{ section: string; text: string }> = [];
  let section = '';
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim();
    const heading = /^##\s+(?:\d+\.\s+)?(.+)$/.exec(line);
    if (heading) {
      if (heading[1]!.trim() === HISTORY_TITLE) break;
      section = heading[1]!.trim();
      continue;
    }
    if (!line || line.startsWith('#') || line === EMPTY_SECTION || META_LINE_RE.test(line) || TABLE_RULE_RE.test(line)) continue;
    out.push({ section, text: line });
  }
  return out;
}

/**
 * Ручные правки текста ТЗ: какие строки удалены из выпущенной версии и какие добавлены (по наибольшей общей подпоследовательности).
 * Пустой список — текст не правили.
 */
export function textEdits(released: string, edited: string): string[] {
  const a = contentLines(released);
  const b = contentLines(edited);
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i]![j] = a[i]!.text === b[j]!.text ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const edits: string[] = [];
  const where = (s: string) => (s ? ` (${s})` : '');
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i]!.text === b[j]!.text) {
      i++;
      j++;
    } else if (j < b.length && (i >= a.length || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) {
      edits.push(`Добавлено${where(b[j]!.section)}: ${clip(b[j]!.text, 300)}`);
      j++;
    } else {
      edits.push(`Удалено${where(a[i]!.section)}: ${clip(a[i]!.text, 300)}`);
      i++;
    }
  }
  return edits;
}

export function changelogMarkdown(state: InterviewState): string {
  const parts = ['# История версий ТЗ', ''];
  for (const h of state.history) {
    parts.push(`## v${h.version} — ${formatDateRu(h.date)}, ${h.author}`, '');
    parts.push(...(h.changes.length > 0 ? h.changes.map((c) => `- ${c}`) : ['- Без изменений']), '');
  }
  return parts.join('\n');
}

/** Пишет MD (со служебным блоком), DOCX и PDF (без него) и changelog.md. Старые версии не трогает. */
export async function writeVersionFiles(
  files: AgentFiles,
  doc: TzDocument,
  meta: DocMeta,
  state: InterviewState,
): Promise<VersionFiles & { markdown: string }> {
  const names = versionFileNames(meta.version, meta.status === 'Подтверждено');
  const full = buildMarkdown(doc, meta, state);
  const markdown = stripServiceBlock(full);
  const md = await files.write(names.md, full);
  const docx = await files.writeDocx(names.docx, markdown);
  const pdf = await files.write(names.pdf, await markdownToPdf(markdown, files.renderPdf));
  const changelog = await files.write('changelog.md', changelogMarkdown(state));
  return { md, docx, pdf, changelog, markdown };
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** Обрезка по словам; по возможности по границе предложения (если оно не короче половины лимита). */
export function limitWords(text: string, max = 350): { text: string; trimmed: boolean } {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= max) return { text: text.trim(), trimmed: false };
  const cut = words.slice(0, max).join(' ');
  const lastEnd = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), /[.!?]$/.test(cut) ? cut.length - 1 : -1);
  if (lastEnd > 0 && countWords(cut.slice(0, lastEnd + 1)) >= max / 2) return { text: cut.slice(0, lastEnd + 1), trimmed: true };
  return { text: `${cut.replace(/[,;:\s]+$/, '')}…`, trimmed: true };
}
