import type { AgentContext } from '@office/agent-sdk';
import { hitsPrompt } from './documents.js';
import { asksForbidden, unsupported } from './guard.js';
import { CHECKLIST, checklistItem, findTechTerms } from './knowledge/index.js';
import { asString, chatJson } from './llmJson.js';
import { isBlockerSection, isItemClosed, nextId } from './state.js';
import {
  SECTION_ORDER,
  SECTION_TITLES,
  type Fact,
  type InterviewState,
  type OpenQuestion,
  type SectionId,
  type Turn,
} from './types.js';

export interface Hit {
  docId: string;
  chunkIndex: number;
  text: string;
}

export interface Analysis {
  facts: Array<{ itemKey?: string; section: SectionId; text: string; source: Fact['source'] }>;
  updates: Array<{ id: string; text: string }>;
  removeIds: string[];
  openQuestions: Array<Omit<OpenQuestion, 'id'>>;
  contradictions: Array<{ a: string; b: string }>;
  resolvedContradiction?: string;
  vague: boolean;
  techTerm?: string;
  draftRequested: boolean;
  /** Только в режиме правок: что непонятно в запросе. */
  needsClarification?: string;
  /** Модель не ответила: ответ записан как есть. */
  degraded?: boolean;
}

const DRAFT_RE =
  /(?:собрать\s+черновик\s+по\s+тому|(?:собер(?:и|ите)|сформируй(?:те)?|сделай(?:те)?|давай(?:те)?\s+(?:(?:уже|сразу)\s+)?(?:собер[её]м|сделаем|сформируем))\s+(?:уже\s+|сразу\s+)?(?:черновик|тз)|хватит\s+вопросов)/iu;

export function wantsDraft(text: string): boolean {
  return DRAFT_RE.test(text);
}

/** Ответ без просьб собрать черновик и вопросов о сроках, цене и технологиях: только это может стать фактом. */
export function factualPart(answer: string): string {
  return answer
    .split(/(?<=[.!?…])\s+/u)
    .filter((s) => !wantsDraft(s) && asksForbidden(s).length === 0)
    .join(' ')
    .trim();
}

const isSection = (v: unknown): v is SectionId => typeof v === 'string' && (SECTION_ORDER as string[]).includes(v);

function checklistPrompt(): string {
  return CHECKLIST.map((i) => `- ${i.key} [${SECTION_TITLES[i.section]}${i.required ? ', обязательный' : ''}]: ${i.title}. Закрыт, если: ${i.doneWhen}`).join('\n');
}

function factsPrompt(state: InterviewState): string {
  if (state.facts.length === 0) return '(пока нет)';
  return state.facts.map((f) => `- ${f.id} [${f.itemKey ?? f.section}]: ${f.text}`).join('\n');
}

const SYSTEM = `Ты аналитик, который составляет техническое задание на ИИ-агента со слов заказчика (не технаря).
Разбери ответ заказчика и верни JSON:
{
  "facts": [{"itemKey": "ключ пункта чек-листа или null", "section": "id раздела", "text": "факт одной фразой", "source": "dialog" | {"file": "имя файла", "chunk": номер}}],
  "updates": [{"id": "id существующего факта", "text": "новая формулировка"}],
  "removeIds": ["id фактов, которые заказчик отменил"],
  "openQuestions": [{"itemKey": "ключ или null", "section": "id раздела", "text": "что не выяснено", "reason": "почему важно для разработки"}],
  "contradictions": [{"a": "одно утверждение", "b": "противоречащее ему"}],
  "resolvedContradiction": "id противоречия, если ответ его снимает, иначе null",
  "vague": true|false,
  "techTerm": "технический термин из ответа, бизнес-смысл которого неясен, иначе null",
  "draftRequested": true|false
}
Правила:
- Записывай только то, что сказал заказчик или что прямо есть во фрагментах документов. Ничего не додумывай: ни чисел, ни названий систем, ни сроков.
- Факт может закрывать любой пункт чек-листа, не только тот, о котором спрашивали: заказчик часто отвечает наперёд.
- Если факт взят из фрагмента документа, укажи source с файлом и номером фрагмента.
- vague = true, если ответ на текущий пункт слишком общий, чтобы записать его в ТЗ («ну, по-разному», «как обычно», «умный бот»).
- Противоречие — когда новый ответ расходится с уже записанным фактом или с документом.
- Сроки разработки, бюджет, выбор технологий в факты не записывай.
- Если заказчик просит собрать черновик сейчас, draftRequested = true.
- Ответ может ссылаться на варианты вопроса («обе», «первый», «все сразу»): записывай факт с полным текстом выбранных вариантов.
- section — один из: ${SECTION_ORDER.join(', ')}.`;

const EDIT_SYSTEM = `${SYSTEM}
Сейчас заказчик правит готовый черновик ТЗ. Переведи его правку в изменения фактов: updates для изменённых, removeIds для отменённых, facts для новых.
Если правка непонятна и её нельзя применить, верни "needsClarification": "один уточняющий вопрос простым языком", иначе null.`;

function optionsPrompt(options: string[]): string {
  return options.length ? `\nВарианты ответа, которые видел заказчик:\n${options.map((o, i) => `${i + 1}. ${o}`).join('\n')}` : '';
}

export async function analyzeAnswer(
  ctx: AgentContext,
  state: InterviewState,
  turn: Turn,
  answer: string,
  hits: Hit[],
  mode: 'interview' | 'edit' = 'interview',
): Promise<Analysis> {
  const item = turn.itemKey ? checklistItem(turn.itemKey) : undefined;
  const contradictions = state.contradictions.filter((c) => c.status === 'open');
  const user = [
    `Задача заказчика: ${state.task}`,
    `Чек-лист:\n${checklistPrompt()}`,
    `Уже записанные факты:\n${factsPrompt(state)}`,
    contradictions.length ? `Открытые противоречия:\n${contradictions.map((c) => `- ${c.id}: «${c.a}» / «${c.b}»`).join('\n')}` : '',
    hits.length ? `Фрагменты документов заказчика:\n${hitsPrompt(hits)}` : '',
    mode === 'edit'
      ? `Правка заказчика к черновику: ${answer}`
      : `Раздел: ${turn.section ? SECTION_TITLES[turn.section] : '—'}${item ? `; пункт ${item.key}: ${item.title}` : ''}\nВопрос агента: ${turn.question}${optionsPrompt(turn.options)}\nОтвет заказчика: ${answer}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const result = await chatJson(
    ctx.llm,
    [
      { role: 'system', content: mode === 'edit' ? EDIT_SYSTEM : SYSTEM },
      { role: 'user', content: user },
    ],
    { model: 'smart', temperature: 0.1, maxTokens: 4000, signal: ctx.signal, retries: 2, complete: true },
  );
  if (!result.ok) {
    ctx.log(`Разбор ответа без модели: ${result.reason}`);
    return fallbackAnalysis(turn, answer, mode);
  }
  return parseAnalysis(result.value, turn, answer, state, mode);
}

/** Без модели ответ записывается как есть в текущий пункт. */
export function fallbackAnalysis(turn: Turn, answer: string, mode: 'interview' | 'edit'): Analysis {
  const text = factualPart(answer);
  const words = text.split(/\s+/).filter(Boolean).length;
  const section = turn.section ?? 'problem';
  return {
    facts: text ? [{ itemKey: turn.itemKey, section, text, source: 'dialog' }] : [],
    updates: [],
    removeIds: [],
    openQuestions: [],
    contradictions: [],
    vague: mode === 'interview' && text !== '' && words < 3 && !/\d/.test(text),
    draftRequested: wantsDraft(answer),
    degraded: true,
  };
}

function parseSource(raw: unknown): Fact['source'] {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const o = raw as Record<string, unknown>;
    const file = asString(o.file, 300);
    const chunk = Number(o.chunk ?? o.chunkId);
    if (file && Number.isFinite(chunk)) return { file, chunkId: String(chunk) };
  }
  return 'dialog';
}

function parseItemKey(raw: unknown): string | undefined {
  const key = asString(raw, 100);
  return key && checklistItem(key) ? key : undefined;
}

export function parseAnalysis(
  value: Record<string, unknown>,
  turn: Turn,
  answer: string,
  state: InterviewState,
  mode: 'interview' | 'edit',
): Analysis {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);
  const facts: Analysis['facts'] = [];
  for (const f of list(value.facts)) {
    const text = asString(f.text, 500);
    const itemKey = parseItemKey(f.itemKey);
    const section = isSection(f.section) ? f.section : itemKey ? checklistItem(itemKey)!.section : turn.section;
    if (text && section) facts.push({ itemKey, section, text, source: parseSource(f.source) });
  }
  const ids = new Set(state.facts.map((f) => f.id));
  const updates = list(value.updates)
    .map((u) => ({ id: asString(u.id, 20), text: asString(u.text, 500) }))
    .filter((u) => ids.has(u.id) && u.text);
  const removeIds = (Array.isArray(value.removeIds) ? value.removeIds : []).map((v) => asString(v, 20)).filter((id) => ids.has(id));
  const openQuestions: Analysis['openQuestions'] = [];
  for (const q of list(value.openQuestions)) {
    const text = asString(q.text, 400);
    const itemKey = parseItemKey(q.itemKey);
    const section = isSection(q.section) ? q.section : itemKey ? checklistItem(itemKey)!.section : turn.section;
    if (text && section) {
      openQuestions.push({ itemKey, section, text, blocker: isBlockerSection(section), reason: asString(q.reason, 300) || 'Без ответа разработчик не сможет реализовать раздел' });
    }
  }
  const contradictions = list(value.contradictions)
    .map((c) => ({ a: asString(c.a, 300), b: asString(c.b, 300) }))
    .filter((c) => c.a && c.b);
  const resolved = asString(value.resolvedContradiction, 20);
  const termFromModel = asString(value.techTerm, 80);
  const needs = mode === 'edit' ? asString(value.needsClarification, 400) : '';
  return {
    facts,
    updates,
    removeIds,
    openQuestions,
    contradictions,
    resolvedContradiction: state.contradictions.some((c) => c.id === resolved) ? resolved : undefined,
    vague: mode === 'interview' && value.vague === true,
    techTerm: termFromModel || undefined,
    draftRequested: value.draftRequested === true || wantsDraft(answer),
    needsClarification: needs || undefined,
  };
}

/**
 * Применяет разбор к состоянию. Код, а не модель, решает, что попадёт в факты:
 * утверждение с числом или названием системы, которых нет в ответе, документах или задаче, становится открытым вопросом.
 */
export function applyAnalysis(state: InterviewState, turn: Turn, answer: string, hits: Hit[], analysis: Analysis): void {
  const support = [state.task, answer, ...hits.map((h) => h.text), ...state.facts.map((f) => f.text)].join('\n');
  const known = new Set(state.ingested);

  for (const id of analysis.removeIds) state.facts = state.facts.filter((f) => f.id !== id);
  for (const u of analysis.updates) {
    const fact = state.facts.find((f) => f.id === u.id);
    if (!fact) continue;
    if (unsupported(u.text, support).length > 0) {
      addOpen(state, { section: fact.section, itemKey: fact.itemKey, text: `Уточнить: ${u.text}`, blocker: false, reason: 'В ответе нет подтверждения для числа или названия' });
    } else fact.text = u.text;
  }
  for (const f of analysis.facts) {
    const source = typeof f.source === 'object' && !known.has(f.source.file) ? 'dialog' : f.source;
    const missing = unsupported(f.text, support);
    if (missing.length > 0) {
      addOpen(state, {
        section: f.section,
        itemKey: f.itemKey,
        text: `Уточнить: ${f.text}`,
        blocker: false,
        reason: `Не подтверждено заказчиком: ${missing.join(', ')}`,
      });
      continue;
    }
    if (state.facts.some((x) => x.text === f.text)) continue;
    state.facts.push({ id: nextId('f', state.facts), section: f.section, itemKey: f.itemKey, text: f.text, source });
    // Ответ закрыл пункт — прежний открытый вопрос по нему снимается.
    if (f.itemKey) state.openQuestions = state.openQuestions.filter((q) => q.itemKey !== f.itemKey);
  }
  for (const q of analysis.openQuestions) {
    if (q.itemKey && state.facts.some((f) => f.itemKey === q.itemKey)) continue;
    addOpen(state, q);
  }
  for (const c of analysis.contradictions) {
    state.contradictions.push({ id: nextId('c', state.contradictions), a: c.a, b: c.b, status: 'open' });
  }
  if (analysis.resolvedContradiction) {
    const c = state.contradictions.find((x) => x.id === analysis.resolvedContradiction);
    if (c) {
      c.status = 'resolved';
      c.resolution = answer.trim().slice(0, 300);
    }
  }

  // Ответ по пункту, который модель не закрыла и не сочла расплывчатым, записывается как есть: пункт не задаётся повторно.
  const asIs = factualPart(answer);
  if (turn.kind === 'item' || turn.kind === 'clarify') {
    if (turn.itemKey && checklistItem(turn.itemKey) && !analysis.vague && !isItemClosed(state, turn.itemKey) && asIs) {
      state.facts.push({ id: nextId('f', state.facts), section: turn.section!, itemKey: turn.itemKey, text: asIs.slice(0, 500), source: 'dialog' });
    }
  }

  const codeTerm = findTechTerms(answer).map((t) => t.term).find((t) => !state.askedTerms.includes(t));
  const term = codeTerm ?? (analysis.techTerm && !state.askedTerms.includes(analysis.techTerm) ? analysis.techTerm : undefined);
  state.pendingTerm = term;
  state.lastVague = analysis.vague;
  if (analysis.draftRequested) state.draftRequested = true;
}

export function addOpen(state: InterviewState, q: Omit<OpenQuestion, 'id'>): void {
  if (state.openQuestions.some((x) => x.text === q.text || (q.itemKey && x.itemKey === q.itemKey && x.text === q.text))) return;
  state.openQuestions.push({ id: nextId('q', state.openQuestions), ...q });
}
