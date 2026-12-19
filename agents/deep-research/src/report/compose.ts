import { shorten } from '../extract';
import { GROUP_ORDER, rateSource, SOURCE_GROUPS } from '../sources';
import type { EvidenceItem } from '../tools/types';
import type { Fact, Hypothesis, Reliability, Source } from '../types';
import { diagramFromCode, DIAGRAM_LANGS } from './diagrams';
import { inlineText, isHttpUrl, parseInline, parseMarkdown } from './markdown';

/** Готовый отчёт: Markdown целиком (с приложением) и его части для вывода. */
export interface ReportDoc {
  title: string;
  /** Короткий ответ из выделенного блока в начале отчёта (плоский текст). */
  lead: string;
  markdown: string;
  /** Источники приложения в порядке вывода. */
  sources: Source[];
}

/** Разделы, которые модель могла дописать сама: в отчёте их быть не должно (список источников добавляет код). */
const FORBIDDEN_SECTION =
  /^(источники|список источников|литература|ссылки|sources|references|где искали|методика|методология|журнал поиска|журнал поисковых вопросов|что не удалось найти|ограничения запуска|разделы отчёта)(?=$|[\s:.,(])/i;
const MAX_APPENDIX_SOURCES = 25;
const LEVEL_WEIGHT: Record<Reliability, number> = { высокая: 3, средняя: 2, низкая: 1 };

export function normalizeUrl(url: string): string {
  let u = url.trim();
  try {
    u = decodeURI(u);
  } catch {
    // оставляем как есть
  }
  return u
    .replace(/^http:\/\//i, 'https://')
    .replace(/^https:\/\/www\./i, 'https://')
    .replace(/#.*$/, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

function shortSourceTitle(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').replace(/[.:;,\s]+$/, '').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).replace(/[,;:\s]+\S*$/, '')}…`;
}

/** Убирает сноски вида [1], [1, 2], [S3], [C1], [E2], [^2], 【4】 — и не трогает «[2022]», «S400» и ссылки [текст](url). */
export function stripCitations(text: string): string {
  return text
    .replace(/\s*\[\^?\s*[SCE]?\d{1,3}(?:\s*[,;–-]\s*[SCE]?\d{1,3})*\s*\](?!\()/gi, (m) => (/\[\s*\d{4}\s*\]/.test(m) ? m : ''))
    .replace(/\s*【[^】]*】/g, '')
    .replace(/[ \t]+([.,;:!?])/g, '$1');
}

/** Ссылки только на реальные найденные источники; остальные превращаются в обычный текст. */
function filterLinks(line: string, allowed: Set<string>, used: string[]): string {
  return line.replace(/\[((?:[^\[\]]|\[[^\]]*\])+)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g, (_m, label: string, href: string) => {
    if (isHttpUrl(href) && allowed.has(normalizeUrl(href))) {
      used.push(normalizeUrl(href));
      return `[${label}](${href})`;
    }
    return label;
  });
}

export interface SanitizeResult {
  title: string;
  body: string;
  /** Нормализованные URL, на которые остались ссылки, в порядке появления. */
  linked: string[];
}

/**
 * Проверка Markdown от модели кодом: заголовок, сноски, ссылки, диаграммы и служебные разделы.
 * Возвращает тело без заголовка первого уровня.
 */
export function sanitizeReport(raw: string, sources: Source[], fallbackTitle: string): SanitizeResult {
  let text = raw.replace(/\r\n?/g, '\n').trim();
  const wrapped = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i.exec(text);
  if (wrapped) text = wrapped[1]!.trim();

  const allowed = new Set(sources.map((s) => normalizeUrl(s.url)));
  const linked: string[] = [];
  const lines = text.split('\n');
  const out: string[] = [];
  let title = '';
  let skipLevel = 0;
  let fence: { lang: string; lines: string[] } | null = null;

  for (const line of lines) {
    if (fence) {
      if (/^\s*(```|~~~)\s*$/.test(line)) {
        const body = fence.lines.join('\n');
        if ((DIAGRAM_LANGS as readonly string[]).includes(fence.lang)) {
          if (diagramFromCode(fence.lang, body)) out.push(`\`\`\`${fence.lang}`, body, '```');
        } else if (body.trim()) out.push(`\`\`\`${fence.lang}`, body, '```');
        fence = null;
      } else fence.lines.push(line);
      continue;
    }
    const open = /^\s*(```|~~~)\s*([\w-]*)\s*$/.exec(line);
    if (open && !skipLevel) {
      fence = { lang: open[2]!.toLowerCase(), lines: [] };
      continue;
    }

    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const textOnly = inlineText(parseInline(heading[2]!)).trim();
      if (skipLevel && level > skipLevel) continue;
      skipLevel = 0;
      if (level === 1) {
        if (!title) title = stripCitations(textOnly);
        else out.push(`## ${stripCitations(heading[2]!)}`);
        continue;
      }
      if (FORBIDDEN_SECTION.test(textOnly)) {
        skipLevel = level;
        continue;
      }
      out.push(`${heading[1]} ${stripCitations(heading[2]!)}`);
      continue;
    }
    if (skipLevel) continue;
    out.push(filterLinks(stripCitations(line), allowed, linked));
  }

  const body = out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title: (title || fallbackTitle).replace(/\s+/g, ' ').trim(), body, linked: [...new Set(linked)] };
}

/** Короткий ответ — первый выделенный блок (цитата) в начале тела, иначе первый абзац. */
export function leadOf(body: string): string {
  const blocks = parseMarkdown(body);
  const quote = blocks.slice(0, 3).find((b) => b.type === 'quote');
  const pick = quote?.type === 'quote' ? quote.children : blocks.filter((b) => b.type === 'paragraph').slice(0, 1);
  return pick
    .map((b) => (b.type === 'paragraph' ? inlineText(b.content) : ''))
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Есть ли в теле содержательный текст (а не только заголовки). */
export function hasSubstance(body: string): boolean {
  const blocks = parseMarkdown(body);
  const textLen = blocks
    .filter((b) => b.type === 'paragraph' || b.type === 'list' || b.type === 'quote' || b.type === 'table')
    .map((b) => JSON.stringify(b).length)
    .reduce((a, b) => a + b, 0);
  return textLen >= 300;
}

function sourceTitle(s: Source): string {
  const t = s.title
    .replace(/\s+[-–|·]\s+(Google Patents|YouTube|Medium|GitHub|Хабр|Telegram|Reddit)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return shortSourceTitle(t && !/^https?:\/\//.test(t) ? t : s.domain, 110).replace(/[[\]]/g, '');
}

/**
 * Источники приложения: сначала те, на которые есть ссылки в тексте, затем остальные, чьи факты легли в основу
 * отчёта (по надёжности). Не больше MAX_APPENDIX_SOURCES.
 */
export function appendixSources(sources: Source[], linked: string[], basis: number[]): Source[] {
  const byUrl = new Map(sources.map((s) => [normalizeUrl(s.url), s]));
  const out: Source[] = [];
  const seen = new Set<number>();
  for (const url of linked) {
    const s = byUrl.get(url);
    if (s && !seen.has(s.id)) {
      seen.add(s.id);
      out.push(s);
    }
  }
  const byId = new Map(sources.map((s) => [s.id, s]));
  const rest = [...new Set(basis)]
    .map((id) => byId.get(id))
    .filter((s): s is Source => Boolean(s) && !seen.has(s!.id))
    .sort((a, b) => LEVEL_WEIGHT[rateSource(b).level] - LEVEL_WEIGHT[rateSource(a).level]);
  for (const s of rest) {
    if (out.length >= MAX_APPENDIX_SOURCES) break;
    out.push(s);
  }
  return out.slice(0, Math.max(MAX_APPENDIX_SOURCES, linked.length));
}

export function appendixMarkdown(list: Source[]): string {
  if (list.length === 0) return '';
  return ['## Источники', '', ...list.map((s, i) => `${i + 1}. [${sourceTitle(s)}](${s.url}) — ${s.domain}`)].join('\n');
}

/** Тихая пометка об ограничениях запуска в конце основного текста. */
export function noticesMarkdown(notices: string[]): string {
  const clean = notices.map((n) => n.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return clean.length > 0 ? `---\n\n*Примечание: ${clean.join(' ')}*` : '';
}

export function assembleReport(args: { title: string; body: string; notices: string[]; sources: Source[] }): ReportDoc {
  const notices = args.notices.filter((n) => !args.body.includes(n.replace(/\.$/, '')));
  const parts = [`# ${args.title}`, args.body, noticesMarkdown(notices), appendixMarkdown(args.sources)].filter(Boolean);
  return {
    title: args.title,
    lead: leadOf(args.body),
    markdown: `${parts.join('\n\n')}\n`,
    sources: args.sources,
  };
}

const escapeMd = (s: string) => s.replace(/([\\`*_[\]|])/g, '\\$1');

/**
 * Отчёт без языковой модели: честный короткий ответ, версии для проверки (если есть) и найденные факты
 * по типам источников со ссылкой на источник.
 */
export function fallbackBody(args: {
  sources: Source[];
  facts: Fact[];
  hypotheses: Hypothesis[];
  assumptions: string[];
  reason: 'no-search' | 'no-results' | 'no-model';
  searchConnected?: boolean;
  evidence?: EvidenceItem[];
}): { body: string; basis: number[] } {
  const { sources, facts, hypotheses } = args;
  const byId = new Map(sources.map((s) => [s.id, s]));
  const lead =
    args.reason === 'no-search'
      ? args.searchConnected
        ? 'Поиск не выполнялся. Данных для проверки версий нет.'
        : 'Поиск не выполнялся: поисковый сервис не подключён. Отчёт не содержит найденных данных — ниже только постановка задачи.'
      : args.reason === 'no-results'
      ? 'Открытых данных по теме найти не удалось: поиск не вернул доступных источников. Выводов по существу нет.'
      : 'Аналитическую часть подготовить не удалось. Ниже приведены собранные факты по типам источников.';
  const parts: string[] = [`> ${lead}`];

  if (args.assumptions.length > 0) parts.push(`*${escapeMd(args.assumptions.join(' '))}*`);

  if (hypotheses.length > 0) {
    parts.push('## Версии для проверки');
    for (const h of hypotheses) {
      parts.push(`### ${escapeMd(h.title)}`, escapeMd(h.thesis));
      if (h.verifyWhat.length > 0) parts.push(h.verifyWhat.map((v) => `- ${escapeMd(v)}`).join('\n'));
    }
  }

  const extraEvidence = (args.evidence ?? []).filter(
    (e) => (e.kind !== 'search' || /^[CE]\d+/i.test(e.id)) && (Boolean(e.summary.trim()) || Boolean(e.data)),
  );
  if (extraEvidence.length > 0) {
    parts.push(
      '## Расчёты и данные среды',
      extraEvidence
        .map((e) => `- **${escapeMd(e.title || e.id)}**: ${escapeMd(shorten(e.summary || JSON.stringify(e.data ?? {}), 360))}`)
        .join('\n'),
    );
  }

  const seen = new Set<string>();
  const basis: number[] = [];
  for (const group of GROUP_ORDER) {
    const items: string[] = [];
    for (const f of facts) {
      const src = byId.get(f.sources[0]!);
      if (!src || src.group !== group) continue;
      const key = f.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 120);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      basis.push(...f.sources);
      items.push(`- ${escapeMd(shorten(f.text, 300))} ([${src.domain}](${src.url}))`);
      if (items.length >= 8) break;
    }
    if (items.length > 0) parts.push(`## ${SOURCE_GROUPS[group].title}`, items.join('\n'));
  }
  return { body: parts.join('\n\n'), basis };
}
