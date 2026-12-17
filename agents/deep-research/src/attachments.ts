import type { ChatContentPart } from '@office/agent-sdk';
import type { AttachmentNote } from './types';

export const MAX_DOC_CHARS = 24_000;
export const MAX_TABLE_ROWS = 60;
export const MAX_TABLE_CHARS = 16_000;
export const MAX_PROMPT_ATTACHMENTS_CHARS = 64_000;

export interface FormatAttachmentsOptions {
  /** Лимит символов текста или превью на один файл в промпте (по умолчанию 24 000 для документов и 16 000 для таблиц). */
  maxDocCharsPerFile?: number;
  /** Общий лимит символов на весь текстовый блок вложений (по умолчанию 64 000). */
  maxTotalChars?: number;
}

function truncateText(text: string, limit: number, marker: string): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n… [${marker}]`;
}

function hasDistinctSummary(summary: string, text: string | undefined): boolean {
  const cleanSummary = summary.replace(/\s+/g, ' ').trim();
  if (!cleanSummary) return false;
  if (!text) return false;
  const cleanText = text.replace(/\s+/g, ' ').trim();
  const probe = cleanSummary.slice(0, Math.min(80, cleanSummary.length));
  return !cleanText.startsWith(probe);
}

/**
 * Формирует структурированный текстовый блок вложений для промпта Главного агента:
 * - полные/расширенные тексты документов;
 * - схему колонок, общее число строк (`totalRows`), превью таблиц и пометку о доступе к полной таблице по имени `name`;
 * - список приложенных снимков с первичной выжимкой Секретаря.
 */
export function formatAttachmentsForPrompt(
  attachments: readonly AttachmentNote[],
  opts?: FormatAttachmentsOptions,
): string {
  if (attachments.length === 0) return '';

  const blocks: string[] = [];
  const images = attachments.filter((a) => a.kind === 'image');
  if (images.length > 0) {
    const hasMultimodal = images.some((img) => Boolean(img.dataUrl));
    const header = hasMultimodal
      ? `Приложенные снимки (${images.length}, переданы напрямую как изображения — изучи детали визуально):`
      : `Приложенные снимки (${images.length}):`;
    const lines = images.map(
      (img) => `- «${img.name}»${img.dataUrl ? '' : ' (только текстовая заметка)'}: ${img.summary}`,
    );
    blocks.push([header, ...lines].join('\n'));
  }

  for (const att of attachments) {
    if (att.kind === 'image') continue;

    if (att.kind === 'table') {
      const limit = opts?.maxDocCharsPerFile ?? MAX_TABLE_CHARS;
      const metaParts: string[] = [];
      if (att.tableMeta) {
        metaParts.push(`строк всего: ${att.tableMeta.totalRows}, в превью: ${att.tableMeta.sampleRows}`);
        metaParts.push(
          att.tableMeta.columns.length > 0
            ? `колонки (${att.tableMeta.columns.length}): ${att.tableMeta.columns.join(', ')}`
            : 'колонки не обнаружены',
        );
      }
      metaParts.push(`полная таблица доступна по имени файла «${att.name}» через ctx.files.readTable("${att.name}")`);
      const body = truncateText(att.text ?? att.summary, limit, 'превью таблицы сокращено');
      const summaryLine = hasDistinctSummary(att.summary, att.text) ? `Заметка Секретаря: ${att.summary}\n` : '';
      blocks.push(`Таблица «${att.name}» (${metaParts.join('; ')}):\n${summaryLine}${body}`);
      continue;
    }

    const limit = opts?.maxDocCharsPerFile ?? MAX_DOC_CHARS;
    const body = truncateText(att.text ?? att.summary, limit, 'текст документа сокращён');
    const summaryLine = hasDistinctSummary(att.summary, att.text) ? `Заметка Секретаря: ${att.summary}\n` : '';
    blocks.push(`Документ «${att.name}»:\n${summaryLine}${body}`);
  }

  const maxTotal = opts?.maxTotalChars ?? MAX_PROMPT_ATTACHMENTS_CHARS;
  return truncateText(blocks.join('\n\n'), maxTotal, 'часть вложений сокращена по общему лимиту контекста');
}

/**
 * Собирает контент `user`-сообщения для `llm.chat` / `chatJson`:
 * если среди вложений есть снимки с `dataUrl`, возвращает мультимодальный `ChatContentPart[]`,
 * иначе возвращает исходную строку `textPrompt` без обёрток.
 */
export function buildMultimodalUserContent(
  textPrompt: string,
  attachments: readonly Pick<AttachmentNote, 'kind' | 'dataUrl'>[] = [],
): string | ChatContentPart[] {
  const images = attachments.filter((a) => a.kind === 'image' && Boolean(a.dataUrl));
  if (images.length === 0) return textPrompt;
  return [
    { type: 'text', text: textPrompt },
    ...images.map(
      (img): ChatContentPart => ({
        type: 'image_url',
        image_url: { url: img.dataUrl! },
      }),
    ),
  ];
}
