import type { AgentLlm } from '@office/agent-sdk';
import { buildMultimodalUserContent, formatAttachmentsForPrompt } from './attachments';
import { PLAN_LIMIT_MS, type Budget } from './budget';
import { guessLanguages, isKnownLanguage, languageName, type RunSettings } from './input';
import { asString, asStringArray, chatJson } from './llmJson';
import { createPrivacyChecker, significantWords, tokens, type PrivacyChecker } from './privacy';
import { cleanDomain, detectLanguage, GROUP_ORDER, SOURCE_GROUPS } from './sources';
import {
  type AttachmentNote,
  type Concept,
  type ExtraSource,
  type GroupId,
  type PlanQuestion,
  RECENCIES,
  type Recency,
  type ResearchPlan,
} from './types';

/** Группы, которые должны встретиться в любом плане (для темы про технологии и оборону — всегда актуальны). */
export const MANDATORY_GROUPS: GroupId[] = ['science', 'patents', 'procurement', 'thinktank', 'news'];
const EXTRA_GROUPS_FROM: number = 18;
const MIN_WEB_SHARE = 0.25;
const MIN_PER_LANGUAGE = 2;
const MAX_LANGUAGES = 4;
export const MIN_QUESTIONS = 15;
export const MAX_QUESTIONS = 25;

/** Разобранный (но ещё не проверенный кодом) ответ модели. */
export interface RawPlan {
  languages: string[];
  concepts: Concept[];
  assumptions: string[];
  sections: string[];
  extraSources: Array<ExtraSource & { group?: GroupId }>;
  questions: PlanQuestion[];
  reserve: PlanQuestion[];
}

const isGroup = (value: unknown): value is GroupId => typeof value === 'string' && (GROUP_ORDER as string[]).includes(value);

const isRecency = (value: unknown): value is Recency => typeof value === 'string' && (RECENCIES as readonly string[]).includes(value);

/** Фраза в кавычках любого вида; для точного поиска кавычки приводятся к прямым. */
const QUOTED = /["«“„]([^"»”“]{2,80})["»”“]/g;

function exactQuery(text: string): string | null {
  const phrases = [...text.matchAll(QUOTED)];
  return phrases.length > 0 ? text.replace(QUOTED, '"$1"') : null;
}

export function parseQuestions(value: unknown): PlanQuestion[] {
  if (!Array.isArray(value)) return [];
  const out: PlanQuestion[] = [];
  for (const item of value) {
    const obj = (typeof item === 'string' ? { q: item } : item) as Record<string, unknown> | null;
    let text = asString(obj?.q ?? obj?.question ?? obj?.text, 200);
    if (!text) continue;
    const hypothesisId = asString(obj?.hypothesisId ?? obj?.hypothesis, 16);
    const quoted = obj?.exact === true ? exactQuery(text) : null;
    if (quoted) text = quoted;
    out.push({
      text,
      lang: asString(obj?.lang ?? obj?.language, 8).toLowerCase(),
      group: isGroup(obj?.group) ? obj.group : 'web',
      ...(hypothesisId ? { hypothesisId } : {}),
      ...(isRecency(obj?.recency) ? { recency: obj.recency } : {}),
      ...(quoted ? { exact: true } : {}),
    });
  }
  return out;
}

/** Подсказка модели о фильтрах поиска (общая для всех промптов, где составляются вопросы). */
export const FILTERS_HELP =
  'Необязательные поля вопроса: recency ("week" | "month" | "year") — только когда нужны именно свежие данные (текущий статус, последние новости, цены сейчас); exact: true — только если в запросе есть точная фраза в кавычках (маркировка, модель, название документа) и нужны лишь результаты с ней. В остальных случаях эти поля не указывай.';

export function parseRawPlan(value: Record<string, unknown>): RawPlan {
  const concepts: Concept[] = (Array.isArray(value.concepts) ? value.concepts : [])
    .map((c): Concept => {
      if (Array.isArray(c)) return asStringArray(c, 30, 60);
      const obj = c as { name?: unknown; variants?: unknown } | null;
      return [asString(obj?.name, 60), ...asStringArray(obj?.variants, 30, 60)].filter(Boolean);
    })
    .filter((c) => c.length > 0)
    .slice(0, 8);
  const extraSources = (Array.isArray(value.extraSources) ? value.extraSources : [])
    .map((s) => {
      const obj = s as Record<string, unknown> | null;
      const name = asString(obj?.name, 120);
      return {
        name,
        domain: cleanDomain(obj?.domain) ?? '',
        why: asString(obj?.why, 200),
        group: isGroup(obj?.group) ? obj.group : undefined,
      };
    })
    .filter((s) => s.name)
    .slice(0, 10);
  return {
    languages: asStringArray(value.languages, 8, 8)
      .map((l) => l.toLowerCase())
      .filter(isKnownLanguage),
    concepts,
    assumptions: asStringArray(value.assumptions, 4, 300),
    sections: asStringArray(value.sections, 10, 100),
    extraSources,
    questions: parseQuestions(value.questions),
    reserve: parseQuestions(value.reserve),
  };
}

function groupsHelp(): string {
  return GROUP_ORDER.map((g) => `${g} — ${SOURCE_GROUPS[g].title}`).join('; ');
}

function buildPrompt(
  settings: RunSettings,
  extraContext?: string[],
  attachments?: readonly AttachmentNote[],
): { system: string; user: string } {
  const languages =
    settings.explicitLanguages.length > 0
      ? `Языки поиска заданы сотрудником: ${settings.explicitLanguages.map((c) => `${c} (${languageName(c)})`).join(', ')}. Используй только их.`
      : 'Языки поиска выбери сам по теме (2–4 кода: uk, en, ru, pl, de…). Для темы про Украину обязательно добавь uk и en.';
  const system = [
    'Ты — планировщик исследования для офисного агента. Тебе дают тему; ты составляешь план поиска.',
    `Составь ровно ${settings.questionCount} МЕЛКИХ НЕЙТРАЛЬНЫХ поисковых вопросов. Каждый уйдёт в поисковый сервис отдельно, поэтому по одному вопросу или по паре вопросов нельзя понять общую цель исследования.`,
    'Правила:',
    '1. Каждый вопрос — один узкий аспект, 3–9 слов, как обычный поисковый запрос. Не повторяй формулировку темы, не пиши тему целиком.',
    '2. В одном вопросе — не больше половины ключевых концептов темы (при 1–2 концептах — не больше одного). Не сочетай в вопросе, например, «дроны» + «оборона» + «Украина».',
    '3. Вопросы пиши на языке поиска, естественным запросом (не дословным переводом). Разные вопросы — разные аспекты, без повторов.',
    `4. У каждого вопроса — поле group из списка: ${groupsHelp()}.`,
    '5. Распределение: не менее 2 вопросов на каждый язык; минимум по одному вопросу в группах science, patents, procurement, thinktank, news; при 18+ вопросах ещё registries и telegram или forums; не менее четверти вопросов — web.',
    '6. concepts: 3–6 ключевых концептов темы. Для каждого — массив вариантов написания на ВСЕХ языках поиска (корни слов, синонимы, аббревиатуры), включая русский.',
    '7. Если тема короткая или неоднозначна — в assumptions кратко запиши, как ты её понял (например: «Тема “Дроны” понята как: …»), и распредели вопросы по 2–3 вероятным значениям. Для ясной темы assumptions — пустой массив.',
    '8. sections: 5–9 предлагаемых тематических разделов отчёта (на русском, коротко).',
    '9. extraSources: 3–6 дополнительных специализированных открытых источников для темы (бесплатные, без логина): name, domain (если есть сайт), group, why (одна фраза по-русски).',
    '10. reserve: ещё 4 запасных вопросов по тем же правилам. Не добавляй лишних полей и пояснений — ответ должен быть компактным.',
    `11. ${FILTERS_HELP}`,
    languages,
    'Ответ — только JSON без пояснений:',
    '{"languages":["uk","en"],"assumptions":[],"concepts":[{"name":"…","variants":["…"]}],"sections":["…"],"questions":[{"q":"…","lang":"en","group":"science"},{"q":"…","lang":"en","group":"news","recency":"month"}],"reserve":[{"q":"…","lang":"uk","group":"web"}],"extraSources":[{"name":"…","domain":"…","group":"science","why":"…"}]}',
  ].join('\n');
  const contextBlock =
    extraContext && extraContext.length > 0
      ? `\n\nКонтекст из приложенных материалов:\n${extraContext.map((line) => `- ${line}`).join('\n')}`
      : '';
  const attachmentsText = attachments && attachments.length > 0 ? formatAttachmentsForPrompt(attachments) : '';
  const attachmentsBlock = attachmentsText ? `\n\nПолные материалы вложений:\n${attachmentsText}` : '';
  return { system, user: `Тема исследования: ${settings.topic}${contextBlock}${attachmentsBlock}` };
}

/** Запрашивает план у модели (smart). При сбое возвращает причину — вызывающий код строит запасной план. */
export async function requestPlan(
  llm: AgentLlm,
  settings: RunSettings,
  budget: Budget,
  extraContext?: string[],
  attachments?: readonly AttachmentNote[],
): Promise<{ raw: RawPlan | null; failure?: string }> {
  const { system, user } = buildPrompt(settings, extraContext, attachments);
  const userContent = buildMultimodalUserContent(user, attachments);
  const result = await chatJson(
    llm,
    [
      { role: 'system', content: system },
      { role: 'user', content: userContent },
    ],
    { model: 'smart', temperature: 0.4, maxTokens: 4000, signal: budget.signalFor(PLAN_LIMIT_MS) },
  );
  if (!result.ok) return { raw: null, failure: result.reason };
  const raw = parseRawPlan(result.value);
  if (raw.questions.length === 0) return { raw: null, failure: 'модель не вернула вопросов' };
  return { raw };
}

// ---------- запасной план без модели ----------

type Templates = Array<[GroupId, string]>;

const TEMPLATES: Record<'ru' | 'uk' | 'en', Templates> = {
  ru: [
    ['web', '{k} обзор'], ['science', '{k} научная статья исследование'], ['patents', '{k} патент изобретение'],
    ['procurement', '{k} закупка тендер'], ['thinktank', '{k} аналитический отчёт'], ['news', '{k} новости'],
    ['registries', '{k} реестр база данных'], ['web', '{k} применение на практике'], ['science', '{k} эксперимент результаты'],
    ['thinktank', '{k} доклад министерства'], ['telegram', '{k} телеграм канал обсуждение'], ['forums', '{k} форум обсуждение'],
    ['web', '{k} виды и характеристики'], ['patents', '{k} патентная заявка'], ['procurement', '{k} контракт поставка'],
    ['news', '{k} последние события'], ['web', '{k} проблемы и ограничения'],
  ],
  uk: [
    ['web', '{k} огляд'], ['science', '{k} наукова стаття дослідження'], ['patents', '{k} патент винахід'],
    ['procurement', '{k} закупівля тендер'], ['thinktank', '{k} аналітичний звіт'], ['news', '{k} новини'],
    ['registries', '{k} реєстр база даних'], ['web', '{k} застосування на практиці'], ['science', '{k} експеримент результати'],
    ['thinktank', '{k} доповідь міністерства'], ['telegram', '{k} телеграм канал обговорення'], ['forums', '{k} форум обговорення'],
    ['web', '{k} види та характеристики'], ['patents', '{k} патентна заявка'], ['procurement', '{k} контракт постачання'],
    ['news', '{k} останні події'], ['web', '{k} проблеми та обмеження'],
  ],
  en: [
    ['web', '{k} overview'], ['science', '{k} research paper study'], ['patents', '{k} patent invention'],
    ['procurement', '{k} procurement tender'], ['thinktank', '{k} analytical report'], ['news', '{k} news'],
    ['registries', '{k} registry database'], ['web', '{k} practical use'], ['science', '{k} experiment results'],
    ['thinktank', '{k} ministry report'], ['telegram', '{k} telegram channel discussion'], ['forums', '{k} forum discussion'],
    ['web', '{k} types and specifications'], ['patents', '{k} patent application'], ['procurement', '{k} contract supply'],
    ['news', '{k} latest developments'], ['web', '{k} limitations and problems'],
  ],
};

/** Ключевые слова темы (в исходных формах), до 6 штук. */
export function topicKeywords(topic: string): string[] {
  const seen: string[] = [];
  for (const w of significantWords(topic)) if (!seen.includes(w)) seen.push(w);
  return seen.slice(0, 6);
}

/** Вопросы по шаблонам на заданных языках: одно слово темы + аспект. Работает без модели. */
export function templateQuestions(topic: string, languages: string[]): PlanQuestion[] {
  const keywords = topicKeywords(topic);
  if (keywords.length === 0) return [];
  const out: PlanQuestion[] = [];
  const size = TEMPLATES.en.length;
  for (let t = 0; t < size; t += 1) {
    languages.forEach((lang, li) => {
      const set = lang === 'ru' || lang === 'uk' ? TEMPLATES[lang] : TEMPLATES.en;
      const [group, tpl] = set[t]!;
      out.push({ text: tpl.replace('{k}', keywords[(t + li) % keywords.length]!), lang, group });
    });
  }
  return out;
}

// ---------- проверка и добор плана кодом ----------

function resolveLanguages(settings: RunSettings, fromModel: string[]): string[] {
  if (settings.explicitLanguages.length > 0) return settings.explicitLanguages;
  const guessed = guessLanguages(settings.topic, settings.questionCount);
  const must = guessed.filter((c) => c === 'uk' || c === 'en');
  const list = [...new Set([...must, ...fromModel, ...guessed])].slice(0, MAX_LANGUAGES);
  for (const fallback of ['en', 'ru']) if (list.length < 2 && !list.includes(fallback)) list.push(fallback);
  return list;
}

/** Язык вопроса по самому тексту, если метка модели противоречит символам; пустая строка — язык вне плана. */
function fixLanguage(q: PlanQuestion, languages: string[]): string {
  const cyrillic = /[а-яёіїєґ]/i.test(q.text);
  let lang = q.lang;
  if (cyrillic && lang !== 'ru' && lang !== 'uk') lang = detectLanguage(q.text, 'ru');
  else if (cyrillic && /[іїєґ]/i.test(q.text)) lang = 'uk';
  else if (!cyrillic && (lang === 'ru' || lang === 'uk')) lang = 'en';
  return languages.includes(lang) ? lang : '';
}

const keyOf = (text: string) => [...new Set(tokens(text))].sort().join(' ');

interface Pool {
  items: PlanQuestion[];
  keys: Set<string>;
  rejected: number;
}

/** `trusted` — вопрос из шаблонов: метка языка задана кодом (ключевое слово темы может быть на другом языке), не пересчитывается. */
function tryAdd(pool: Pool, q: PlanQuestion, checker: PrivacyChecker, languages: string[], trusted = false): boolean {
  const lang = trusted ? (languages.includes(q.lang) ? q.lang : '') : fixLanguage(q, languages);
  if (!lang) {
    pool.rejected += 1;
    return false;
  }
  const key = keyOf(q.text);
  if (pool.keys.has(key) || !checker.check(q.text).ok) {
    pool.rejected += 1;
    return false;
  }
  pool.keys.add(key);
  pool.items.push({ ...q, lang });
  return true;
}

const count = <T>(items: T[], pick: (item: T) => string) => {
  const map = new Map<string, number>();
  for (const item of items) map.set(pick(item), (map.get(pick(item)) ?? 0) + 1);
  return map;
};

function requiredGroups(total: number): GroupId[] {
  return total >= EXTRA_GROUPS_FROM ? [...MANDATORY_GROUPS, 'registries'] : MANDATORY_GROUPS;
}

/** Обеспечивает обязательные группы источников и долю web: переназначает группу у «лишних» вопросов. */
function ensureGroups(items: PlanQuestion[], total: number): void {
  const minWeb = Math.ceil(total * MIN_WEB_SHARE);
  const needed = [...requiredGroups(total)];
  if (total >= EXTRA_GROUPS_FROM && !items.some((q) => q.group === 'telegram' || q.group === 'forums')) needed.push('telegram');
  for (const group of needed) {
    if (items.some((q) => q.group === group)) continue;
    const counts = count(items, (q) => q.group);
    // донор: web сверх минимума, иначе самая многочисленная группа, где больше одного вопроса
    const donorGroup =
      (counts.get('web') ?? 0) > minWeb
        ? 'web'
        : ([...counts.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1])[0]?.[0] as GroupId | undefined);
    const donor = [...items].reverse().find((q) => q.group === donorGroup);
    if (donor) donor.group = group;
  }
  // недобор web: переводим вопросы из самых многочисленных групп
  while (items.filter((q) => q.group === 'web').length < minWeb) {
    const counts = count(items, (q) => q.group);
    const top = [...counts.entries()].filter(([g, n]) => g !== 'web' && n > 1).sort((a, b) => b[1] - a[1])[0]?.[0];
    const donor = [...items].reverse().find((q) => q.group === top);
    if (!donor) break;
    donor.group = 'web';
  }
}

/** Сколько вопросов можно убрать, не нарушив покрытие. */
function trimToTarget(items: PlanQuestion[], target: number, languages: string[]): PlanQuestion[] {
  const out = [...items];
  const needGroups = requiredGroups(target);
  const minWeb = Math.ceil(target * MIN_WEB_SHARE);
  const safeToRemove = (index: number) => {
    const q = out[index]!;
    if (out.filter((x) => x.lang === q.lang).length <= (languages.includes(q.lang) ? MIN_PER_LANGUAGE : 0)) return false;
    if (needGroups.includes(q.group) && out.filter((x) => x.group === q.group).length <= 1) return false;
    if (q.group === 'web' && out.filter((x) => x.group === 'web').length <= minWeb) return false;
    return true;
  };
  while (out.length > target) {
    let removed = false;
    for (let i = out.length - 1; i >= 0; i -= 1) {
      if (safeToRemove(i)) {
        out.splice(i, 1);
        removed = true;
        break;
      }
    }
    if (!removed) out.pop();
  }
  return out;
}

/** Добавляет вопросы на языки, у которых меньше двух вопросов, убирая вопросы самых частых языков. */
function ensureLanguages(pool: Pool, languages: string[], settings: RunSettings, checker: PrivacyChecker): void {
  for (const lang of languages) {
    let have = pool.items.filter((q) => q.lang === lang).length;
    if (have >= MIN_PER_LANGUAGE) continue;
    for (const candidate of templateQuestions(settings.topic, [lang])) {
      if (have >= MIN_PER_LANGUAGE) break;
      if (tryAdd(pool, candidate, checker, languages, true)) have += 1;
    }
  }
}

function notesFor(settings: RunSettings, llmFailure: string | undefined, rejected: number, topUp: number): string[] {
  const notes: string[] = [];
  if (llmFailure) notes.push(`План поиска составлен упрощённо по шаблонам: ${llmFailure}.`);
  else if (topUp > 0) notes.push(`Часть вопросов плана (${topUp}) добавлена по шаблонам: модель вернула мало подходящих нейтральных вопросов.`);
  if (rejected > 0 && !llmFailure) notes.push(`Отклонено вопросов, раскрывающих тему или повторяющихся: ${rejected}.`);
  if (settings.unknownLanguages.length > 0) {
    notes.push(`Не распознаны языки: ${settings.unknownLanguages.join(', ')} — они пропущены.`);
  }
  return notes;
}

/** Итоговый план: проверка нейтральности, 15–25 вопросов, покрытие языков и групп источников. */
export function finalizePlan(raw: RawPlan | null, settings: RunSettings, llmFailure?: string): ResearchPlan {
  const target = Math.max(MIN_QUESTIONS, Math.min(MAX_QUESTIONS, settings.questionCount));
  const languages = resolveLanguages(settings, raw?.languages ?? []);
  const concepts = raw?.concepts ?? [];
  const checker = createPrivacyChecker(settings.topic, concepts);

  const pool: Pool = { items: [], keys: new Set(), rejected: 0 };
  for (const q of raw?.questions ?? []) tryAdd(pool, q, checker, languages);
  for (const q of raw?.reserve ?? []) if (pool.items.length < target) tryAdd(pool, q, checker, languages);
  const fromModel = pool.items.length;

  ensureLanguages(pool, languages, settings, checker);
  for (const q of templateQuestions(settings.topic, languages)) {
    if (pool.items.length >= target) break;
    tryAdd(pool, q, checker, languages, true);
  }
  const topUp = Math.max(0, pool.items.length - fromModel);

  const items = trimToTarget(pool.items, target, languages);
  ensureGroups(items, items.length);
  const notes = notesFor(settings, llmFailure, pool.rejected, topUp);
  if (items.length < MIN_QUESTIONS) {
    notes.push(`Удалось составить только ${items.length} нейтральных вопросов вместо ${MIN_QUESTIONS}–${MAX_QUESTIONS}: тема содержит слишком мало значимых слов.`);
  }

  const assumptions = [...(raw?.assumptions ?? [])];
  if (assumptions.length === 0 && significantWords(settings.topic).length <= 2) {
    assumptions.push(
      `Тема «${settings.topic}» сформулирована коротко, поэтому рассмотрена широко: общие сведения, применение, исследования, патенты, закупки и новости без уточнения единственного значения.`,
    );
  }

  // Нераспознанные языки меняют понимание запроса — сообщаем о них в допущениях, а не только в логе.
  if (settings.unknownLanguages.length > 0) {
    assumptions.unshift(`Языки ${settings.unknownLanguages.join(', ')} не распознаны, поиск шёл на: ${languages.map(languageName).join(', ')}.`);
  }

  const extraDomains: ResearchPlan['extraDomains'] = {};
  const extraSources: ExtraSource[] = [];
  for (const s of raw?.extraSources ?? []) {
    extraSources.push({ name: s.name, domain: s.domain, why: s.why });
    if (s.domain && s.group && s.group !== 'web') (extraDomains[s.group] ??= []).push(s.domain);
  }

  return {
    questions: items,
    languages,
    concepts,
    assumptions,
    sections: raw?.sections ?? [],
    extraSources,
    extraDomains,
    notes,
  };
}

/**
 * Проверка вопросов добора теми же правилами, что и у плана: язык из плана, нейтральность,
 * отсутствие повторов с уже заданными вопросами. Возвращает не больше `limit` прошедших.
 */
export function screenQuestions(
  candidates: PlanQuestion[],
  settings: RunSettings,
  plan: Pick<ResearchPlan, 'questions' | 'languages' | 'concepts'>,
  limit: number,
): { accepted: PlanQuestion[]; rejected: number } {
  const checker = createPrivacyChecker(settings.topic, plan.concepts);
  const pool: Pool = { items: [], keys: new Set(plan.questions.map((q) => keyOf(q.text))), rejected: 0 };
  for (const q of candidates) {
    if (pool.items.length >= limit) break;
    tryAdd(pool, q, checker, plan.languages);
  }
  return { accepted: pool.items, rejected: pool.rejected };
}

export async function buildPlan(
  llm: AgentLlm,
  settings: RunSettings,
  budget: Budget,
  extraContext?: string[],
  attachments?: readonly AttachmentNote[],
): Promise<ResearchPlan> {
  const { raw, failure } = await requestPlan(llm, settings, budget, extraContext, attachments);
  return finalizePlan(raw, settings, failure);
}
