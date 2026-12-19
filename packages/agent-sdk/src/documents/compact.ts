type Node = Record<string, unknown>;

const HEADING = '#0F172A';
const LINE = '#E5E7EB';
const HEADER_BG = '#F3F5F8';
const MUTED = '#6B7280';

/** Строка с **жирным**, _курсивом_ и \| → набор фрагментов pdfmake. */
function inline(src: string, base: { bold?: boolean } = {}): Node[] {
  const out: Node[] = [];
  const re = /\*\*(.+?)\*\*|(?<![\w])_([^_]+)_(?![\w])/g;
  let last = 0;
  const plain = (t: string) => {
    const text = t.replace(/\\([\\|*_`#])/g, '$1');
    if (text) out.push(base.bold ? { text, bold: true } : { text });
  };
  for (let m = re.exec(src); m; m = re.exec(src)) {
    plain(src.slice(last, m.index));
    if (m[1] !== undefined) out.push({ text: m[1].replace(/\\([\\|*_`#])/g, '$1'), bold: true });
    else out.push({ text: m[2]!, italics: true, ...(base.bold ? { bold: true } : {}) });
    last = m.index + m[0].length;
  }
  plain(src.slice(last));
  return out.length > 0 ? out : [{ text: '' }];
}

/** Разбивает строку таблицы по неэкранированным `|`. */
function splitRow(line: string): string[] {
  const body = line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '');
  return body.split(/(?<!\\)\|/).map((c) => c.trim());
}

const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const BULLET = /^\s*[-*]\s+(.*)$/;
const ORDERED = /^\s*(\d{1,3})[.)]\s+(.*)$/;

function table(lines: string[]): Node {
  const rows = lines.filter((l) => !TABLE_SEP.test(l)).map(splitRow);
  const cols = Math.max(...rows.map((r) => r.length));
  const fit = (r: string[]) => Array.from({ length: cols }, (_, i) => r[i] ?? '');
  const [head = [], ...rest] = rows.map(fit);
  const widths = Array.from({ length: cols }, (_, c) => {
    const lens = rows.map((r) => (r[c] ?? '').length);
    return Math.max(6, Math.min(60, Math.max(...lens) * 0.4 + (lens.reduce((a, b) => a + b, 0) / lens.length) * 0.6));
  });
  const total = widths.reduce((a, b) => a + b, 0);
  return {
    table: {
      headerRows: 1,
      dontBreakRows: true,
      widths: widths.map((w) => `${((w / total) * 100).toFixed(1)}%`),
      body: [
        head.map((h) => ({ text: inline(h, { bold: true }), fillColor: HEADER_BG, color: HEADING })),
        ...rest.map((r) => r.map((c) => ({ text: inline(c) }))),
      ],
    },
    layout: {
      hLineWidth: () => 0.6,
      vLineWidth: () => 0,
      hLineColor: () => LINE,
      paddingLeft: () => 6,
      paddingRight: () => 6,
      paddingTop: () => 4,
      paddingBottom: () => 4,
    },
    fontSize: 9.5,
    margin: [0, 4, 0, 12],
  };
}

export function compactMarkdownBlocks(md: string): Node[] {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: Node[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length > 0) out.push({ text: inline(para.join(' ')), style: 'p' });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === '') {
      flush();
      continue;
    }
    const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      const level = Math.min(h[1]!.length, 3);
      out.push({
        text: inline(h[2]!),
        style: level === 1 ? 'title' : `h${level}`,
        ...(level > 1 ? { keepWithNext: true } : {}),
      });
      continue;
    }
    if (line.trimStart().startsWith('|')) {
      flush();
      const block: string[] = [];
      while (i < lines.length && lines[i]!.trimStart().startsWith('|')) block.push(lines[i++]!);
      i--;
      out.push(table(block));
      continue;
    }
    if (BULLET.test(line) || ORDERED.test(line)) {
      flush();
      const ordered = ORDERED.test(line);
      const start = ordered ? Number(ORDERED.exec(line)![1]) : 1;
      const items: Node[] = [];
      while (i < lines.length) {
        const m = ordered ? ORDERED.exec(lines[i]!) : BULLET.exec(lines[i]!);
        if (!m) break;
        items.push({ text: inline(ordered ? m[2]! : m[1]!), margin: [0, 0, 0, 3] });
        i++;
      }
      i--;
      out.push(
        ordered ? { ol: items, start, margin: [0, 0, 0, 8] } : { ul: items, margin: [0, 0, 0, 8], markerColor: MUTED },
      );
      continue;
    }
    para.push(line.trim());
  }
  flush();
  return out;
}

/** В Roboto из pdfmake нет стрелок и галочек: без замены в PDF вместо них пустые квадраты. */
const MISSING_GLYPHS: Array<[RegExp, string]> = [
  [/\s*[→⇒➔➜⟶]\s*/gu, ' — '],
  [/\s*[←⇐⟵]\s*/gu, ' — '],
  [/[✓✔☑]/gu, '+'],
  [/[✗✘☐]/gu, '−'],
];

export function pdfSafeText(md: string): string {
  return MISSING_GLYPHS.reduce((text, [re, to]) => text.replace(re, to), md);
}
