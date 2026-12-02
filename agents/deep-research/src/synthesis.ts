import type { AgentLlm } from '@office/agent-sdk';
import { type Budget, SYNTH_MAX_MS, SYNTH_RESERVE_MS } from './budget';
import { shorten } from './extract';
import { languageName, type RunSettings } from './input';
import { asIntArray, asString, asStringArray, chatJson } from './llmJson';
import { GROUP_ORDER, parseReliability, rateSource, shiftReliability, SOURCE_GROUPS } from './sources';
import type { Fact, Reliability, ResearchPlan, Source } from './types';

export interface Cited {
  text: string;
  /** id источников (Source.id). */
  sources: number[];
}

export interface SynthTable {
  title: string;
  columns: string[];
  rows: string[][];
  sources: number[];
}

export interface SynthSection {
  title: string;
  paragraphs: Cited[];
  tables: SynthTable[];
}

export interface SourceRating {
  level: Reliability;
  reason: string;
}

export interface Synthesis {
  found: string;
  keyFindings: Cited[];
  sections: SynthSection[];
  /** Итоговая надёжность для каждого источника (id → оценка). */
  ratings: Map<number, SourceRating>;
  /** Дополнительные специализированные источники по теме, где стоит искать дальше. */
  manualSearch: string[];
  /** Сведение выполнено кодом без модели. */
  simplified: boolean;
}

const MAX_FACTS_IN_PROMPT = 120;
const MAX_FACT_CHARS = 260;
const MAX_SECTIONS = 10;
const MAX_PARAGRAPHS = 8;
const MAX_KEY_FINDINGS = 6;
/** Заголовки разделов, которых в отчёте быть не должно (модель могла вписать их сама). */
const FORBIDDEN_TITLE = /что не удалось найти|журнал\s+(поисков|поиска)/i;
/** Повтор сведения: минимальный запас времени, размер входа и ответа. */
const RETRY_MIN_MS = 30_000;
const RETRY_MAX_FACTS = 60;
const RETRY_MAX_TOKENS = 4_000;

function buildPrompt(args: { settings: RunSettings; plan: ResearchPlan; sources: Source[]; facts: Fact[]; maxFacts?: number }): { system: string; user: string } {
  const { settings, plan, sources, facts, maxFacts = MAX_FACTS_IN_PROMPT } = args;
  const system = [
    'Ты — аналитик. Сведи найденные факты в единое исследование на русском языке: без повторов, без воды.',
    'Правила:',
    '- Используй ТОЛЬКО факты из входа. Ничего не добавляй от себя. Если данных мало — так и напиши, не заполняй пробелы догадками.',
    '- Каждый абзац, пункт вывода и таблица обязаны ссылаться на источники номерами из [S…] (поле sources). Утверждение без источника писать нельзя.',
    '- Объединяй повторы и своди данные разных источников в одно утверждение; если источники расходятся — покажи расхождение явно.',
    '- Раздели подробную часть на тематические разделы (4–8), используй предложенные разделы, если они подходят. Заголовки короткие, по-русски. В разделе не больше 3–4 абзацев, абзац — 1–2 предложения: ответ должен быть компактным.',
    '- Таблицы — только там, где нужно сравнение (системы, характеристики, закупки, страны): 2–6 колонок, до 10 строк; в каждой таблице sources. Без вводных фраз и общих слов.',
    '- summary.found — 1–2 предложения: сколько и каких источников использовано, насколько полно покрыта тема. keyFindings — 3–6 главных выводов, каждый со ссылками.',
    '- reliability: для источников, чью надёжность стоит скорректировать относительно базовой оценки (учитывай издателя, рецензирование, независимость, свежесть, наличие цифр), укажи level (высокая/средняя/низкая) и короткую причину. Остальные не перечисляй.',
    '- Не пиши «на входе», «во входных данных», «в S12»: говори «в найденных материалах». В summary.found не указывай количество источников — его добавит система.',
    '- Номера источников указывай только в поле sources; в тексте абзацев, summary и manualSearch номеров и ссылок вида [S1] быть не должно.',
    '- manualSearch: дополнительные специализированные источники по теме, где стоит искать дальше (конкретные базы, реестры, конференции; до 6 пунктов). Не пиши заголовков «Что не удалось найти» и «Журнал поисковых вопросов».',
    'Ответ — только JSON:',
    '{"summary":{"found":"…","keyFindings":[{"text":"…","sources":[1,2]}]},"sections":[{"title":"…","paragraphs":[{"text":"…","sources":[1]}],"table":{"title":"…","columns":["…"],"rows":[["…"]],"sources":[1]}}],"reliability":[{"id":1,"level":"средняя","reason":"…"}],"manualSearch":["…"]}',
  ].join('\n');

  const usedFacts = facts.slice(0, maxFacts);
  const usedIds = new Set(usedFacts.flatMap((f) => f.sources));
  const sourceLines = sources.filter((s) => usedIds.has(s.id)).map(
    (s) => `[S${s.id}] ${s.domain} | ${SOURCE_GROUPS[s.group].title} | ${languageName(s.language)} | базовая надёжность: ${rateSource(s).level} | ${s.title.slice(0, 120)}`,
  );
  const factLines = usedFacts.map((f) => `- (${f.sources.map((id) => `S${id}`).join(', ')}) ${f.text.slice(0, MAX_FACT_CHARS)}`);
  const user = [
    `Тема: ${settings.topic}`,
    plan.assumptions.length > 0 ? `Допущения: ${plan.assumptions.join(' ')}` : '',
    `Языки поиска: ${plan.languages.map(languageName).join(', ')}`,
    plan.sections.length > 0 ? `Предлагаемые разделы: ${plan.sections.join('; ')}` : '',
    settings.detail === 'brief' ? 'Объём: сжато, разделы короткие.' : settings.detail === 'max' ? 'Объём: максимально подробно, но без воды.' : '',
    '',
    'Источники:',
    ...sourceLines,
    '',
    'Факты:',
    ...factLines,
  ]
    .filter((line, i, arr) => line !== '' || arr[i - 1] !== '')
    .join('\n');
  return { system, user };
}

function cleanIds(value: unknown, valid: Set<number>): number[] {
  return asIntArray(value).filter((id) => valid.has(id));
}

function cleanCited(item: unknown, valid: Set<number>, maxLen = 900): Cited | null {
  const obj = item as { text?: unknown; sources?: unknown } | null;
  const text = asString(obj?.text, maxLen);
  const sources = cleanIds(obj?.sources, valid);
  // Утверждение без валидной ссылки не попадает в отчёт.
  return text && sources.length > 0 ? { text, sources } : null;
}

function cleanTable(item: unknown, valid: Set<number>): SynthTable | null {
  const obj = item as { title?: unknown; columns?: unknown; rows?: unknown; sources?: unknown } | null;
  const columns = asStringArray(obj?.columns, 6, 60);
  const sources = cleanIds(obj?.sources, valid);
  if (columns.length < 2 || sources.length === 0 || !Array.isArray(obj?.rows)) return null;
  const rows = (obj.rows as unknown[])
    .filter(Array.isArray)
    .slice(0, 12)
    .map((row) => columns.map((_, i) => asString((row as unknown[])[i], 160)))
    .filter((row) => row.some(Boolean));
  if (rows.length === 0) return null;
  return { title: asString(obj?.title, 120), columns, rows, sources };
}

/** Проверка ответа модели кодом: ссылки только на реальные источники, пустое и бездоказательное удаляется. */
export function validateSynthesis(value: Record<string, unknown>, sources: Source[]): Synthesis {
  const valid = new Set(sources.map((s) => s.id));
  const summary = (value.summary ?? {}) as { found?: unknown; keyFindings?: unknown };

  const sections: SynthSection[] = [];
  for (const raw of Array.isArray(value.sections) ? value.sections : []) {
    const obj = raw as { title?: unknown; paragraphs?: unknown; table?: unknown; tables?: unknown } | null;
    const title = asString(obj?.title, 120);
    const paragraphs = (Array.isArray(obj?.paragraphs) ? obj.paragraphs : [])
      .map((p) => cleanCited(p, valid))
      .filter((p): p is Cited => p !== null)
      .slice(0, MAX_PARAGRAPHS);
    const tableCandidates = [...(Array.isArray(obj?.tables) ? obj.tables : []), ...(obj?.table ? [obj.table] : [])];
    const tables = tableCandidates.map((t) => cleanTable(t, valid)).filter((t): t is SynthTable => t !== null).slice(0, 2);
    if (title && !FORBIDDEN_TITLE.test(title) && (paragraphs.length > 0 || tables.length > 0)) sections.push({ title, paragraphs, tables });
  }

  const ratings = defaultRatings(sources);
  for (const raw of Array.isArray(value.reliability) ? value.reliability : []) {
    const obj = raw as { id?: unknown; level?: unknown; reason?: unknown } | null;
    const id = asIntArray([obj?.id])[0];
    const level = parseReliability(obj?.level);
    const base = id ? ratings.get(id) : undefined;
    if (!id || !level || !base) continue;
    // Модель может сдвинуть базовую оценку не более чем на ступень.
    const order: Reliability[] = ['низкая', 'средняя', 'высокая'];
    const delta = order.indexOf(level) - order.indexOf(base.level);
    const shifted = shiftReliability(base.level, delta);
    const reason = asString(obj?.reason, 160);
    ratings.set(id, { level: shifted, reason: reason || base.reason });
  }

  return {
    found: asString(summary.found, 400),
    keyFindings: (Array.isArray(summary.keyFindings) ? summary.keyFindings : [])
      .map((f) => cleanCited(f, valid, 400))
      .filter((f): f is Cited => f !== null)
      .slice(0, MAX_KEY_FINDINGS),
    sections: sections.slice(0, MAX_SECTIONS),
    ratings,
    manualSearch: asStringArray(value.manualSearch, 8, 300),
    simplified: false,
  };
}

export function defaultRatings(sources: Source[]): Map<number, SourceRating> {
  return new Map(sources.map((s) => [s.id, rateSource(s)]));
}

const LEVEL_WEIGHT: Record<Reliability, number> = { высокая: 3, средняя: 2, низкая: 1 };

/** Сведение без модели: факты по группам источников, дубли текста удалены. */
export function fallbackSynthesis(sources: Source[], facts: Fact[]): Synthesis {
  const ratings = defaultRatings(sources);
  const byId = new Map(sources.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const unique: Fact[] = [];
  for (const fact of facts) {
    const key = fact.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 120);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(fact);
  }

  const sections: SynthSection[] = [];
  for (const group of GROUP_ORDER) {
    const paragraphs = unique
      .filter((f) => byId.get(f.sources[0]!)?.group === group)
      .slice(0, MAX_PARAGRAPHS)
      .map((f) => ({ text: f.text, sources: f.sources }));
    if (paragraphs.length > 0) sections.push({ title: SOURCE_GROUPS[group].title, paragraphs, tables: [] });
  }

  const weight = (f: Fact) => Math.max(...f.sources.map((id) => LEVEL_WEIGHT[ratings.get(id)?.level ?? 'низкая']));
  const usedDomains = new Set<string>();
  const keyFindings: Cited[] = [];
  for (const fact of [...unique].sort((a, b) => weight(b) - weight(a))) {
    const domain = byId.get(fact.sources[0]!)?.domain ?? '';
    if (usedDomains.has(domain)) continue;
    usedDomains.add(domain);
    keyFindings.push({ text: shorten(fact.text, 300), sources: fact.sources });
    if (keyFindings.length >= 5) break;
  }

  return {
    found: '',
    keyFindings,
    sections,
    ratings,
    manualSearch: [],
    simplified: true,
  };
}

/** Одна попытка сведения моделью: `failure` заполнен, если разобрать ответ или найти разделы не удалось. */
async function attempt(
  args: { llm: AgentLlm; settings: RunSettings; plan: ResearchPlan; sources: Source[]; facts: Fact[]; budget: Budget },
  opts: { maxFacts: number; maxTokens: number; limit: number },
): Promise<{ synthesis?: Synthesis; failure?: string }> {
  const { system, user } = buildPrompt({ ...args, maxFacts: opts.maxFacts });
  const result = await chatJson(
    args.llm,
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { model: 'smart', temperature: 0.2, maxTokens: opts.maxTokens, signal: args.budget.signalFor(opts.limit) },
  );
  if (!result.ok) return { failure: result.reason };
  const synthesis = validateSynthesis(result.value, args.sources);
  if (synthesis.sections.length === 0) return { failure: 'модель не вернула разделов со ссылками' };
  return { synthesis };
}

/**
 * Сведение: модель (smart) в пределах бюджета времени, иначе — запасной вариант.
 * При сбое ответа — один повтор с урезанным входом, если осталось не меньше 30 с запаса.
 */
export async function synthesize(args: {
  llm: AgentLlm;
  settings: RunSettings;
  plan: ResearchPlan;
  sources: Source[];
  facts: Fact[];
  budget: Budget;
}): Promise<{ synthesis: Synthesis; failure?: string }> {
  const { llm, sources, facts, budget } = args;
  if (facts.length === 0) return { synthesis: fallbackSynthesis(sources, facts) };

  const limit = Math.min(SYNTH_MAX_MS, budget.remaining() - SYNTH_RESERVE_MS);
  if (limit < 8_000) return { synthesis: fallbackSynthesis(sources, facts), failure: 'не хватило времени на сведение моделью' };

  const first = await attempt(args, { maxFacts: MAX_FACTS_IN_PROMPT, maxTokens: 6000, limit });
  if (first.synthesis) return { synthesis: first.synthesis };

  const retryLimit = Math.min(SYNTH_MAX_MS, budget.remaining() - SYNTH_RESERVE_MS);
  if (llm.available && retryLimit >= RETRY_MIN_MS) {
    const second = await attempt(args, { maxFacts: RETRY_MAX_FACTS, maxTokens: RETRY_MAX_TOKENS, limit: retryLimit });
    if (second.synthesis) return { synthesis: second.synthesis };
    return { synthesis: fallbackSynthesis(sources, facts), failure: second.failure };
  }
  return { synthesis: fallbackSynthesis(sources, facts), failure: first.failure };
}

/** Номера источников, процитированных в сведении, в порядке первого упоминания. */
export function citedSourceIds(s: Synthesis): number[] {
  const order: number[] = [];
  const add = (ids: number[]) => {
    for (const id of ids) if (!order.includes(id)) order.push(id);
  };
  for (const f of s.keyFindings) add(f.sources);
  for (const section of s.sections) {
    for (const p of section.paragraphs) add(p.sources);
    for (const t of section.tables) add(t.sources);
  }
  return order;
}
