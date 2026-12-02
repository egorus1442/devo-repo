import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import pdfmake from 'pdfmake';
import { isHttpUrl, type Block, type Inline } from './blocks';

type Node = Record<string, unknown>;

const LINK_COLOR = '#0563C1';
const MUTED_COLOR = '#595959';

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

function runs(inlines: Inline[], opts: { muted?: boolean; bold?: boolean } = {}): Node[] {
  return inlines.map((i) => {
    const node: Node = { text: `${i.br ? '\n' : ''}${i.text}` };
    if (i.bold || opts.bold) node.bold = true;
    if (i.italic) node.italics = true;
    if (i.small) node.fontSize = 7.5;
    if (isHttpUrl(i.link)) {
      node.link = i.link;
      node.color = LINK_COLOR;
      node.decoration = 'underline';
    } else if (opts.muted) node.color = MUTED_COLOR;
    return node;
  });
}

function toContent(blocks: Block[]): Node[] {
  const content: Node[] = [];
  let breakBefore = false;
  const mark = (node: Node): Node => {
    if (breakBefore) {
      node.pageBreak = 'before';
      breakBefore = false;
    }
    return node;
  };

  for (const block of blocks) {
    switch (block.kind) {
      case 'pageBreak':
        breakBefore = true;
        break;
      case 'title':
        content.push(mark({ text: block.text, style: 'title' }));
        break;
      case 'heading':
        content.push(mark({ text: block.text, style: `h${block.level}` }));
        break;
      case 'paragraph':
        content.push(mark({ text: runs(block.runs, { muted: block.muted }), style: block.muted ? 'muted' : 'p' }));
        break;
      case 'bullets':
        content.push(mark({ ul: block.items.map((item) => ({ text: runs(item) })), margin: [0, 0, 0, 5] }));
        break;
      case 'table': {
        const total = block.widths.reduce((a, b) => a + b, 0) || 1;
        content.push(
          mark({
            table: {
              headerRows: 1,
              dontBreakRows: true,
              widths: block.widths.map((w) => `${((w / total) * 100).toFixed(1)}%`),
              body: [
                block.columns.map((c) => ({ text: c, bold: true, fillColor: '#E6ECF3', style: 'cell' })),
                ...block.rows.map((row) => row.map((cellInlines) => ({ text: runs(cellInlines), style: 'cell' }))),
              ],
            },
            layout: 'lightHorizontalLines',
            margin: [0, 2, 0, 8],
          }),
        );
        break;
      }
    }
  }
  return content;
}

/** Рендер списка блоков в pdf (A4, Roboto). Генератор не обращается в сеть и к файловой системе, кроме шрифтов. */
export async function renderPdf(blocks: Block[], meta: { title: string }): Promise<Buffer> {
  pdfmake.setFonts(loadFonts());
  pdfmake.setUrlAccessPolicy(() => false);
  pdfmake.setLocalAccessPolicy(() => false);
  const definition = {
    pageSize: 'A4',
    pageMargins: [40, 40, 40, 44],
    info: { title: meta.title, creator: 'Глубокий рисёрч' },
    defaultStyle: { font: 'Roboto', fontSize: 9.5, lineHeight: 1.15 },
    footer: (current: number, total: number) => ({ text: `${current} / ${total}`, alignment: 'center', fontSize: 8, color: '#888888' }),
    styles: {
      title: { fontSize: 17, bold: true, color: '#1F3864', margin: [0, 0, 0, 4] },
      h1: { fontSize: 13, bold: true, color: '#1F3864', margin: [0, 12, 0, 5] },
      h2: { fontSize: 11, bold: true, color: '#2E5496', margin: [0, 8, 0, 4] },
      h3: { fontSize: 10, bold: true, margin: [0, 6, 0, 3] },
      p: { margin: [0, 0, 0, 5] },
      muted: { fontSize: 8.5, margin: [0, 0, 0, 5], color: MUTED_COLOR },
      cell: { fontSize: 8, margin: [0, 1, 0, 1] },
    },
    content: toContent(blocks),
  };
  return pdfmake.createPdf(definition).getBuffer();
}
