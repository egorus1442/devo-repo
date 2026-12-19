import {
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  PageNumber,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type FileChild,
} from 'docx';
import { markdownBlocks } from './report.js';
import { createPdf } from './pdf.js';
import { diagramFromCode, PALETTE } from './diagrams.js';
import { parseMarkdown, inlineText, type MdBlock } from './markdown.js';
import { markdownToDocx } from '../docxWriter.js';

interface Style {
  fontSize?: number;
  color?: string;
  bold?: boolean;
  font?: string;
  align?: 'left' | 'center' | 'right';
}
type Cell = string | number | { text: string; colSpan?: number; rowSpan?: number };
export type Block = Style &
  (
    | { type: 'text' | 'heading'; text: string; level?: number }
    | { type: 'list'; items: string[]; ordered?: boolean }
    | { type: 'table'; data: Cell[][]; headerColor?: string; striped?: boolean }
    | { type: 'chart'; chart: 'bar' | 'pie' | 'line'; data: Record<string, unknown>; colors?: string[] }
    | { type: 'image'; file: string; width?: number }
  );
export interface DocumentSpec {
  style?: Style & {
    textColor?: string;
    accentColor?: string;
    margins?: [number, number, number, number];
    pageSize?: 'A4' | 'A5' | 'LETTER';
    orientation?: 'portrait' | 'landscape';
  };
  fonts?: Record<string, string>;
  header?: { text?: string; logo?: string };
  footer?: { text?: string; pageNumbers?: boolean };
  toc?: boolean;
  content: Block[] | string;
}
type Read = (file: string) => Promise<Buffer>;
type Picture = { data: Buffer; width: number; height: number };
function fromMarkdown(block: MdBlock): Block[] {
  switch (block.type) {
    case 'heading':
      return [{ type: 'heading', text: inlineText(block.content), level: block.level }];
    case 'paragraph':
      return [{ type: 'text', text: inlineText(block.content) }];
    case 'table':
      return [{ type: 'table', data: [block.header, ...block.rows].map((row) => row.map(inlineText)) }];
    case 'list':
      return block.items.flatMap((item, i) => [
        { type: 'text' as const, text: (block.ordered ? i + block.start + '. ' : '• ') + inlineText(item.content) },
        ...(item.children ? fromMarkdown(item.children) : []),
      ]);
    case 'code':
      return [{ type: 'text', text: block.text }];
    case 'quote':
      return block.children.flatMap(fromMarkdown);
    case 'hr':
      return [{ type: 'text', text: '──────────────' }];
  }
}

async function picture(block: Extract<Block, { type: 'image' | 'chart' }>, read: Read): Promise<Picture> {
  const { default: sharp } = await import('sharp');
  let original: Buffer;
  if (block.type === 'chart') {
    const diagram = diagramFromCode('chart', JSON.stringify({ ...block.data, type: block.chart }));
    if (!diagram) throw new Error('Проверьте labels, series и values диаграммы');
    const colors = block.colors ?? [];
    const svg = diagram.svg.replace(/#[A-F0-9]{6}/gi, (v) => {
      const color = colors[PALETTE.indexOf(v) % colors.length];
      return color && /^#[a-f0-9]{6}$/i.test(color) ? color : v;
    });
    original = Buffer.from(svg);
  } else {
    original = block.file.startsWith('data:image/')
      ? Buffer.from(block.file.split(',')[1] ?? '', 'base64')
      : await read(block.file);
  }
  const { data, info } = await sharp(original, { limitInputPixels: 40000000 }).png().toBuffer({ resolveWithObject: true });
  const width = Math.min(460, block.type === 'image' ? (block.width ?? info.width) : 460);
  return { data, width, height: Math.round((width * info.height) / info.width) };
}

function cells(rows: Cell[][]) {
  if (!rows.length || !rows.every((row) => Array.isArray(row))) throw new Error('Ожидалась таблица строк');
  return rows.map((row) =>
    row.map((cell) => (typeof cell === 'object' ? cell : { text: String(cell), colSpan: 1, rowSpan: 1 })),
  );
}

export async function renderDocument(format: 'pdf' | 'docx', input: DocumentSpec | string, read: Read): Promise<Buffer> {
  if (typeof input === 'string' && format === 'docx') return markdownToDocx(input);
  if (typeof input === 'string')
    return createPdf({
      pageSize: 'A4',
      pageMargins: [56, 52, 56, 52],
      defaultStyle: { font: 'Roboto', fontSize: 11, lineHeight: 1.3 },
      styles: {
        title: { bold: true, fontSize: 21 },
        h2: { bold: true, fontSize: 16 },
        h3: { bold: true, fontSize: 14 },
        h4: { bold: true, fontSize: 12 },
        p: { margin: [0, 0, 0, 8] },
      },
      content: markdownBlocks(input),
    });
  const spec = input;
  const { style = {}, header, footer } = spec;
  const [left, top, right, bottom] = style.margins ?? [50, 55, 50, 55];
  const pages = { A4: [595, 842], A5: [420, 595], LETTER: [612, 792] };
  const [width, height] = pages[style.pageSize ?? 'A4']!;
  if (!Array.isArray(spec.content) && typeof spec.content !== 'string')
    throw new Error('Передайте Markdown или массив content');
  const blocks = typeof spec.content === 'string' ? parseMarkdown(spec.content).flatMap(fromMarkdown) : [...spec.content];
  if (spec.toc) {
    const items = blocks.flatMap((b) => (b.type === 'heading' ? [b.text] : []));
    blocks.unshift({ type: 'text', text: 'Оглавление', bold: true }, { type: 'list', ordered: true, items });
  }
  const logo = header?.logo ? await picture({ type: 'image', file: header.logo, width: 32 }, read) : undefined;
  const word = format === 'docx';
  const children: FileChild[] = [];
  const content: Record<string, unknown>[] = [];
  const imageRun = (p: Picture) =>
    new ImageRun({
      type: 'png',
      data: p.data,
      transformation: { width: Math.round((p.width * 4) / 3), height: Math.round((p.height * 4) / 3) },
    });
  const pdfImage = (p: Picture) => ({ image: 'data:image/png;base64,' + p.data.toString('base64'), width: p.width });
  const accent = style.accentColor ?? '#2357A6';
  for (const b of blocks) {
    if (!['heading', 'text', 'list', 'table', 'image', 'chart'].includes(b.type)) throw new Error('Неизвестный тип блока');
    const heading = b.type === 'heading';
    const color = b.color ?? (heading ? accent : (style.textColor ?? style.color ?? '#202530'));
    const fontSize = b.fontSize ?? (heading ? 18 : (style.fontSize ?? 11));
    const bold = b.bold ?? (heading || style.bold);
    const font = b.font ?? style.font ?? 'Roboto';
    const alignment = b.align ?? style.align ?? 'left';
    const pdfStyle = { color, fontSize, bold, alignment, margin: [0, 0, 0, 8], font };
    const run = (text: string, head = false) =>
      new TextRun({ text, font, size: fontSize * 2, bold: head || bold, color: head ? 'FFFFFF' : color.replace('#', '') });
    if (b.type === 'image' || b.type === 'chart') {
      const p = await picture(b, read);
      if (word) children.push(new Paragraph({ alignment, children: [imageRun(p)] }));
      else content.push({ ...pdfStyle, ...pdfImage(p) });
    } else if (b.type === 'table') {
      const rows = cells(b.data);
      for (const row of rows)
        for (const { colSpan = 1, rowSpan = 1 } of row) {
          if (
            !Number.isInteger(colSpan) ||
            !Number.isInteger(rowSpan) ||
            colSpan < 1 ||
            colSpan > 100 ||
            rowSpan < 1 ||
            rowSpan > rows.length
          )
            throw new Error('Неверные границы ячейки');
        }
      const fill = (i: number) => (i === 0 ? (b.headerColor ?? accent) : b.striped && i % 2 ? '#F0F3F8' : '#FFFFFF');
      if (word)
        children.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: rows.map(
              (row, i) =>
                new TableRow({
                  tableHeader: i === 0,
                  children: row.map(
                    (c) =>
                      new TableCell({
                        columnSpan: c.colSpan,
                        rowSpan: c.rowSpan,
                        shading: { fill: fill(i).slice(1) },
                        children: [new Paragraph({ children: [run(c.text, i === 0)] })],
                      }),
                  ),
                }),
            ),
          }),
        );
      else {
        const body: Record<string, unknown>[][] = rows.map(() => []);
        rows.forEach((row, i) => {
          let j = 0;
          for (const cell of row) {
            while (body[i]![j]) j++;
            const { text, colSpan = 1, rowSpan = 1 } = cell;
            if (rowSpan > rows.length - i) throw new Error('Неверные границы ячейки');
            for (let y = i; y < i + rowSpan; y++) for (let x = j; x < j + colSpan; x++) body[y]![x] = {};
            body[i]![j] = {
              text,
              colSpan,
              rowSpan,
              fillColor: fill(i),
              color: i === 0 ? '#FFFFFF' : color,
              bold: i === 0 || bold,
            };
          }
        });
        if (!body[0]?.length || body.some((row) => row.length !== body[0]!.length))
          throw new Error('Проверьте число колонок таблицы');
        content.push({ ...pdfStyle, table: { body, headerRows: 1, widths: body[0].map(() => '*') } });
      }
    } else {
      const lines = b.type === 'list' ? b.items.map((s, i) => (b.ordered ? i + 1 + '. ' : '• ') + s) : [b.text];
      for (const text of lines) {
        if (word)
          children.push(
            new Paragraph({
              alignment,
              children: [run(text)],
              heading:
                b.type === 'heading'
                  ? [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][(b.level ?? 1) - 1]
                  : undefined,
              spacing: { after: 140 },
            }),
          );
        else content.push({ ...pdfStyle, text });
      }
    }
  }
  const fonts: Record<string, Buffer> = {};
  if (!word)
    for (const [family, file] of Object.entries(spec.fonts ?? {})) {
      if (!/^[\p{L}0-9 _-]{1,60}$/u.test(family) || !/\.(ttf|otf)$/i.test(file))
        throw new Error('Проверьте семейство и имя файла шрифта');
      fonts[family] = await read(file);
    }
  if (!word)
    return createPdf(
      {
        pageSize: style.pageSize ?? 'A4',
        pageOrientation: style.orientation ?? 'portrait',
        pageMargins: [left, top, right, bottom],
        header: header
          ? { columns: [...(logo ? [pdfImage(logo)] : []), { text: header.text ?? '' }], margin: [left, 10, right, 0] }
          : undefined,
        footer: footer
          ? (p: number, n: number) => ({
              text: [footer.text, footer.pageNumbers ? p + ' / ' + n : ''].filter(Boolean).join('   '),
              alignment: 'right',
              margin: [left, 8, right, 0],
            })
          : undefined,
        content,
      },
      fonts,
    );
  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: { width: width! * 20, height: height! * 20, orientation: style.orientation ?? 'portrait' },
            margin: { left: left * 20, right: right * 20, top: top * 20, bottom: bottom * 20, header: 200, footer: 200 },
          },
        },
        headers: header
          ? {
              default: new Header({
                children: [new Paragraph({ children: [...(logo ? [imageRun(logo)] : []), new TextRun(header.text ?? '')] })],
              }),
            }
          : undefined,
        footers: footer
          ? {
              default: new Footer({
                children: [
                  new Paragraph({
                    alignment: 'right',
                    children: [
                      new TextRun({
                        children: [
                          footer.text ?? '',
                          ...(footer.pageNumbers ? [' ', PageNumber.CURRENT, ' / ', PageNumber.TOTAL_PAGES] : []),
                        ],
                      }),
                    ],
                  }),
                ],
              }),
            }
          : undefined,
        children,
      },
    ],
  });
  return Packer.toBuffer(doc);
}
