import type { AgentContext } from '@office/agent-sdk';
import type { Hit } from './analyze.js';
import { unsupported } from './guard.js';
import { checklistItem } from './knowledge/index.js';
import { asString, chatJson } from './llmJson.js';
import { parseServiceBlock, readServiceBlock, stripServiceBlock, textEdits, TZ_SECTIONS } from './render/index.js';
import { initState, isBlockerSection, refreshSections } from './state.js';
import { SECTION_ORDER, type Fact, type InterviewState, type OpenQuestion, type SectionId } from './types.js';

const TABLE_RE = /\.(xlsx|xls|csv)$/i;
const TZ_FILE_RE = /\.(md|docx)$/i;

function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

/**
 * Добавляет новые файлы в ctx.rag (docId = имя файла; повтор с тем же текстом платформа пропускает).
 * Возвращает реплику для ленты: «Прочитал 2 файла: …».
 */
export async function ingestFiles(ctx: AgentContext, state: InterviewState, names: string[]): Promise<string | null> {
  const read: string[] = [];
  const failed: string[] = [];
  for (const name of names) {
    if (state.ingested.includes(name)) continue;
    try {
      const { chunks } = await ctx.rag.addFile(name);
      let detail = `${chunks} ${plural(chunks, 'фрагмент', 'фрагмента', 'фрагментов')}`;
      if (TABLE_RE.test(name)) {
        const rows = await ctx.files.readTable(name).catch(() => []);
        if (rows.length) detail = `${rows.length} ${plural(rows.length, 'строка', 'строки', 'строк')}`;
      }
      state.ingested.push(name);
      read.push(`${name} (${detail})`);
    } catch (err) {
      ctx.log(`Файл ${name} не прочитан: ${(err as Error).message}`);
      failed.push(name);
    }
  }
  const parts: string[] = [];
  if (read.length) parts.push(`Прочитал ${read.length} ${plural(read.length, 'файл', 'файла', 'файлов')}: ${read.join(', ')}. Буду сверять ответы с ними.`);
  if (failed.length) parts.push(`Не смог извлечь текст из: ${failed.join(', ')}. Если там важное — пришлите текстом.`);
  return parts.length ? parts.join(' ') : null;
}

/** Фрагмент платформы — до ~2800 знаков; короче не режем, иначе модель видит оборванные списки и делает ложные выводы. */
export const HIT_CHARS = 2800;

export function hitsPrompt(hits: Hit[]): string {
  return hits.map((h) => `[${h.docId}#${h.chunkIndex}] ${h.text.slice(0, HIT_CHARS)}`).join('\n\n');
}

/** Фрагменты документов по запросу; без документов поиск не вызывается. */
export async function searchDocs(ctx: AgentContext, state: InterviewState, query: string): Promise<Hit[]> {
  if (state.ingested.length === 0 || !query.trim()) return [];
  try {
    const hits = await ctx.rag.search(query.slice(0, 2000), { k: 6 });
    return hits.map((h) => ({ docId: h.docId, chunkIndex: h.chunkIndex, text: h.text }));
  } catch (err) {
    ctx.log(`Поиск по документам не удался: ${(err as Error).message}`);
    return [];
  }
}

/** Похоже на ТЗ, выпущенное этим агентом: служебный блок или большинство заголовков разделов. */
export function looksLikeOwnTz(text: string): boolean {
  if (parseServiceBlock(text)) return true;
  const found = TZ_SECTIONS.filter((s) => text.includes(s.title)).length;
  return found >= 7;
}

export function isTzCandidate(name: string): boolean {
  return TZ_FILE_RE.test(name);
}

export interface RestoredTz {
  facts: Fact[];
  openQuestions: OpenQuestion[];
  version: number;
  /** Полное состояние из служебного блока, если оно было. */
  state?: InterviewState;
  /** Ручные правки текста MD после выпуска (строки «Добавлено/Удалено (раздел): …»): в блоке их нет. */
  edits: string[];
}

/** Ручные правки как текст правки для разбора моделью (тот же путь, что правки словами на шаге проверки). */
export function editsAsRequest(file: string, edits: string[]): string {
  return `Аналитик исправил текст ТЗ в файле ${file}. Изменённые строки:\n${edits.map((e) => `- ${e}`).join('\n')}`;
}

const RESTORE_SYSTEM = `Ты переводишь текст технического задания на ИИ-агента обратно в список фактов по разделам.
Верни JSON: {"facts": [{"section": "id раздела", "itemKey": "ключ пункта или null", "text": "факт одной фразой"}], "openQuestions": [{"section": "id раздела", "text": "вопрос", "reason": "почему важно"}]}
Разделы: ${SECTION_ORDER.join(', ')}. Записывай только то, что есть в тексте; ничего не добавляй.`;

/**
 * Читает прежнюю версию ТЗ: MD со служебным блоком — без модели, а ручные правки текста над блоком возвращаются списком;
 * иначе (DOCX, MD без блока) — разбор текста моделью.
 */
export async function restoreTz(ctx: AgentContext, name: string): Promise<RestoredTz | null> {
  const text = await ctx.files.readText(name).catch((err: Error) => {
    ctx.log(`Файл ${name} не прочитан: ${err.message}`);
    return '';
  });
  if (!text.trim()) return null;
  const block = readServiceBlock(text);
  if (block) {
    const { state } = block;
    const edits = block.visibleText === undefined ? [] : textEdits(block.visibleText, stripServiceBlock(text));
    return { facts: state.facts, openQuestions: state.openQuestions, version: state.version, state, edits };
  }
  if (!looksLikeOwnTz(text)) return null;

  const version = Number(/Версия:\s*(\d+)/.exec(text)?.[1] ?? 0);
  const result = await chatJson(
    ctx.llm,
    [
      { role: 'system', content: RESTORE_SYSTEM },
      { role: 'user', content: text.slice(0, 60_000) },
    ],
    { model: 'smart', temperature: 0.1, maxTokens: 4000, signal: ctx.signal, retries: 2 },
  );
  if (!result.ok) {
    ctx.log(`Прежняя версия не разобрана: ${result.reason}`);
    return null;
  }
  const isSection = (v: unknown): v is SectionId => typeof v === 'string' && (SECTION_ORDER as string[]).includes(v);
  const facts: Fact[] = [];
  const openQuestions: OpenQuestion[] = [];
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);
  for (const f of list(result.value.facts)) {
    const t = asString(f.text, 500);
    if (!t || !isSection(f.section) || unsupported(t, text).length > 0) continue;
    const key = asString(f.itemKey, 100);
    facts.push({ id: `f${facts.length + 1}`, section: f.section, itemKey: checklistItem(key) ? key : undefined, text: t, source: { file: name, chunkId: '0' } });
  }
  for (const q of list(result.value.openQuestions)) {
    const t = asString(q.text, 400);
    if (!t || !isSection(q.section)) continue;
    openQuestions.push({ id: `q${openQuestions.length + 1}`, section: q.section, text: t, blocker: isBlockerSection(q.section), reason: asString(q.reason, 300) || 'Не выяснено' });
  }
  return { facts, openQuestions, version, edits: [] };
}

/** Состояние продолжения из прежней версии: факты, открытые вопросы и нумерация версий сохраняются. */
export function stateFromPrevious(task: string, restored: RestoredTz): InterviewState {
  const base = initState(task);
  const prev = restored.state;
  const state: InterviewState = {
    ...base,
    facts: restored.facts,
    openQuestions: restored.openQuestions,
    contradictions: prev?.contradictions ?? [],
    history: prev?.history ?? [],
    askedTerms: prev?.askedTerms ?? [],
    version: restored.version,
    sections: prev?.sections ?? base.sections,
    previousLoaded: true,
  };
  state.lastReleased = { facts: state.facts, openQuestions: state.openQuestions, contradictions: state.contradictions, version: state.version, history: state.history };
  refreshSections(state);
  return state;
}
