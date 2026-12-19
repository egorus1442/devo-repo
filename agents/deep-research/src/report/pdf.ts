import { createPdf, markdownBlocks, reportColors as C } from '@office/agent-sdk';

function formatDate(date: Date): string {
  const months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  return `${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()}`;
}

/**
 * Рендер Markdown-отчёта в PDF (A4, Roboto). После заголовка — дата; раздел «Источники» начинается с новой страницы.
 * Генератор не обращается в сеть и к файловой системе, кроме шрифтов.
 */
export async function renderPdf(markdown: string, meta: { title: string; date: Date }, render = createPdf): Promise<Buffer> {

  const content = markdownBlocks(markdown);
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
              // Длинный заголовок полностью напечатан на первой странице. Не перекрываем им нумерацию.
              { text: meta.title.length > 110 ? '' : meta.title, fontSize: 7.5, color: '#9CA3AF', margin: [56, 0, 0, 0], width: '*' },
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
  return render(definition);
}
