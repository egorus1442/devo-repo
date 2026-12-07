export const DEFAULT_DEPTH = 'Краткая сводка и подробный отчёт';

export type Detail = 'brief' | 'standard' | 'max';

export interface RunSettings {
  topic: string;
  depth: string;
  detail: Detail;
  /** Число поисковых вопросов (15–25). */
  questionCount: number;
  /** Языки, явно выбранные сотрудником (коды). Пусто — выбирает план. */
  explicitLanguages: string[];
  /** Слова из поля «языки», которые не удалось распознать. */
  unknownLanguages: string[];
  /** Имена приложенных файлов из `input/`. */
  attachments: string[];
}

const DEPTHS: Record<string, { detail: Detail; questions: number }> = {
  'Краткая сводка': { detail: 'brief', questions: 15 },
  [DEFAULT_DEPTH]: { detail: 'standard', questions: 20 },
  'Максимально подробно': { detail: 'max', questions: 25 },
};

/** Языки поиска: код → название по-русски и написания, которые понимает parseLanguages. */
const LANGUAGES: Array<{ code: string; name: string; aliases: string[] }> = [
  { code: 'uk', name: 'украинский', aliases: ['украинский', 'украинском', 'украина', 'ukrainian', 'ukr', 'ua', 'українська', 'українська', 'українська мова'] },
  { code: 'en', name: 'английский', aliases: ['английский', 'английском', 'english', 'eng', 'англ'] },
  { code: 'ru', name: 'русский', aliases: ['русский', 'русском', 'russian', 'rus'] },
  { code: 'pl', name: 'польский', aliases: ['польский', 'польском', 'polish', 'polski', 'pol'] },
  { code: 'de', name: 'немецкий', aliases: ['немецкий', 'немецком', 'german', 'deutsch', 'ger'] },
  { code: 'fr', name: 'французский', aliases: ['французский', 'french', 'français', 'francais'] },
  { code: 'es', name: 'испанский', aliases: ['испанский', 'spanish', 'español', 'espanol'] },
  { code: 'it', name: 'итальянский', aliases: ['итальянский', 'italian', 'italiano'] },
  { code: 'lt', name: 'литовский', aliases: ['литовский', 'lithuanian'] },
  { code: 'lv', name: 'латышский', aliases: ['латышский', 'latvian'] },
  { code: 'et', name: 'эстонский', aliases: ['эстонский', 'estonian'] },
  { code: 'fi', name: 'финский', aliases: ['финский', 'finnish'] },
  { code: 'sv', name: 'шведский', aliases: ['шведский', 'swedish'] },
  { code: 'cs', name: 'чешский', aliases: ['чешский', 'czech'] },
  { code: 'ro', name: 'румынский', aliases: ['румынский', 'romanian'] },
  { code: 'tr', name: 'турецкий', aliases: ['турецкий', 'turkish'] },
  { code: 'zh', name: 'китайский', aliases: ['китайский', 'chinese'] },
  { code: 'ar', name: 'арабский', aliases: ['арабский', 'arabic'] },
];

export function languageName(code: string): string {
  return LANGUAGES.find((l) => l.code === code)?.name ?? code;
}

export function isKnownLanguage(code: string): boolean {
  return LANGUAGES.some((l) => l.code === code);
}

/** «Украинский, английский», «uk, en», «English» → коды; нераспознанные слова возвращаются отдельно. */
export function parseLanguages(raw: unknown): { codes: string[]; unknown: string[] } {
  const codes: string[] = [];
  const unknown: string[] = [];
  if (typeof raw !== 'string') return { codes, unknown };
  const parts = raw
    .split(/[,;/\n]+|\s+и\s+|\s+and\s+/i)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  for (const part of parts) {
    const found = LANGUAGES.find((l) => l.code === part || l.aliases.includes(part));
    if (!found) unknown.push(part);
    else if (!codes.includes(found.code)) codes.push(found.code);
  }
  return { codes, unknown };
}

/** Эвристика языков по теме: упоминание Украины → uk, Европы/ЕС → en (+ de/pl при большом числе вопросов), en всегда. */
export function guessLanguages(topic: string, questionCount: number): string[] {
  const t = topic.toLowerCase();
  const codes: string[] = [];
  const add = (c: string) => {
    if (!codes.includes(c)) codes.push(c);
  };
  if (/украин|україн|ukrain|киев|київ|kyiv|kiev/.test(t)) add('uk');
  add('en');
  if (/польш|polsk|poland/.test(t)) add('pl');
  if (/герман|german|deutsch|берлин/.test(t)) add('de');
  const europe = /европ|європ|europe|евросоюз|(^|[^а-яё])ес($|[^а-яё])|nato|нато|балти|baltic/.test(t);
  if (europe && questionCount >= 20 && !codes.includes('pl') && !codes.includes('de')) {
    add(/балти|baltic/.test(t) ? 'pl' : 'de');
  }
  // Тема написана по-русски — русскоязычные источники тоже нужны.
  if (/[а-яё]/.test(t)) add('ru');
  return codes.slice(0, 4);
}

function parseAttachments(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === 'string')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) return parseAttachments(parsed);
      } catch {
        /* одиночное имя файла */
      }
    }
    return [trimmed];
  }
  return [];
}

export function normalizeInput(input: {
  topic?: unknown;
  depth?: unknown;
  languages?: unknown;
  attachments?: unknown;
}): RunSettings {
  const topic = typeof input.topic === 'string' ? input.topic.replace(/\s+/g, ' ').trim() : '';
  if (!topic) throw new Error('Тема исследования не указана');
  const depthKey = typeof input.depth === 'string' && DEPTHS[input.depth.trim()] ? input.depth.trim() : DEFAULT_DEPTH;
  const depth = DEPTHS[depthKey]!;
  const { codes, unknown } = parseLanguages(input.languages);
  return {
    topic,
    depth: depthKey,
    detail: depth.detail,
    questionCount: depth.questions,
    explicitLanguages: codes,
    unknownLanguages: unknown,
    attachments: parseAttachments(input.attachments),
  };
}
