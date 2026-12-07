import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import pdfmake from 'pdfmake';
import { diagramFromCode } from './diagrams';
import { inlineText, isHttpUrl, parseMarkdown, type MdBlock, type MdInline, type MdList } from './markdown';

type Node = Record<string, unknown>;

const C = {
  ink: '#1F2328',
  heading: '#0F172A',
  muted: '#6B7280',
  link: '#2563EB',
  accent: '#3B6FE0',
  calloutBg: '#F2F6FF',
  line: '#E5E7EB',
  headerBg: '#F3F5F8',
  codeBg: '#F6F8FA',
};
/** Ширина области текста A4 при полях 56 pt. */
const CONTENT_WIDTH = 595.28 - 56 * 2;
const APPENDIX_TITLE = /^источники$/i;

/** Roboto из пакета pdfmake (кириллица и украинские буквы). Читается один раз. */
let fonts: Parameters<typeof pdfmake.setFonts>[0] | null = null;
function loadFonts() {
  if (fonts) return fonts;
  const dir = path.join(path.dirname(createRequire(import.meta.url).resolve('pdfmake/package.json')), 'fonts', 'Roboto');
  const read = (name: string) => readFileSync(path.join(dir, name));
  fonts = {
    Roboto: {
      normal: read('Roboto-Regular.ttf'),
      bold: read('Roboto-Medium.ttf'),
      italics: read('Roboto-Italic.ttf'),
      bolditalics: read('Roboto-MediumItalic.ttf'),
    },
  };
  return fonts;
}

function runs(nodes: MdInline[], inherit: { bold?: boolean; italics?: boolean; link?: string } = {}): Node[] {
  const out: Node[] = [];
  for (const n of nodes) {
    switch (n.type) {
      case 'text': {
        const node: Node = { text: n.text };
        if (inherit.bold) node.bold = true;
        if (inherit.italics) node.italics = true;
        if (inherit.link) Object.assign(node, { link: inherit.link, color: C.link });
        out.push(node);
        break;
      }
      case 'code':
        out.push({ text: n.text, background: C.codeBg, fontSize: 9, ...(inherit.link ? { link: inherit.link, color: C.link } : {}) });
        break;
      case 'strong':
        out.push(...runs(n.children, { ...inherit, bold: true }));
        break;
      case 'em':
        out.push(...runs(n.children, { ...inherit, italics: true }));
        break;
      case 'link':
        out.push(...runs(n.children, { ...inherit, link: isHttpUrl(n.href) ? n.href : inherit.link }));
        break;
    }
  }
  return out;
}

function list(block: MdList, size?: number): Node {
  const items = block.items.map((item) => {
    const text: Node = { text: runs(item.content), margin: [0, 0, 0, 3] };
    return item.children ? { stack: [text, list(item.children, size)] } : text;
  });
  return block.ordered
    ? { ol: items, start: block.start, margin: [0, 0, 0, 8], ...(size ? { fontSize: size } : {}) }
    : { ul: items, margin: [0, 0, 0, 8], markerColor: C.muted, ...(size ? { fontSize: size } : {}) };
}

/** Ширины колонок таблицы по длине содержимого (с нижней границей, чтобы узкие колонки не схлопывались). */
function columnWidths(header: MdInline[][], rows: MdInline[][][]): string[] {
  const len = header.map((h, c) => {
    const lengths = [inlineText(h).length, ...rows.map((r) => inlineText(r[c] ?? []).length)];
    const avg = lengths.reduce((a, b) => a + b, 0) / lengths.length;
    return Math.max(6, Math.min(60, avg * 0.6 + Math.max(...lengths) * 0.4));
  });
  const total = len.reduce((a, b) => a + b, 0);
  return len.map((l) => `${((l / total) * 100).toFixed(1)}%`);
}

function table(block: Extract<MdBlock, { type: 'table' }>): Node {
  return {
    table: {
      headerRows: 1,
      dontBreakRows: true,
      widths: columnWidths(block.header, block.rows),
      body: [
        block.header.map((h, c) => ({ text: runs(h, { bold: true }), fillColor: C.headerBg, alignment: block.align[c], color: C.heading })),
        ...block.rows.map((row) => row.map((cell, c) => ({ text: runs(cell), alignment: block.align[c] }))),
      ],
    },
    layout: {
      hLineWidth: (i: number, node: { table: { body: unknown[] } }) => (i === 0 || i === node.table.body.length ? 0 : i === 1 ? 1 : 0.6),
      vLineWidth: () => 0,
      hLineColor: () => C.line,
      paddingLeft: () => 7,
      paddingRight: () => 7,
      paddingTop: () => 5,
      paddingBottom: () => 5,
    },
    fontSize: 9.5,
    margin: [0, 4, 0, 12],
  };
}

function callout(children: MdBlock[]): Node {
  return {
    table: { widths: ['*'], body: [[{ stack: blocksToContent(children, { inCallout: true }), fillColor: C.calloutBg }]] },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: (i: number) => (i === 0 ? 3 : 0),
      vLineColor: () => C.accent,
      paddingLeft: () => 14,
      paddingRight: () => 14,
      paddingTop: () => 10,
      paddingBottom: () => 4,
    },
    margin: [0, 6, 0, 16],
  };
}

function diagram(lang: string, code: string): Node[] {
  const d = diagramFromCode(lang, code);
  if (!d) return [];
  const width = Math.min(CONTENT_WIDTH, d.width * 0.82);
  const stack: Node[] = [];
  if (d.title) stack.push({ text: d.title, bold: true, fontSize: 10, color: C.heading, margin: [0, 6, 0, 4] });
  stack.push({ svg: d.svg, width, alignment: 'center', margin: [0, 2, 0, 14] });
  return [{ stack, unbreakable: true }];
}

function blocksToContent(blocks: MdBlock[], ctx: { inCallout?: boolean } = {}): Node[] {
  const content: Node[] = [];
  let appendix = false;
  blocks.forEach((block, idx) => {
    switch (block.type) {
      case 'heading': {
        const title = inlineText(block.content);
        if (block.level === 1) {
          content.push({ text: runs(block.content), style: 'title' });
          break;
        }
        const isAppendix = block.level === 2 && APPENDIX_TITLE.test(title.trim()) && idx > 0;
        if (isAppendix) appendix = true;
        content.push({
          text: runs(block.content),
          style: `h${block.level}`,
          keepWithNext: true,
          ...(isAppendix ? { pageBreak: 'before' } : {}),
        });
        break;
      }
      case 'paragraph':
        content.push({
          text: runs(block.content),
          style: ctx.inCallout ? 'callout' : 'p',
          ...(appendix ? { fontSize: 9 } : {}),
        });
        break;
      case 'list':
        content.push(list(block, appendix ? 9 : undefined));
        break;
      case 'table':
        content.push(table(block));
        break;
      case 'quote':
        if (ctx.inCallout) content.push(...blocksToContent(block.children, ctx));
        else content.push(callout(block.children));
        break;
      case 'code': {
        const d = diagram(block.lang, block.text);
        if (d.length > 0) content.push(...d);
        else if (!['chart', 'flow'].includes(block.lang)) {
          content.push({
            table: { widths: ['*'], body: [[{ text: block.text, fontSize: 8.5, fillColor: C.codeBg, preserveLeadingSpaces: true }]] },
            layout: 'noBorders',
            margin: [0, 2, 0, 10],
          });
        }
        break;
      }
      case 'hr':
        content.push({
          canvas: [{ type: 'line', x1: 0, y1: 0, x2: CONTENT_WIDTH, y2: 0, lineWidth: 0.8, lineColor: C.line }],
          margin: [0, 8, 0, 10],
        });
        break;
    }
  });
  return content;
}

function formatDate(date: Date): string {
  const months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  return `${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()}`;
}

/**
 * Рендер Markdown-отчёта в PDF (A4, Roboto). После заголовка — дата; раздел «Источники» начинается с новой страницы.
 * Генератор не обращается в сеть и к файловой системе, кроме шрифтов.
 */
export async function renderPdf(markdown: string, meta: { title: string; date: Date }): Promise<Buffer> {
  pdfmake.setFonts(loadFonts());
  pdfmake.setUrlAccessPolicy(() => false);
  pdfmake.setLocalAccessPolicy(() => false);

  const blocks = parseMarkdown(markdown);
  const content = blocksToContent(blocks);
  const titleIdx = content.findIndex((n) => n.style === 'title');
  content.splice(titleIdx + 1, 0, {
    text: formatDate(meta.date),
    fontSize: 9,
    color: C.muted,
    margin: [0, 0, 0, 10],
  });

  const definition = {
    pageSize: 'A4',
    pageMargins: [56, 52, 56, 52],
    info: { title: meta.title, creator: 'Глубокий рисёрч' },
    defaultStyle: { font: 'Roboto', fontSize: 10.5, lineHeight: 1.32, color: C.ink },
    footer: (current: number, total: number) =>
      total > 1
        ? {
            columns: [
              { text: meta.title, fontSize: 7.5, color: '#9CA3AF', margin: [56, 0, 0, 0], width: '*' },
              { text: `${current} / ${total}`, fontSize: 7.5, color: '#9CA3AF', alignment: 'right', margin: [0, 0, 56, 0], width: 60 },
            ],
            margin: [0, 18, 0, 0],
          }
        : null,
    styles: {
      title: { fontSize: 21, bold: true, color: C.heading, lineHeight: 1.15, margin: [0, 0, 0, 4] },
      h2: { fontSize: 14.5, bold: true, color: C.heading, lineHeight: 1.2, margin: [0, 16, 0, 6] },
      h3: { fontSize: 12, bold: true, color: C.heading, margin: [0, 10, 0, 4] },
      h4: { fontSize: 10.5, bold: true, color: C.heading, margin: [0, 8, 0, 3] },
      p: { margin: [0, 0, 0, 8] },
      callout: { fontSize: 11.5, lineHeight: 1.35, color: C.heading, margin: [0, 0, 0, 6] },
    },
    content,
  };
  return pdfmake.createPdf(definition).getBuffer();
}
