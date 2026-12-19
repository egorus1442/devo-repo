import { diagramFromCode } from './diagrams.js';
import { inlineText, isHttpUrl, parseMarkdown, type MdBlock, type MdInline, type MdList } from './markdown.js';

type Node = Record<string, unknown>;

export const reportColors = {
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

function runs(nodes: MdInline[], inherit: { bold?: boolean; italics?: boolean; link?: string } = {}): Node[] {
  const out: Node[] = [];
  for (const n of nodes) {
    switch (n.type) {
      case 'text': {
        const node: Node = { text: n.text };
        if (inherit.bold) node.bold = true;
        if (inherit.italics) node.italics = true;
        if (inherit.link) Object.assign(node, { link: inherit.link, color: reportColors.link });
        out.push(node);
        break;
      }
      case 'code':
        out.push({
          text: n.text,
          background: reportColors.codeBg,
          fontSize: 9,
          ...(inherit.link ? { link: inherit.link, color: reportColors.link } : {}),
        });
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
    : { ul: items, margin: [0, 0, 0, 8], markerColor: reportColors.muted, ...(size ? { fontSize: size } : {}) };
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
        block.header.map((h, c) => ({
          text: runs(h, { bold: true }),
          fillColor: reportColors.headerBg,
          alignment: block.align[c],
          color: reportColors.heading,
        })),
        ...block.rows.map((row) => row.map((cell, c) => ({ text: runs(cell), alignment: block.align[c] }))),
      ],
    },
    layout: {
      hLineWidth: (i: number, node: { table: { body: unknown[] } }) =>
        i === 0 || i === node.table.body.length ? 0 : i === 1 ? 1 : 0.6,
      vLineWidth: () => 0,
      hLineColor: () => reportColors.line,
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
    table: {
      widths: ['*'],
      body: [[{ stack: blocksToContent(children, { inCallout: true }), fillColor: reportColors.calloutBg }]],
    },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: (i: number) => (i === 0 ? 3 : 0),
      vLineColor: () => reportColors.accent,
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
  if (d.title) stack.push({ text: d.title, bold: true, fontSize: 10, color: reportColors.heading, margin: [0, 6, 0, 4] });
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
            table: {
              widths: ['*'],
              body: [[{ text: block.text, fontSize: 8.5, fillColor: reportColors.codeBg, preserveLeadingSpaces: true }]],
            },
            layout: 'noBorders',
            margin: [0, 2, 0, 10],
          });
        }
        break;
      }
      case 'hr':
        content.push({
          canvas: [{ type: 'line', x1: 0, y1: 0, x2: CONTENT_WIDTH, y2: 0, lineWidth: 0.8, lineColor: reportColors.line }],
          margin: [0, 8, 0, 10],
        });
        break;
    }
  });
  return content;
}

export function markdownBlocks(markdown: string) {
  return blocksToContent(parseMarkdown(markdown));
}
