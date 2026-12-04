import type { Digest, Task } from './types';

/**
 * Защита от выдумок кодом: исполнитель, срок и числа в результате должны встречаться во входе.
 * Сопоставление по основам слов (русские окончания меняются: «разработчики» ↔ «разработчикам»).
 */

/** Слова короче не проверяются: предлоги и частицы («до», «к», «по») есть в любом тексте. */
const MIN_WORD = 4;
const STEM = 5;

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

/** Слово есть во входе, если совпадают первые `min(5, длины слов)` букв. */
function present(word: string, sourceWords: string[]): boolean {
  return sourceWords.some((s) => {
    const need = Math.min(STEM, word.length, s.length);
    return need >= 3 && commonPrefix(word, s) >= need;
  });
}

/** Количественные числительные (кроме «один/одна/одно»: это ещё и местоимение — «одно из решений»): формы целиком (по основе «три» совпало бы с «требуя», «сто» — со «стол»). */
const CARDINALS: Record<number, string[]> = {
  2: ['два', 'две', 'двух', 'двум', 'двумя'],
  3: ['три', 'трех', 'трем', 'тремя'],
  4: ['четыре', 'четырех', 'четырем', 'четырьмя'],
  5: ['пять', 'пяти', 'пятью'],
  6: ['шесть', 'шести', 'шестью'],
  7: ['семь', 'семи', 'семью'],
  8: ['восемь', 'восьми', 'восемью'],
  9: ['девять', 'девяти', 'девятью'],
  10: ['десять', 'десяти', 'десятью'],
  11: ['одиннадцать', 'одиннадцати'],
  12: ['двенадцать', 'двенадцати'],
  15: ['пятнадцать', 'пятнадцати'],
  20: ['двадцать', 'двадцати'],
  30: ['тридцать', 'тридцати'],
  50: ['пятьдесят', 'пятидесяти'],
  100: ['сто', 'ста', 'сотня', 'сотни', 'сотен'],
  1000: ['тысяча', 'тысячи', 'тысяч', 'тысячу'],
};
const CARDINAL_VALUE = new Map<string, number>(Object.entries(CARDINALS).flatMap(([value, forms]) => forms.map((f) => [f, Number(value)] as const)));

/** Порядковые 1–10 («второй квартал» = 2): основа + падежное окончание, чтобы не цеплять «вторник» и «пятницу». */
const ORDINAL_STEMS = ['перв', 'втор', 'трет', 'четверт', 'пят', 'шест', 'седьм', 'восьм', 'девят', 'десят'];
const ORDINAL_ENDING = '(?:ый|ой|ий|ая|ое|ые|ого|ому|ым|ых|ую|ом|ыми|ья|ье|ьи|ьего|ьему|ьим|ьей|ьем|ью)';
const ORDINAL = new RegExp(`^(${ORDINAL_STEMS.join('|')})${ORDINAL_ENDING}$`);

function wordValue(word: string): number | null {
  const cardinal = CARDINAL_VALUE.get(word);
  if (cardinal !== undefined) return cardinal;
  const stem = ORDINAL.exec(word)?.[1];
  return stem ? ORDINAL_STEMS.indexOf(stem) + 1 : null;
}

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

/** Числа в тексте: цифры и числительные словами. */
export function numbersIn(text: string): Set<number> {
  const values = new Set<number>();
  // Римские цифры («II квартал») ловим до приведения к нижнему регистру: «ми» и «им» — это не числа.
  for (const roman of text.match(/(?<![\p{L}\p{N}])[IVX]{1,5}(?![\p{L}\p{N}])/gu) ?? []) {
    const value = romanValue(roman);
    if (value) values.add(value);
  }
  const normalized = normalize(text);
  for (const token of normalized.split(' ')) {
    if (!token) continue;
    if (/^\d+$/.test(token)) values.add(Number(token));
    else {
      const value = wordValue(token);
      if (value !== null) values.add(value);
    }
  }
  return values;
}

export interface Dropped {
  field: string;
  value: string;
}

export interface GuardResult {
  digest: Digest;
  /** Что убрано как не подтверждённое входом (для журнала прогона). */
  dropped: Dropped[];
}

/**
 * `source` — только то, что сказал или написал пользователь (текст и расшифровки), без служебных подписей.
 * Поле `who`/`due`, которого нет во входе, обнуляется; пункт с числом, которого нет во входе, выбрасывается.
 */
export function guardDigest(digest: Digest, source: string): GuardResult {
  const sourceWords = [...new Set(wordsOf(source))];
  const sourceNumbers = numbersIn(source);
  const dropped: Dropped[] = [];

  const numbersOk = (value: string): boolean => [...numbersIn(value)].every((n) => sourceNumbers.has(n));
  const wordsOk = (value: string): boolean => wordsOf(value).filter((w) => w.length >= MIN_WORD).every((w) => present(w, sourceWords));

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
    if (!numbersOk(task.what)) {
      dropped.push({ field: 'tasks', value: task.what });
      continue;
    }
    const key = normalize(task.what);
    if (!key || seen.has(`tasks:${key}`)) continue;
    seen.add(`tasks:${key}`);
    tasks.push({ what: task.what, who: guardField(task, 'who'), due: guardField(task, 'due') });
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
