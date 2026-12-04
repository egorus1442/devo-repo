import type { Digest, Task } from './types';

/**
 * Защита от выдумок кодом: исполнитель, срок и числа в результате должны встречаться во входе.
 * Сопоставление по основам слов (русские окончания меняются: «разработчики» ↔ «разработчикам»).
 */

const STEM = 5;

/** Предлоги, союзы и «числа» в сроках и исполнителях («в мае», «до пятницы», «до 20 числа»): сами по себе ничего не утверждают. */
const STOP_WORDS = new Set(['в', 'во', 'на', 'до', 'к', 'ко', 'по', 'с', 'со', 'за', 'от', 'из', 'и', 'не', 'у', 'о', 'об', 'число', 'числа', 'числу', 'числе']);

export function normalize(text: string): string {
  return text.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function wordsOf(text: string): string[] {
  const normalized = normalize(text);
  return normalized ? normalized.split(' ') : [];
}

function commonPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i;
}

/**
 * Слово есть во входе.
 * Длинное (от 4 букв): совпадают первые `min(5, длина)` букв, а слово входа не короче этой основы (русские окончания меняются:
 * «разработчики» ↔ «разработчикам», но «олег» ≠ «оле»). Короткое (2–3 буквы: «Ян», «ИТ», «мая») — целиком или с одной
 * изменённой/добавленной буквой на конце («Яна», «мае»), без сравнения по префиксу.
 */
function present(word: string, sourceWords: string[]): boolean {
  if (word.length <= 3) {
    return sourceWords.some(
      (s) => s === word || (word.length === 3 && s.length === 3 && commonPrefix(word, s) >= 2) || (word.length === 2 && s.length === 3 && s.startsWith(word)),
    );
  }
  const need = Math.min(STEM, word.length);
  return sourceWords.some((s) => s.length >= need && commonPrefix(word, s) >= need);
}

// ───────────── Числа: цифры, римские цифры и числительные словами (0–999 с составными, тысячи, миллионы) ─────────────

type Magnitude = 1 | 2 | 3;

interface WordNumber {
  value: number;
  /** Разряд: единицы и «-надцать» (1), десятки (2), сотни (3). Внутри числа разряды идут по убыванию. */
  magnitude: Magnitude;
  /** «один/одна/одно»: это ещё и местоимение («одно из решений»), поэтому сама по себе не доказательство числа. */
  soft?: boolean;
}

const magnitudeOf = (value: number): Magnitude => (value >= 100 ? 3 : value >= 20 ? 2 : 1);

const teen = (stem: string): string[] => [`${stem}ь`, `${stem}и`, `${stem}ью`];

/** Количественные числительные: формы целиком (по основе «три» совпало бы с «требуя», «сто» — со «стол»). */
const CARDINALS: Array<[number, string[]]> = [
  [1, ['один', 'одна', 'одно', 'одну', 'одного', 'одному', 'одним', 'одной', 'одном', 'одни', 'одних', 'одними']],
  [2, ['два', 'две', 'двух', 'двум', 'двумя', 'двое']],
  [3, ['три', 'трех', 'трем', 'тремя', 'трое']],
  [4, ['четыре', 'четырех', 'четырем', 'четырьмя', 'четверо']],
  [5, ['пять', 'пяти', 'пятью']],
  [6, ['шесть', 'шести', 'шестью']],
  [7, ['семь', 'семи', 'семью']],
  [8, ['восемь', 'восьми', 'восемью']],
  [9, ['девять', 'девяти', 'девятью']],
  [10, ['десять', 'десяти', 'десятью']],
  [11, teen('одиннадцат')],
  [12, teen('двенадцат')],
  [13, teen('тринадцат')],
  [14, teen('четырнадцат')],
  [15, teen('пятнадцат')],
  [16, teen('шестнадцат')],
  [17, teen('семнадцат')],
  [18, teen('восемнадцат')],
  [19, teen('девятнадцат')],
  [20, teen('двадцат')],
  [30, teen('тридцат')],
  [40, ['сорок', 'сорока']],
  [50, ['пятьдесят', 'пятидесяти', 'пятьюдесятью']],
  [60, ['шестьдесят', 'шестидесяти', 'шестьюдесятью']],
  [70, ['семьдесят', 'семидесяти', 'семьюдесятью']],
  [80, ['восемьдесят', 'восьмидесяти', 'восемьюдесятью']],
  [90, ['девяносто', 'девяноста']],
  [100, ['сто', 'ста']],
  [200, ['двести', 'двухсот', 'двумстам', 'двумястами', 'двухстах']],
  [300, ['триста', 'трехсот', 'тремстам', 'тремястами', 'трехстах']],
  [400, ['четыреста', 'четырехсот', 'четыремстам', 'четырьмястами', 'четырехстах']],
  [500, ['пятьсот', 'пятисот', 'пятистам', 'пятьюстами', 'пятистах']],
  [600, ['шестьсот', 'шестисот', 'шестистам', 'шестьюстами', 'шестистах']],
  [700, ['семьсот', 'семисот', 'семистам', 'семьюстами', 'семистах']],
  [800, ['восемьсот', 'восьмисот', 'восьмистам', 'восемьюстами', 'восьмистах']],
  [900, ['девятьсот', 'девятисот', 'девятистам', 'девятьюстами', 'девятистах']],
];

const WORD_NUMBERS = new Map<string, WordNumber>(
  CARDINALS.flatMap(([value, forms]) => forms.map((form) => [form, { value, magnitude: magnitudeOf(value), ...(value === 1 ? { soft: true } : {}) }] as const)),
);

/** Порядковые: основа + падежное окончание, чтобы не цеплять «вторник» и «пятницу». */
const ORDINAL_STEMS: Array<[number, string]> = [
  [1, 'перв'], [2, 'втор'], [3, 'трет'], [4, 'четверт'], [5, 'пят'], [6, 'шест'], [7, 'седьм'], [8, 'восьм'], [9, 'девят'], [10, 'десят'],
  [11, 'одиннадцат'], [12, 'двенадцат'], [13, 'тринадцат'], [14, 'четырнадцат'], [15, 'пятнадцат'], [16, 'шестнадцат'], [17, 'семнадцат'],
  [18, 'восемнадцат'], [19, 'девятнадцат'], [20, 'двадцат'], [30, 'тридцат'], [40, 'сороков'], [50, 'пятидесят'], [60, 'шестидесят'],
  [70, 'семидесят'], [80, 'восьмидесят'], [90, 'девяност'], [100, 'сот'], [200, 'двухсот'], [300, 'трехсот'], [400, 'четырехсот'],
  [500, 'пятисот'], [600, 'шестисот'], [700, 'семисот'], [800, 'восьмисот'], [900, 'девятисот'],
];
const ORDINAL_ENDING = '(?:ый|ой|ая|ое|ые|ого|ому|ым|ых|ую|ом|ыми)';
/** «Третий» склоняется с мягким знаком: третья, третьего, третьим… */
const THIRD_ENDING = '(?:ий|ья|ье|ьи|ьего|ьему|ьим|ьей|ьем|ью|ьих|ьими)';
const ORDINALS = ORDINAL_STEMS.map(([value, stem]) => ({ value, regex: new RegExp(`^${stem}${value === 3 ? THIRD_ENDING : ORDINAL_ENDING}$`) }));

/** Множители: «пять тысяч», «миллион», «1 млн». */
const MULTIPLIERS: Array<[number, RegExp]> = [
  [1_000, /^(?:тысяч(?:а|и|у|е|ей|ам|ами|ах)?|тыс)$/],
  [1_000_000, /^(?:миллион(?:а|ов|у|е|ом|ам|ами|ах)?|млн)$/],
  [1_000_000_000, /^(?:миллиард(?:а|ов|у|е|ом|ам|ами|ах)?|млрд)$/],
];

/** Слово похоже на числительное, даже если не разобралось (редкая форма, ошибка распознавания): его пункт выдумкой не считаем. */
const NUMERAL_LIKE =
  /^(?:одиннадц|двенадц|тринадц|четырнадц|пятнадц|шестнадц|семнадц|восемнадц|девятнадц|двадц|тридц|сорок|девяност|девяно|пятидес|шестидес|семидес|восьмидес|пятьдес|шестьдес|семьдес|восемьдес|двухсот|трехсот|четырехсот|пятисот|шестисот|семисот|восьмисот|девятисот|двест|трист|четыреста|пятьсот|шестьсот|семьсот|восемьсот|девятьсот|тысяч|миллион|миллиард)\p{L}*$/u;

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10 };

function romanValue(roman: string): number {
  let total = 0;
  for (let i = 0; i < roman.length; i += 1) {
    const cur = ROMAN[roman[i]!]!;
    const next = ROMAN[roman[i + 1] ?? ''] ?? 0;
    total += cur < next ? -cur : cur;
  }
  return total;
}

function wordNumber(word: string): WordNumber | null {
  const cardinal = WORD_NUMBERS.get(word);
  if (cardinal) return cardinal;
  const ordinal = ORDINALS.find((o) => o.regex.test(word));
  return ordinal ? { value: ordinal.value, magnitude: magnitudeOf(ordinal.value) } : null;
}

function multiplierOf(word: string): number | null {
  return MULTIPLIERS.find(([, regex]) => regex.test(word))?.[0] ?? null;
}

/** Число в тексте: границы в исходной строке и значение (`null` — похоже на числительное, но не разобрано). */
export interface NumberSpan {
  start: number;
  end: number;
  value: number | null;
  /** Одиночное «один/одна/одно». */
  soft: boolean;
}

interface Token {
  raw: string;
  word: string;
  start: number;
  end: number;
}

/** Числа и числительные в тексте с позициями; составные («двадцать пять», «сто двадцатого», «пять тысяч») — одним числом. */
export function numberSpans(text: string): NumberSpan[] {
  const tokens: Token[] = [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({
    raw: m[0],
    word: m[0].toLowerCase().replace(/ё/g, 'е'),
    start: m.index,
    end: m.index + m[0].length,
  }));
  // Числа не склеиваются через знаки препинания: «до двадцати. Пять человек» — два числа.
  const joined = (a: Token, b: Token): boolean => /^[\s\-–—]+$/.test(text.slice(a.end, b.start));

  const spans: NumberSpan[] = [];
  let group: { start: number; end: number; total: number; current: number; last: number; soft: boolean; tokens: number } | null = null;
  const flush = (): void => {
    if (group) spans.push({ start: group.start, end: group.end, value: group.total + group.current, soft: group.soft && group.tokens === 1 });
    group = null;
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    const prev = tokens[i - 1];
    if (group && prev && !joined(prev, token)) flush();

    if (/^\d+$/.test(token.word)) {
      flush();
      const next = tokens[i + 1];
      const mult = next && joined(token, next) ? multiplierOf(next.word) : null;
      spans.push({ start: token.start, end: mult ? next!.end : token.end, value: Number(token.word) * (mult ?? 1), soft: false });
      if (mult) i += 1;
      continue;
    }
    if (/^[IVX]{1,5}$/.test(token.raw)) {
      flush();
      spans.push({ start: token.start, end: token.end, value: romanValue(token.raw), soft: false });
      continue;
    }

    const mult = multiplierOf(token.word);
    if (mult !== null) {
      if (!group) group = { start: token.start, end: token.end, total: 0, current: 0, last: 4, soft: false, tokens: 0 };
      group.total += (group.current || 1) * mult;
      group.current = 0;
      group.last = 4;
      group.end = token.end;
      group.soft = false;
      group.tokens += 1;
      continue;
    }

    const num = wordNumber(token.word);
    if (num) {
      if (group && num.magnitude >= group.last) flush();
      if (!group) group = { start: token.start, end: token.end, total: 0, current: 0, last: 4, soft: true, tokens: 0 };
      group.current += num.value;
      group.last = num.magnitude;
      group.end = token.end;
      group.soft = group.soft && Boolean(num.soft);
      group.tokens += 1;
      continue;
    }

    flush();
    if (NUMERAL_LIKE.test(token.word)) spans.push({ start: token.start, end: token.end, value: null, soft: false });
  }
  flush();
  return spans;
}

/** Числа в тексте. Одиночное «один/одна/одно» входит, только если `includeSoft` (во входе — да, в результате — нет). */
export function numbersIn(text: string, includeSoft = true): Set<number> {
  const values = new Set<number>();
  for (const span of numberSpans(text)) {
    if (span.value !== null && (includeSoft || !span.soft)) values.add(span.value);
  }
  return values;
}

/** Конец числа вместе с падежным хвостом через дефис: «25-го», «II-й». */
function spanEnd(text: string, span: NumberSpan): number {
  const tail = /^[-–]\p{L}{1,3}(?![\p{L}\p{N}])/u.exec(text.slice(span.end));
  return span.end + (tail ? tail[0].length : 0);
}

/** Текст без выбранных чисел (с их хвостами) и лишних пробелов. */
function withoutSpans(text: string, spans: NumberSpan[]): string {
  let out = '';
  let pos = 0;
  for (const span of spans) {
    out += text.slice(pos, span.start);
    pos = spanEnd(text, span);
  }
  out += text.slice(pos);
  return out.replace(/\s+([,.;:!?])/g, '$1').replace(/\s{2,}/g, ' ').trim();
}

export interface Dropped {
  field: string;
  /** Исходный текст пункта или поля, которое убрано или поправлено. */
  value: string;
}

export interface GuardResult {
  digest: Digest;
  /** Что убрано или поправлено как не подтверждённое входом (для журнала и пометки в результате прогона). */
  dropped: Dropped[];
}

/**
 * `source` — только то, что сказал или написал пользователь (текст и расшифровки), без служебных подписей.
 * - `who`/`due`: каждое слово (кроме предлогов) и число должны быть во входе, иначе поле обнуляется;
 * - `tasks.what`: число, которого нет во входе, вырезается, задача остаётся;
 * - остальные пункты с таким числом выбрасываются.
 * Число проверяется по значению («двадцатого» = 20 = «20-го»); слово, похожее на числительное, но не разобранное, выдумкой не считается.
 */
export function guardDigest(digest: Digest, source: string): GuardResult {
  const sourceWords = [...new Set(wordsOf(source))];
  const sourceNumbers = numbersIn(source);
  const dropped: Dropped[] = [];

  const unconfirmed = (value: string): NumberSpan[] =>
    numberSpans(value).filter((span) => span.value !== null && !span.soft && !sourceNumbers.has(span.value));
  const numbersOk = (value: string): boolean => unconfirmed(value).length === 0;
  const wordsOk = (value: string): boolean => {
    // Числа и их падежные хвосты («25-го») проверяются отдельно, по значению.
    const words = wordsOf(withoutSpans(value, numberSpans(value))).filter((w) => !STOP_WORDS.has(w));
    return words.every((w) => present(w, sourceWords));
  };

  const seen = new Set<string>();
  const keep = (field: string, items: string[]): string[] =>
    items.filter((item) => {
      const key = normalize(item);
      if (!key || seen.has(`${field}:${key}`)) return false;
      if (!numbersOk(item)) {
        dropped.push({ field, value: item });
        return false;
      }
      seen.add(`${field}:${key}`);
      return true;
    });

  const guardField = (task: Task, field: 'who' | 'due'): string | null => {
    const value = task[field];
    if (!value) return null;
    if (wordsOk(value) && numbersOk(value)) return value;
    dropped.push({ field: `tasks.${field}`, value });
    return null;
  };

  const tasks: Task[] = [];
  for (const task of digest.tasks) {
    let what = task.what;
    const bad = unconfirmed(what);
    if (bad.length > 0) {
      dropped.push({ field: 'tasks', value: what });
      what = withoutSpans(what, bad);
      // От задачи осталось меньше двух слов — смысла в ней уже нет.
      if (wordsOf(what).length < 2) continue;
    }
    const key = normalize(what);
    if (!key || seen.has(`tasks:${key}`)) continue;
    seen.add(`tasks:${key}`);
    tasks.push({ what, who: guardField(task, 'who'), due: guardField(task, 'due') });
  }

  return {
    digest: {
      empty: digest.empty,
      summary: keep('summary', digest.summary),
      tasks,
      ideas: keep('ideas', digest.ideas),
      risks: keep('risks', digest.risks),
      unclear: keep('unclear', digest.unclear),
      questions: keep('questions', digest.questions),
    },
    dropped,
  };
}
