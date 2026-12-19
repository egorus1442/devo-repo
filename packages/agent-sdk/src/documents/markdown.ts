/**
 * Небольшой парсер Markdown без зависимостей: общий для PDF (сервер) и UI (браузер).
 * Поддерживает то, что пишет модель в отчёте: заголовки, абзацы, списки (два уровня), таблицы,
 * цитаты (выделенный блок), блоки кода (в том числе диаграммы chart/flow), разделители,
 * а внутри строк — жирный, курсив, код и ссылки.
 */

export type MdInline =
  | { type: 'text'; text: string }
  | { type: 'strong'; children: MdInline[] }
  | { type: 'em'; children: MdInline[] }
  | { type: 'code'; text: string }
  | { type: 'link'; href: string; children: MdInline[] };

export interface MdListItem {
  content: MdInline[];
  children?: MdList;
}

export interface MdList {
  type: 'list';
  ordered: boolean;
  start: number;
  items: MdListItem[];
}

export type MdAlign = 'left' | 'center' | 'right';

export type MdBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; content: MdInline[] }
  | { type: 'paragraph'; content: MdInline[] }
  | MdList
  | { type: 'table'; header: MdInline[][]; rows: MdInline[][][]; align: MdAlign[] }
  | { type: 'quote'; children: MdBlock[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'hr' };

const FENCE = /^\s*(```|~~~)\s*([\w-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const LIST_ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

export function isHttpUrl(url: string | undefined): url is string {
  return typeof url === 'string' && /^https?:\/\/[^\s<>"]+$/i.test(url);
}

/** Разбор строки: жирный (**, __), курсив (*, _ на границе слова), `код`, [текст](url). */
export function parseInline(src: string): MdInline[] {
  const out: MdInline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ type: 'text', text: buf });
    buf = '';
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    const rest = src.slice(i);

    if (ch === '\\' && i + 1 < src.length && /[\\`*_[\]()#|~>-]/.test(src[i + 1]!)) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        out.push({ type: 'code', text: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (ch === '[') {
      const link = /^\[((?:[^\[\]]|\[[^\]]*\])+)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/.exec(rest);
      if (link) {
        flush();
        out.push({ type: 'link', href: link[2]!, children: parseInline(link[1]!) });
        i += link[0].length;
        continue;
      }
    }
    if (rest.startsWith('**') || rest.startsWith('__')) {
      const marker = rest.slice(0, 2);
      const end = src.indexOf(marker, i + 2);
      if (end > i + 2 && src[i + 2] !== ' ') {
        flush();
        out.push({ type: 'strong', children: parseInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if ((ch === '*' || ch === '_') && src[i + 1] !== ' ' && src[i + 1] !== ch) {
      const prev = i > 0 ? src[i - 1]! : ' ';
      const wordBoundary = ch === '*' || !/[\p{L}\p{N}]/u.test(prev);
      if (wordBoundary) {
        let end = i + 1;
        while (end < src.length) {
          end = src.indexOf(ch, end);
          if (end < 0) break;
          const next = end + 1 < src.length ? src[end + 1]! : ' ';
          if (src[end - 1] !== ' ' && src[end + 1] !== ch && (ch === '*' || !/[\p{L}\p{N}]/u.test(next))) break;
          end += 1;
        }
        if (end > i + 1) {
          flush();
          out.push({ type: 'em', children: parseInline(src.slice(i + 1, end)) });
          i = end + 1;
          continue;
        }
      }
    }
    buf += ch;
    i += 1;
  }
  flush();
  return out;
}

/** Плоский текст строки без разметки. */
export function inlineText(nodes: MdInline[]): string {
  return nodes
    .map((n) => (n.type === 'text' || n.type === 'code' ? n.text : inlineText(n.children)))
    .join('');
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i += 1;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

function parseAlign(sep: string): MdAlign[] {
  return splitRow(sep).map((c) => {
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    return left && right ? 'center' : right ? 'right' : 'left';
  });
}

function startsBlock(line: string, next: string | undefined): boolean {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    HR.test(line) ||
    /^\s{0,3}>/.test(line) ||
    LIST_ITEM.test(line) ||
    (line.includes('|') && next !== undefined && TABLE_SEP.test(next))
  );
}

function parseList(lines: string[], start: number): { list: MdList; next: number } {
  const first = LIST_ITEM.exec(lines[start]!)!;
  const baseIndent = first[1]!.length;
  const ordered = /\d/.test(first[2]!);
  const list: MdList = { type: 'list', ordered, start: ordered ? parseInt(first[2]!, 10) || 1 : 1, items: [] };
  let i = start;
  let current: { text: string[]; sub: string[] } | null = null;
  const push = () => {
    if (!current) return;
    const item: MdListItem = { content: parseInline(current.text.join(' ')) };
    if (current.sub.length > 0) {
      const subStart = current.sub.findIndex((l) => LIST_ITEM.test(l));
      if (subStart >= 0) item.children = parseList(current.sub, subStart).list;
    }
    list.items.push(item);
    current = null;
  };

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      const nextLine = lines[i + 1];
      const m = nextLine !== undefined ? LIST_ITEM.exec(nextLine) : null;
      if (m && m[1]!.length >= baseIndent && /\d/.test(m[2]!) === ordered) {
        i += 1;
        continue;
      }
      break;
    }
    const m = LIST_ITEM.exec(line);
    if (m && m[1]!.length <= baseIndent + 1) {
      if (/\d/.test(m[2]!) !== ordered && m[1]!.length <= baseIndent) break;
      push();
      current = { text: [m[3]!], sub: [] };
      i += 1;
      continue;
    }
    if (m && current) {
      current.sub.push(line);
      i += 1;
      continue;
    }
    const indent = /^\s*/.exec(line)![0].length;
    if (current && indent > baseIndent && !startsBlock(line.trim(), lines[i + 1])) {
      if (current.sub.length > 0) current.sub.push(line);
      else current.text.push(line.trim());
      i += 1;
      continue;
    }
    if (current && !startsBlock(line, lines[i + 1]) && indent >= baseIndent && current.sub.length === 0) {
      current.text.push(line.trim());
      i += 1;
      continue;
    }
    break;
  }
  push();
  return { list, next: i };
}

export function parseMarkdown(src: string): MdBlock[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !new RegExp(`^\\s*${fence[1]}\\s*$`).test(lines[i]!)) {
        body.push(lines[i]!);
        i += 1;
      }
      i += 1;
      blocks.push({ type: 'code', lang: fence[2]!.toLowerCase(), text: body.join('\n') });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(4, heading[1]!.length) as 1 | 2 | 3 | 4;
      blocks.push({ type: 'heading', level, content: parseInline(heading[2]!) });
      i += 1;
      continue;
    }

    if (HR.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    if (/^\s{0,3}>/.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && lines[i]!.trim() && /^\s{0,3}>/.test(lines[i]!)) {
        inner.push(lines[i]!.replace(/^\s{0,3}>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'quote', children: parseMarkdown(inner.join('\n')) });
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!)) {
      const header = splitRow(line);
      const align = parseAlign(lines[i + 1]!);
      i += 2;
      const rows: MdInline[][][] = [];
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes('|')) {
        const cells = splitRow(lines[i]!);
        rows.push(header.map((_, c) => parseInline(cells[c] ?? '')));
        i += 1;
      }
      blocks.push({
        type: 'table',
        header: header.map((h) => parseInline(h)),
        rows,
        align: header.map((_, c) => align[c] ?? 'left'),
      });
      continue;
    }

    if (LIST_ITEM.test(line)) {
      const { list, next } = parseList(lines, i);
      blocks.push(list);
      i = next;
      continue;
    }

    const para: string[] = [line.trim()];
    i += 1;
    while (i < lines.length && lines[i]!.trim() && !startsBlock(lines[i]!, lines[i + 1])) {
      para.push(lines[i]!.trim());
      i += 1;
    }
    blocks.push({ type: 'paragraph', content: parseInline(para.join(' ')) });
  }
  return blocks;
}
