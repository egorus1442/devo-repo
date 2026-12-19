import {
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type FileChild,
} from 'docx';

function inlineRuns(text: string): TextRun[] {
  return text
    .split(/(\*\*[^*]+\*\*|(?<![\p{L}\d_])_[^_\n]+_(?![\p{L}\d_]))/gu)
    .filter((part) => part !== '')
    .map((part) => {
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return new TextRun({ text: part.slice(2, -2), bold: true });
      if (/^_[^_]+_$/.test(part)) return new TextRun({ text: part.slice(1, -1), italics: true });
      return new TextRun({ text: part });
    });
}

/** Ячейки строки таблицы: `\|` — символ внутри ячейки, а не граница. */
function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.replace(/\\\|/g, '|').trim());
}

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3] as const;

function buildTable(lines: string[]): Table {
  const rows = lines
    .filter((l) => !/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(l))
    .map(tableCells);
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: rows.map(
      (cells, rowIndex) =>
        new TableRow({
          tableHeader: rowIndex === 0,
          children: cells.map(
            (c) =>
              new TableCell({
                children: [
                  new Paragraph({ children: rowIndex === 0 ? [new TextRun({ text: c, bold: true })] : inlineRuns(c) }),
                ],
              }),
          ),
        }),
    ),
  });
}

export async function markdownToDocx(markdown: string): Promise<Buffer> {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const children: FileChild[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === '') continue;
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      children.push(new Paragraph({ heading: HEADINGS[heading[1]!.length - 1]!, children: inlineRuns(heading[2]!) }));
    } else if (line.trimStart().startsWith('|')) {
      const block: string[] = [];
      while (i < lines.length && lines[i]!.trimStart().startsWith('|')) block.push(lines[i++]!);
      i--;
      children.push(buildTable(block));
      children.push(new Paragraph({ children: [] }));
    } else if (/^\s*[-*]\s+/.test(line)) {
      children.push(new Paragraph({ bullet: { level: 0 }, children: inlineRuns(line.replace(/^\s*[-*]\s+/, '')) }));
    } else if (/^\s*\d+[.)]\s+/.test(line)) {
      children.push(new Paragraph({ children: inlineRuns(line.trim()), indent: { left: 360 } }));
    } else {
      children.push(new Paragraph({ children: inlineRuns(line), spacing: { after: 120 } }));
    }
  }
  const doc = new Document({ sections: [{ children }] });
  return Packer.toBuffer(doc);
}
