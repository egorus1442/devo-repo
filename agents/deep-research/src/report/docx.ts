import {
  AlignmentType,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  WidthType,
  type ParagraphChild,
} from 'docx';
import { isHttpUrl, type Block, type Inline } from './blocks';

const FONT = 'Arial';
const PAGE = { width: 11906, height: 16838, margin: 1000 };
const TEXT_WIDTH = PAGE.width - PAGE.margin * 2;
const LINK_COLOR = '0563C1';
const MUTED_COLOR = '595959';

function runs(inlines: Inline[], opts: { muted?: boolean; size?: number } = {}): ParagraphChild[] {
  return inlines.map((inline) => {
    const run = new TextRun({
      text: inline.text,
      bold: inline.bold,
      italics: inline.italic,
      break: inline.br ? 1 : undefined,
      size: inline.small ? 16 : opts.size,
      color: isHttpUrl(inline.link) ? LINK_COLOR : opts.muted ? MUTED_COLOR : undefined,
      underline: isHttpUrl(inline.link) ? {} : undefined,
    });
    return isHttpUrl(inline.link) ? new ExternalHyperlink({ link: inline.link, children: [run] }) : run;
  });
}

function cell(inlines: Inline[], width: number, header: boolean): TableCell {
  return new TableCell({
    width: { size: width, type: WidthType.DXA },
    shading: header ? { type: ShadingType.CLEAR, fill: 'E6ECF3', color: 'auto' } : undefined,
    margins: { top: 40, bottom: 40, left: 80, right: 80 },
    children: [
      new Paragraph({
        spacing: { after: 0 },
        children: runs(header ? inlines.map((i) => ({ ...i, bold: true })) : inlines, { size: 17 }),
      }),
    ],
  });
}

function table(block: Extract<Block, { kind: 'table' }>, breakBefore: boolean): Array<Paragraph | Table> {
  const total = block.widths.reduce((a, b) => a + b, 0) || 1;
  const widths = block.widths.map((w) => Math.floor((w / total) * TEXT_WIDTH));
  const header = new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: block.columns.map((c, i) => cell([{ text: c }], widths[i]!, true)),
  });
  const body = block.rows.map(
    (row) => new TableRow({ cantSplit: true, children: row.map((c, i) => cell(c, widths[i]!, false)) }),
  );
  const out: Array<Paragraph | Table> = [];
  if (breakBefore) out.push(new Paragraph({ pageBreakBefore: true, spacing: { after: 0 } }));
  out.push(
    new Table({
      width: { size: TEXT_WIDTH, type: WidthType.DXA },
      columnWidths: widths,
      layout: TableLayoutType.FIXED,
      rows: [header, ...body],
    }),
    new Paragraph({ spacing: { after: 80 } }),
  );
  return out;
}

const HEADINGS = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3 } as const;

/** Рендер списка блоков в docx. Разрыв страницы — через pageBreakBefore следующего абзаца. */
export async function renderDocx(blocks: Block[], meta: { title: string }): Promise<Buffer> {
  const children: Array<Paragraph | Table> = [];
  let breakBefore = false;
  const take = () => {
    const value = breakBefore;
    breakBefore = false;
    return value;
  };

  for (const block of blocks) {
    switch (block.kind) {
      case 'pageBreak':
        breakBefore = true;
        break;
      case 'title':
        children.push(new Paragraph({ heading: HeadingLevel.TITLE, pageBreakBefore: take(), children: [new TextRun(block.text)] }));
        break;
      case 'heading':
        children.push(new Paragraph({ heading: HEADINGS[block.level], pageBreakBefore: take(), children: [new TextRun(block.text)] }));
        break;
      case 'paragraph':
        children.push(new Paragraph({ pageBreakBefore: take(), spacing: { after: 100 }, children: runs(block.runs, { muted: block.muted, size: block.muted ? 18 : undefined }) }));
        break;
      case 'bullets':
        block.items.forEach((item, i) =>
          children.push(new Paragraph({ bullet: { level: 0 }, pageBreakBefore: i === 0 ? take() : false, spacing: { after: 60 }, children: runs(item) })),
        );
        break;
      case 'table':
        children.push(...table(block, take()));
        break;
    }
  }

  const doc = new Document({
    title: meta.title,
    creator: 'Глубокий рисёрч',
    styles: {
      default: { document: { run: { font: FONT, size: 20 }, paragraph: { alignment: AlignmentType.LEFT } } },
      paragraphStyles: [
        { id: 'Title', name: 'Title', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 34, bold: true, color: '1F3864', font: FONT }, paragraph: { spacing: { after: 80 } } },
        { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 26, bold: true, color: '1F3864', font: FONT }, paragraph: { spacing: { before: 240, after: 100 }, keepNext: true } },
        { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 22, bold: true, color: '2E5496', font: FONT }, paragraph: { spacing: { before: 160, after: 80 }, keepNext: true } },
        { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 20, bold: true, font: FONT }, paragraph: { spacing: { before: 120, after: 60 }, keepNext: true } },
      ],
    },
    sections: [
      {
        properties: { page: { size: { width: PAGE.width, height: PAGE.height }, margin: { top: PAGE.margin, bottom: PAGE.margin, left: PAGE.margin, right: PAGE.margin } } },
        children,
      },
    ],
  });
  return Packer.toBuffer(doc);
}
