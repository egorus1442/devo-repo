import type { GroupId, Reliability, Source } from './types';

export interface GroupInfo {
  id: GroupId;
  /** Название группы в отчёте (тип источника). */
  title: string;
  /** Открытые домены группы; пусто — обычный интернет без ограничения. */
  domains: string[];
  /** Подсказка, где искать вручную. */
  manual: string;
}

export const GROUP_ORDER: GroupId[] = [
  'web',
  'science',
  'patents',
  'procurement',
  'thinktank',
  'registries',
  'news',
  'telegram',
  'forums',
];

export const SOURCE_GROUPS: Record<GroupId, GroupInfo> = {
  web: {
    id: 'web',
    title: 'Обычный интернет',
    domains: [],
    manual: 'Поиск по профильным сайтам производителей, отраслевым изданиям и документации',
  },
  science: {
    id: 'science',
    title: 'Научные статьи',
    domains: ['arxiv.org', 'semanticscholar.org', 'openalex.org', 'core.ac.uk', 'scholar.archive.org', 'mdpi.com', 'doaj.org', 'cyberleninka.ru'],
    manual: 'Google Scholar, arXiv, Semantic Scholar, OpenAlex; сборники открытых конференций (IEEE/SPIE — открытые версии и препринты)',
  },
  patents: {
    id: 'patents',
    title: 'Патенты',
    domains: ['patents.google.com', 'worldwide.espacenet.com', 'patentscope.wipo.int'],
    manual: 'Espacenet, Google Patents, PATENTSCOPE (WIPO), национальные патентные ведомства (Укрпатент, EPO, USPTO)',
  },
  procurement: {
    id: 'procurement',
    title: 'Закупки и тендеры',
    domains: ['prozorro.gov.ua', 'ted.europa.eu', 'sam.gov', 'nspa.nato.int', 'eda.europa.eu'],
    manual: 'Prozorro, TED (ЕС), SAM.gov, закупки NSPA НАТО и EDA; национальные порталы госзакупок',
  },
  thinktank: {
    id: 'thinktank',
    title: 'Аналитические центры и ведомства',
    domains: ['rusi.org', 'csis.org', 'rand.org', 'iiss.org', 'sipri.org', 'ecfr.eu', 'chathamhouse.org', 'understandingwar.org', 'nato.int', 'europarl.europa.eu', 'mod.gov.ua', 'gov.uk'],
    manual: 'Отчёты RUSI, CSIS, RAND, SIPRI, ISW, IISS, NATO, Европарламента и профильных министерств',
  },
  registries: {
    id: 'registries',
    title: 'Реестры и международные базы',
    domains: ['eur-lex.europa.eu', 'sipri.org', 'un.org', 'wikidata.org', 'opencorporates.com'],
    manual: 'EUR-Lex, базы SIPRI, UN Register, Wikidata, OpenCorporates, открытые реестры компаний и сертификатов',
  },
  news: {
    id: 'news',
    title: 'Новости и тематические архивы',
    domains: ['ukrinform.ua', 'pravda.com.ua', 'kyivindependent.com', 'armyinform.com.ua', 'mil.in.ua', 'defensenews.com', 'breakingdefense.com', 'reuters.com'],
    manual: 'Архивы новостных агентств и отраслевых изданий, Wayback Machine, Google News',
  },
  telegram: {
    id: 'telegram',
    title: 'Открытые Telegram-каналы',
    domains: ['t.me'],
    manual: 'Открытые Telegram-каналы по теме (веб-превью t.me/s/…); поиск по каналам вручную через tgstat.ru или telemetr.io',
  },
  forums: {
    id: 'forums',
    title: 'Профильные форумы',
    domains: ['reddit.com', 'forum.mil.in.ua', 'stackexchange.com'],
    manual: 'Профильные форумы и сообщества (Reddit, тематические форумы специалистов) — только открытые разделы',
  },
};

/** Платные источники и сайты с входом по логину: не используются ни в запросах, ни в результатах. */
export const PAYWALLED: string[] = [
  'sciencedirect.com',
  'ieeexplore.ieee.org',
  'jstor.org',
  'springer.com',
  'researchgate.net',
  'linkedin.com',
  'facebook.com',
  'instagram.com',
  'x.com',
  'twitter.com',
  'elibrary.ru',
  'ft.com',
  'wsj.com',
  'bloomberg.com',
  'janes.com',
  'nytimes.com',
  'economist.com',
  'tandfonline.com',
  'scopus.com',
  'webofscience.com',
  'academia.edu',
];

/** Домены поиска для группы: предложенные моделью для темы (первыми), затем каталог группы; без платных. */
export function domainsForGroup(group: GroupId, extra: string[] = []): string[] {
  const all = [...extra, ...SOURCE_GROUPS[group].domains];
  return [...new Set(all)].filter((d) => !isPaywalled(d));
}

export function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** host совпадает с доменом или является его поддоменом. */
export function domainMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export function isPaywalled(host: string): boolean {
  return PAYWALLED.some((d) => domainMatches(host, d));
}

/** URL можно использовать как источник: открытый http(s), не платный, не страница входа. */
export function isAllowedUrl(url: string): boolean {
  const host = hostOf(url);
  if (!host || !host.includes('.') || /^\d+(\.\d+){3}$/.test(host) || host === 'localhost') return false;
  if (isPaywalled(host)) return false;
  try {
    return !/\/(login|signin|sign-in|auth|account)(\/|$)/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** Домен из ответа модели → чистый домен или null (формат, стоп-лист). */
export function cleanDomain(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const host = raw
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^www\./, '')
    .split(/[/?#\s]/)[0];
  if (!host || host.length > 60 || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return null;
  if (/^\d+(\.\d+)+$/.test(host) || isPaywalled(host)) return null;
  return host;
}

/** Нормализованный URL для дедупликации: без utm_*, fbclid, #, www., хвостового «/», http→https. */
export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    u.protocol = 'https:';
    u.hash = '';
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
    for (const key of [...u.searchParams.keys()]) {
      if (/^utm_/i.test(key) || ['fbclid', 'gclid', 'yclid', 'mc_cid', 'mc_eid'].includes(key.toLowerCase())) u.searchParams.delete(key);
    }
    u.searchParams.sort();
    const path = u.pathname.replace(/\/+$/, '');
    const query = u.searchParams.toString();
    return `${u.hostname}${u.port ? `:${u.port}` : ''}${path}${query ? `?${query}` : ''}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

function normalizeTitle(title: string): string {
  return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Язык источника по символам; для латиницы под украинскую/русскую формулировку вопроса — английский. */
export function detectLanguage(text: string, fallback: string): string {
  if (/[іїєґІЇЄҐ]/.test(text)) return 'uk';
  if (/[а-яёА-ЯЁ]/.test(text)) return 'ru';
  if (/[a-zA-Z]{3}/.test(text)) return fallback === 'uk' || fallback === 'ru' ? 'en' : fallback;
  return fallback;
}

export interface RawHit {
  url: string;
  title: string;
  snippet: string;
  date?: string;
}

/** Реестр источников прогона с дедупликацией по URL и по заголовку внутри домена. */
export class SourceRegistry {
  private readonly byUrl = new Map<string, Source>();
  private readonly byTitle = new Map<string, Source>();
  private readonly list: Source[] = [];

  constructor(private readonly limit = 150) {}

  /** Добавляет результат поиска; возвращает источник (новый или уже известный) либо null, если URL недопустим. */
  add(hit: RawHit, from: { group: GroupId; lang: string; question: number }): Source | null {
    if (!isAllowedUrl(hit.url)) return null;
    const host = hostOf(hit.url)!;
    const urlKey = normalizeUrl(hit.url);
    const title = hit.title.replace(/\s+/g, ' ').trim() || host;
    const titleKey = title.length >= 12 ? `${host}|${normalizeTitle(title)}` : '';
    const existing = this.byUrl.get(urlKey) ?? (titleKey ? this.byTitle.get(titleKey) : undefined);
    if (existing) {
      if (!existing.foundBy.includes(from.question)) existing.foundBy.push(from.question);
      if (hit.snippet.length > existing.snippet.length) existing.snippet = hit.snippet;
      return existing;
    }
    if (this.list.length >= this.limit) return null;
    const source: Source = {
      id: this.list.length + 1,
      url: hit.url,
      title,
      snippet: hit.snippet.replace(/\s+/g, ' ').trim().slice(0, 700),
      domain: host,
      group: from.group,
      language: detectLanguage(`${title} ${hit.snippet}`, from.lang),
      foundBy: [from.question],
      date: hit.date,
    };
    this.list.push(source);
    this.byUrl.set(urlKey, source);
    if (titleKey) this.byTitle.set(titleKey, source);
    return source;
  }

  all(): Source[] {
    return this.list;
  }

  get(id: number): Source | undefined {
    return this.list[id - 1];
  }
}

const HIGH_DOMAINS = [
  'nato.int', 'un.org', 'europa.eu', 'wipo.int', 'uspto.gov', 'espacenet.com', 'patents.google.com',
  'prozorro.gov.ua', 'sam.gov', 'sipri.org', 'rand.org', 'csis.org', 'rusi.org', 'iiss.org',
  'chathamhouse.org', 'understandingwar.org', 'ecfr.eu', 'nature.com', 'science.org', 'pnas.org',
  'who.int', 'oecd.org', 'worldbank.org', 'icao.int', 'iso.org',
];
const MEDIUM_DOMAINS = [
  'arxiv.org', 'semanticscholar.org', 'openalex.org', 'core.ac.uk', 'doaj.org', 'mdpi.com', 'cyberleninka.ru',
  'scholar.archive.org', 'reuters.com', 'bbc.com', 'bbc.co.uk', 'apnews.com', 'defensenews.com', 'breakingdefense.com',
  'ukrinform.ua', 'pravda.com.ua', 'kyivindependent.com', 'armyinform.com.ua', 'mil.in.ua', 'wikipedia.org',
  'wikidata.org', 'opencorporates.com', 'theguardian.com', 'dw.com', 'rferl.org', 'militarnyi.com',
  'tagesschau.de', 'spiegel.de', 'zeit.de', 'faz.net', 't-online.de', 'politico.eu', 'euronews.com', 'aljazeera.com',
  'cnn.com', 'nbcnews.com', 'thedrive.com', 'forbes.com', 'rp.pl', 'pap.pl', 'defence24.pl', 'defence24.com',
  'mil.gov.ua', 'suspilne.media', 'unian.ua', 'ukrainska-pravda.com', 'rbc.ua', 'epravda.com.ua', 'eurointegration.com.ua',
  'twz.com', 'armyrecognition.com', 'army-technology.com', 'airforce-technology.com',
];
const LOW_DOMAINS = [
  't.me', 'reddit.com', 'medium.com', 'substack.com', 'blogspot.com', 'wordpress.com', 'livejournal.com',
  'youtube.com', 'quora.com', 'pikabu.ru', 'vk.com', 'dzen.ru', 'tiktok.com',
];

const LEVELS: Reliability[] = ['низкая', 'средняя', 'высокая'];

export function shiftReliability(level: Reliability, delta: number): Reliability {
  const index = Math.max(0, Math.min(2, LEVELS.indexOf(level) + Math.sign(delta)));
  return LEVELS[index]!;
}

export function parseReliability(value: unknown): Reliability | null {
  const v = String(value ?? '').trim().toLowerCase();
  return (LEVELS as string[]).includes(v) ? (v as Reliability) : null;
}

/** Базовая оценка надёжности по домену и группе источника. */
export function rateSource(source: Pick<Source, 'domain' | 'group'>): { level: Reliability; reason: string } {
  const host = source.domain;
  if (/(^|\.)(gov|mil)(\.[a-z]{2})?$/.test(host) || /\.gov\.[a-z]{2}$/.test(host) || /(^|\.)gov\.ua$/.test(host)) {
    return { level: 'высокая', reason: 'официальный государственный или ведомственный сайт' };
  }
  if (HIGH_DOMAINS.some((d) => domainMatches(host, d))) {
    return { level: 'высокая', reason: highReason(source.group) };
  }
  if (/\.(edu|ac\.[a-z]{2})$/.test(host)) return { level: 'высокая', reason: 'университет или научное учреждение' };
  if (LOW_DOMAINS.some((d) => domainMatches(host, d)) || source.group === 'telegram' || source.group === 'forums') {
    return { level: 'низкая', reason: 'открытый канал, форум или блог: не редакционный источник' };
  }
  if (MEDIUM_DOMAINS.some((d) => domainMatches(host, d))) {
    return { level: 'средняя', reason: mediumReason(source.group) };
  }
  if (source.group === 'web') return { level: 'низкая', reason: 'малоизвестный сайт: издатель не проверен' };
  return { level: 'средняя', reason: 'найден в профильной группе источников, издатель не проверен' };
}

function highReason(group: GroupId): string {
  if (group === 'patents') return 'патентное ведомство';
  if (group === 'procurement') return 'официальная площадка закупок';
  if (group === 'registries') return 'международный или государственный реестр';
  if (group === 'science') return 'рецензируемое научное издание';
  return 'авторитетный аналитический центр, международная или государственная организация';
}

function mediumReason(group: GroupId): string {
  if (group === 'science') return 'препринт или агрегатор научных публикаций: рецензия не гарантирована';
  if (group === 'news') return 'крупное или отраслевое издание: возможны ошибки и позиция редакции';
  return 'известный источник без гарантии независимой проверки';
}
