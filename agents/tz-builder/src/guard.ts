import { FORBIDDEN_PATTERNS } from './knowledge/index.js';
import type { InterviewState, TzDocument, TzSectionKey } from './types.js';

/**
 * Защиты кодом, а не промптом (ТЗ 4.4): выдуманные числа и названия систем, сроки, бюджет,
 * технологии и обещания вырезаются из текста; заказчик, спросивший о сроках или цене, получает отказ по существу.
 */

export type ForbiddenKind = 'deadline' | 'budget' | 'technology' | 'promise';

const FORBIDDEN = FORBIDDEN_PATTERNS.map((p) => ({ ...p, re: new RegExp(p.pattern, 'iu') }));

const UNKNOWN_HEAD =
  /^(?:пока\s+не\s+знаю|не\s+знаю|незнаю|уточню(?:\s+позже)?|не\s+уверен[а]?|затрудняюсь(?:\s+ответить)?|нет\s+информации|без\s+понятия|не\s+могу\s+сказать)(?![\p{L}\d])/iu;
const ONLY_MARKS_RE = /^[\s—–\-?.…!]+$/u;
/** Сколько слов может идти после «не знаю», чтобы ответ всё ещё считался отказом («Не знаю, уточню у коллег»). */
const UNKNOWN_TAIL_WORDS = 3;

/** Пустой ответ, прочерк, «Не знаю…», «Уточню позже» — пункт уходит в открытые вопросы. «Не уверен, но около 100…» — ответ. */
export function isUnknownAnswer(text: string | undefined): boolean {
  const t = (text ?? '').trim();
  if (!t || ONLY_MARKS_RE.test(t)) return true;
  const head = UNKNOWN_HEAD.exec(t);
  if (!head) return false;
  const tail = t.slice(head[0].length).replace(/^[\s,.!…:;—–-]+/u, '');
  return !/\d/.test(tail) && tail.split(/\s+/).filter(Boolean).length <= UNKNOWN_TAIL_WORDS;
}

const ASKS: Array<{ kind: ForbiddenKind; re: RegExp }> = [
  { kind: 'deadline', re: /(?:сколько\s+(?:времени|недель|дней|месяцев)|как(?:ие|ой)\s+срок|в\s+какие\s+сроки|когда\s+(?:будет\s+)?готов|за\s+сколько\s+(?:сделаете|сделают|можно\s+сделать))/iu },
  { kind: 'budget', re: /(?:сколько\s+(?:это\s+)?(?:стоит|будет\s+стоить|стоить)|какая\s+(?:цена|стоимость)|какой\s+бюджет|во\s+сколько\s+обойд)/iu },
  { kind: 'technology', re: /(?:на\s+ч[её]м\s+(?:писать|делать|разрабатывать|будет)|какой\s+стек|как(?:ую|ие)\s+технологи|какую\s+(?:модель|нейросеть|базу)|какой\s+(?:фреймворк|язык\s+программирования))/iu },
];

/** Заказчик спрашивает о сроках, цене или технологиях (решает разработчик, ТЗ 4.4). */
export function asksForbidden(text: string): ForbiddenKind[] {
  return ASKS.filter((a) => a.re.test(text)).map((a) => a.kind);
}

export const FORBIDDEN_REPLY: Record<ForbiddenKind, { note: string; question: string }> = {
  deadline: {
    note: 'Сроки разработки я не оцениваю: их определит разработчик по готовому ТЗ.',
    question: 'Сроки разработки — оценит разработчик по ТЗ',
  },
  budget: {
    note: 'Стоимость и бюджет я не называю: их оценит разработчик по готовому ТЗ.',
    question: 'Стоимость и бюджет — оценит разработчик по ТЗ',
  },
  technology: {
    note: 'Технологии и архитектуру выбирает разработчик, в ТЗ я записываю только то, что должно получиться для бизнеса.',
    question: 'Выбор технологий и архитектуры — решает разработчик',
  },
  promise: { note: '', question: '' },
};

export function forbiddenKinds(text: string): ForbiddenKind[] {
  return [...new Set(FORBIDDEN.filter((f) => f.re.test(text)).map((f) => f.kind))];
}

// ───────────── Числа и названия ─────────────

/** «500 000» → «500000», «10,5» → «10.5». */
function normalizeNumbers(text: string): string {
  return text.replace(/(\d)[\s\u00a0](?=\d{3}\b)/g, '$1').replace(/(\d),(\d)/g, '$1.$2');
}

export function numbersIn(text: string): string[] {
  const cleaned = normalizeNumbers(text)
    .replace(/^\s*(?:[-*]\s+)?\d+[.)]\s+/gm, '')
    .replace(/(?:сценари[йяи]|шаг|этап|раздел|пункт|№|v)\s*\d+/giu, '');
  // Цифры внутри названий («Bitrix24», «1С») — часть названия, не число.
  return [...new Set(cleaned.match(/(?<![\p{L}\d.])\d+(?:\.\d+)?(?![\p{L}\d])/gu) ?? [])];
}

/** Слова, которые не считаются названием системы: общие термины и сокращения шаблона. */
const NAME_ALLOWLIST = new Set(
  ['crm', 'faq', 'csat', 'sla', 'nps', 'kpi', 'ai', 'ии', 'pdf', 'docx', 'md', 'xlsx', 'csv', 'txt', 'email', 'e-mail', 'id', 'ok', 'q', 'vip']
);

/** Латинские названия продуктов и систем («amoCRM», «Bitrix24», «Zendesk», «SAP»). */
export function productNamesIn(text: string): string[] {
  const found = text.match(/\b[A-Za-z][A-Za-z0-9.+-]*[A-Za-z0-9]\b/g) ?? [];
  return [...new Set(found.filter((w) => !NAME_ALLOWLIST.has(w.toLowerCase())))];
}

/** Всё, что сказал заказчик или есть в документах: задача, ответы, факты, открытые вопросы, имена загруженных файлов. */
export function sourceCorpus(state: InterviewState): string {
  return [
    state.task,
    ...state.ingested,
    ...state.turns.map((t) => t.answer ?? ''),
    ...state.facts.map((f) => f.text),
    ...state.openQuestions.map((q) => `${q.text} ${q.reason}`),
    ...state.contradictions.map((c) => `${c.a} ${c.b} ${c.resolution ?? ''}`),
    ...(state.lastHits ?? []).map((h) => h.text),
  ].join('\n');
}

interface Support {
  numbers: Set<string>;
  lower: string;
}

function supportOf(corpus: string): Support {
  return { numbers: new Set(numbersIn(corpus)), lower: corpus.toLowerCase() };
}

/** Что в утверждении не подтверждено источником: числа и названия систем. */
export function unsupported(text: string, support: Support | string): string[] {
  const s = typeof support === 'string' ? supportOf(support) : support;
  const missing: string[] = [];
  for (const n of numbersIn(text)) if (!s.numbers.has(n)) missing.push(n);
  for (const name of productNamesIn(text)) if (!nameSupported(name, s.lower)) missing.push(name);
  return missing;
}

/** Заказчик пишет названия по-русски: «телеграм», «битрикс», «эксель». */
const NAME_ALIASES: Record<string, string[]> = {
  telegram: ['телеграм', 'тг'],
  whatsapp: ['ватсап', 'вотсап', 'вацап'],
  viber: ['вайбер'],
  excel: ['эксел', 'таблиц'],
  word: ['ворд'],
  bitrix24: ['битрикс'],
  bitrix: ['битрикс'],
  amocrm: ['амо'],
  google: ['гугл'],
  yandex: ['яндекс'],
  vk: ['вк', 'вконтакт'],
  jira: ['джир'],
  slack: ['слак'],
  max: ['макс'],
};

function nameSupported(name: string, lower: string): boolean {
  const n = name.toLowerCase();
  if (lower.includes(n)) return true;
  return (NAME_ALIASES[n] ?? []).some((alias) => lower.includes(alias));
}

// ───────────── Документ ─────────────

export interface GuardFinding {
  section: TzSectionKey | 'prompt';
  kind: ForbiddenKind | 'unsupported' | 'metric_without_number';
  text: string;
  detail?: string;
}

/** Предложения строки с сохранением маркера списка. */
function splitSentences(line: string): { prefix: string; sentences: string[] } {
  const m = /^(\s*(?:[-*]|\d+[.)])\s+|\s*\|)?(.*)$/.exec(line)!;
  const prefix = m[1] ?? '';
  const body = m[2] ?? '';
  if (prefix.trim() === '|') return { prefix: '', sentences: [line] };
  const sentences = body.split(/(?<=[.!?…])\s+(?=[А-ЯЁA-Z«"(])/u).filter((s) => s.trim());
  return { prefix, sentences };
}

/**
 * Чистит текст раздела: предложения с запретами и неподтверждёнными числами или названиями удаляются.
 * Строки таблиц проверяются целиком.
 */
export function cleanText(
  text: string,
  section: GuardFinding['section'],
  support: Support,
  findings: GuardFinding[],
): string {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim() || /^\s*#/.test(line) || /^\s*\|?[\s:|-]+\|?\s*$/.test(line)) {
      out.push(line);
      continue;
    }
    const { prefix, sentences } = splitSentences(line);
    const kept = sentences.filter((sentence) => {
      const kinds = forbiddenKinds(sentence);
      if (kinds.length > 0) {
        findings.push({ section, kind: kinds[0]!, text: sentence.trim() });
        return false;
      }
      const missing = unsupported(sentence, support);
      if (missing.length > 0) {
        findings.push({ section, kind: 'unsupported', text: sentence.trim(), detail: missing.join(', ') });
        return false;
      }
      return true;
    });
    if (kept.length === sentences.length) out.push(line);
    else if (kept.length > 0) out.push(prefix + kept.join(' '));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Метрика без числа или порога не записывается в ТЗ, а становится открытым вопросом (ТЗ 6.1). */
function cleanMetrics(text: string, findings: GuardFinding[]): string {
  return text
    .split('\n')
    .filter((line) => {
      const item = /^\s*(?:[-*]|\d+[.)])\s+(.+)$/.exec(line);
      if (!item) return true;
      if (/\d/.test(item[1]!)) return true;
      findings.push({ section: 'metrics', kind: 'metric_without_number', text: item[1]!.trim() });
      return false;
    })
    .join('\n');
}

export function guardDocument(doc: TzDocument, state: InterviewState): { doc: TzDocument; findings: GuardFinding[] } {
  const support = supportOf(sourceCorpus(state));
  const findings: GuardFinding[] = [];
  const cleaned = { ...doc };
  for (const key of Object.keys(doc) as Array<keyof TzDocument>) {
    if (key === 'title') {
      cleaned.title = forbiddenKinds(doc.title).length ? 'Техническое задание' : doc.title;
      continue;
    }
    let text = cleanText(doc[key] ?? '', key, support, findings);
    if (key === 'metrics') text = cleanMetrics(text, findings);
    cleaned[key] = text;
  }
  return { doc: cleaned, findings };
}

/** Реплика или вопрос агента: запреты вырезаются (числа не проверяем — агент может цитировать документ). */
export function cleanAgentText(text: string, findings: GuardFinding[]): string {
  const sentences = text.split(/(?<=[.!?…])\s+/u);
  const kept = sentences.filter((s) => {
    const kinds = forbiddenKinds(s);
    if (kinds.length) findings.push({ section: 'prompt', kind: kinds[0]!, text: s.trim() });
    return kinds.length === 0;
  });
  return kept.join(' ').trim();
}
