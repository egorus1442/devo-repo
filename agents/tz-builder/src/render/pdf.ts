import { createPdf, compactMarkdownBlocks, pdfSafeText } from '@office/agent-sdk';
import { stripServiceBlock } from './serviceBlock.js';
export { pdfSafeText };

const INK = '#1F2328';
const HEADING = '#0F172A';

/** Markdown ТЗ → PDF (A4, Roboto). Служебный блок состояния в PDF не попадает. */
export async function markdownToPdf(md: string, render = createPdf): Promise<Buffer> {
  const clean = pdfSafeText(stripServiceBlock(md));
  const title = /^#\s+(.+)$/m.exec(clean)?.[1]?.trim() ?? 'Техническое задание';
  const definition = {
    pageSize: 'A4',
    pageMargins: [56, 52, 56, 52],
    info: { title, creator: 'Составитель ТЗ' },
    defaultStyle: { font: 'Roboto', fontSize: 10.5, lineHeight: 1.3, color: INK },
    footer: (current: number, total: number) => ({
      text: `${current} / ${total}`,
      fontSize: 7.5,
      color: '#9CA3AF',
      alignment: 'right',
      margin: [0, 18, 56, 0],
    }),
    styles: {
      title: { fontSize: 21, bold: true, color: HEADING, lineHeight: 1.15, margin: [0, 0, 0, 8] },
      h2: { fontSize: 14.5, bold: true, color: HEADING, margin: [0, 16, 0, 6] },
      h3: { fontSize: 12, bold: true, color: HEADING, margin: [0, 10, 0, 4] },
      p: { margin: [0, 0, 0, 8] },
    },
    content: compactMarkdownBlocks(clean),
  };
  return render(definition);
}
