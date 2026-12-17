import type { Concept } from './types';

/**
 * Проверки приватности: ни один вопрос не раскрывает тему целиком, порядок отправки перемешан,
 * вопросы чередуются между сервисами, паузы случайные.
 */

const STOP_WORDS = new Set(
  (
    // русские и украинские служебные и «пустые» слова запроса
    'и в во на не что он как это но по из за от до для при про над под или ли же бы так то все всё всех все весь вся ' +
    'его ее её их они мы вы ты я быть есть был была были будет можно нужно надо найди найти найдите покажи расскажи ' +
    'сделай сделать способ способы способов вид виды видов информация информацию информации данные данных тема тему темы ' +
    'исследование исследования территории территория территорию между также только который которая которые ' +
    'та й із зі від для про при або чи що як це але знайди знайти способи інформація тема територія ' +
    // английские
    'the a an and or of in on at to for from by with about what how is are was were be all any find ' +
    'information data topic research study overview ways methods'
  ).split(' '),
);

/** Слова в нижнем регистре без знаков препинания. */
export function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((t) => t.replace(/ё/g, 'е'));
}

/** Значимые слова: без служебных и «пустых»; аббревиатуры (бпла, uav, ес) сохраняются. */
export function significantWords(text: string): string[] {
  return tokens(text).filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

/** Слова считаются одним словом, если у них общее начало (грубая основа без словаря). */
export function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const min = Math.min(a.length, b.length);
  if (min < 4) return false;
  const need = Math.min(5, Math.max(4, min - 1));
  let common = 0;
  while (common < min && a[common] === b[common]) common += 1;
  return common >= need;
}

function hasWord(queryTokens: string[], word: string): boolean {
  return queryTokens.some((t) => sameWord(t, word));
}

function hasVariant(queryTokens: string[], variant: string): boolean {
  const parts = significantWords(variant);
  const words = parts.length > 0 ? parts : tokens(variant);
  return words.length > 0 && words.every((w) => hasWord(queryTokens, w));
}

export interface QueryCheck {
  ok: boolean;
  reason?: string;
}

export interface PrivacyChecker {
  check(query: string): QueryCheck;
  /** Максимум концептов темы в одном вопросе. */
  readonly maxConcepts: number;
}

export const MAX_QUERY_WORDS = 12;

const limitFor = (count: number) => Math.max(1, Math.ceil(count / 2));

/**
 * Вопрос отклоняется, если: содержит тему целиком; содержит больше половины концептов темы
 * (концепты даёт модель, дополнительно — значимые слова самой темы); длиннее 12 слов;
 * для темы из одного слова — состоит только из этого слова.
 */
export function createPrivacyChecker(topic: string, concepts: Concept[]): PrivacyChecker {
  const topicTokens = tokens(topic);
  const topicWords = [...new Set(significantWords(topic))];
  const topicPhrase = topicTokens.join(' ');
  const cleanConcepts = concepts.filter((c) => c.length > 0);
  const maxConcepts = limitFor(cleanConcepts.length || topicWords.length);

  return {
    maxConcepts,
    check(query) {
      const q = tokens(query);
      if (q.length < 2) return { ok: false, reason: 'слишком короткий вопрос' };
      if (q.length > MAX_QUERY_WORDS) return { ok: false, reason: 'слишком длинный вопрос' };

      if (topicTokens.length >= 2 && ` ${q.join(' ')} `.includes(` ${topicPhrase} `)) {
        return { ok: false, reason: 'содержит тему целиком' };
      }
      if (topicWords.length === 1 && significantWords(query).every((t) => sameWord(t, topicWords[0]!))) {
        // Тема из одного слова: вопрос обязан содержать ещё и аспект.
        return { ok: false, reason: 'вопрос состоит только из темы' };
      }

      if (cleanConcepts.length > 0) {
        const hit = cleanConcepts.filter((c) => c.some((variant) => hasVariant(q, variant))).length;
        if (hit > maxConcepts) return { ok: false, reason: `слишком много концептов темы (${hit})` };
      }
      if (topicWords.length >= 2) {
        const hit = topicWords.filter((w) => hasWord(q, w)).length;
        if (hit > limitFor(topicWords.length)) return { ok: false, reason: `слишком много слов темы (${hit})` };
      }
      return { ok: true };
    },
  };
}

/**
 * Быстрая проверка нейтральности одиночного поискового запроса относительно исходной темы и концептов.
 */
export function isNeutralEnough(query: string, originalTopic: string, concepts: Concept[] = []): QueryCheck {
  return createPrivacyChecker(originalTopic, concepts).check(query);
}

/** Фишер–Йейтс на копии массива; rng возвращает число в [0, 1). */
export function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Перемешивает так, чтобы порядок гарантированно отличался от исходного (для n ≥ 2). */
export function shuffleDifferent<T>(items: readonly T[], rng: () => number): T[] {
  const out = shuffle(items, rng);
  if (items.length >= 2 && out.every((item, i) => item === items[i])) out.push(out.shift()!);
  return out;
}

/** Номер сервиса для каждой позиции перемешанного порядка: чередование, каждый получает ⌊n/2⌋ или ⌈n/2⌉. */
export function assignProviders(count: number, providers: number): number[] {
  return Array.from({ length: count }, (_, i) => (providers > 0 ? i % providers : 0));
}

export const PAUSE_MIN_MS = 600;
export const PAUSE_MAX_MS = 1800;
export const PAUSE_FLOOR_MS = 300;

/**
 * Пауза перед следующим вопросом: случайная 0,6–1,8 с; сжимается (до 0,3 с),
 * если оставшиеся вопросы иначе не поместятся в окно поиска.
 */
export function computePause(rng: () => number, remainingQuestions: number, windowMs: number, avgResponseMs: number): number {
  if (remainingQuestions <= 0) return 0;
  const base = PAUSE_MIN_MS + rng() * (PAUSE_MAX_MS - PAUSE_MIN_MS);
  const affordable = windowMs / remainingQuestions - avgResponseMs;
  if (base <= affordable) return Math.round(base);
  return Math.round(Math.max(PAUSE_FLOOR_MS, Math.min(base, affordable)));
}
