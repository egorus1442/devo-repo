/**
 * Единая нарезка текста для RAG-сервиса платформы Devo Офис (ТЗ, раздел 3.3).
 *
 * - Размер фрагмента ~800 токенов (~2800 символов при ~3.5 символа/токен для русско-английского текста),
 *   перекрытие ~100 токенов (~350 символов).
 * - Обычный текст и Markdown режутся по границам заголовков и абзацев, сохраняя текущий заголовок в meta.section.
 * - Текст таблиц (строки «колонка: значение» из SDK либо meta.format === 'table') режется строго по строкам
 *   с записью диапазона строк (rowStart, rowEnd) в meta.
 */

export const RAG_EMBEDDING_DIMENSIONS = 1536;
export const RAG_MAX_DOC_BYTES = 5 * 1024 * 1024;
export const RAG_MAX_RUN_BYTES = 20 * 1024 * 1024;
export const RAG_MAX_RUN_CHUNKS = 10_000;

export const RAG_TARGET_TOKENS = 800;
export const RAG_OVERLAP_TOKENS = 100;
const CHARS_PER_TOKEN = 3.5;

export const RAG_TARGET_CHARS = Math.round(RAG_TARGET_TOKENS * CHARS_PER_TOKEN); // 2800
export const RAG_OVERLAP_CHARS = Math.round(RAG_OVERLAP_TOKENS * CHARS_PER_TOKEN); // 350
const MAX_SINGLE_ROW_CHARS = RAG_TARGET_CHARS * 2;

export interface RagChunkInput {
  chunkIndex: number;
  text: string;
  meta: Record<string, unknown>;
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/;
const KEY_VALUE_PAIR_RE = /^[^:\n]{1,80}:\s+\S/;

/** Эвристика для табличного текста из строк вида «колонка: значение; колонка2: значение2». */
export function looksLikeTableText(text: string): boolean {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return false;
  let kvLines = 0;
  let multiPairLines = 0;
  for (const line of lines) {
    if (HEADING_RE.test(line)) return false;
    if (KEY_VALUE_PAIR_RE.test(line)) {
      kvLines += 1;
      if ((line.includes('; ') || line.includes(' | ')) && /[^:\n]{1,80}:\s+.*(?:;\s+|\s+\|\s+)[^:\n]{1,80}:\s+/.test(line)) {
        multiPairLines += 1;
      }
    }
  }
  // Строки с одной парой «Автор: …», «Дата: …» бывают и в обычном тексте, поэтому таблицей считаются только многоколоночные строки.
  return multiPairLines >= Math.ceil(lines.length * 0.6) && kvLines === lines.length;
}

function splitLongPiece(piece: string, targetChars: number, overlapChars: number): string[] {
  const trimmed = piece.trim();
  if (!trimmed) return [];
  if (trimmed.length <= targetChars) return [trimmed];

  // Сначала режем по предложениям и переводам строк.
  const sentences = trimmed
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (sentences.length > 1) {
    const result: string[] = [];
    let current: string[] = [];
    let currentLen = 0;

    const flush = () => {
      if (current.length === 0) return;
      result.push(current.join(' '));
      const kept: string[] = [];
      let keptLen = 0;
      for (let i = current.length - 1; i >= 0; i--) {
        const s = current[i]!;
        const added = kept.length === 0 ? s.length : s.length + 1;
        if (keptLen + added > overlapChars) break;
        kept.unshift(s);
        keptLen += added;
      }
      current = kept;
      currentLen = keptLen;
    };

    for (const sentence of sentences) {
      if (sentence.length > targetChars) {
        if (current.length > 0) {
          result.push(current.join(' '));
          current = [];
          currentLen = 0;
        }
        result.push(...splitByWordsOrChars(sentence, targetChars, overlapChars));
        continue;
      }
      const added = currentLen === 0 ? sentence.length : sentence.length + 1;
      if (currentLen > 0 && currentLen + added > targetChars) {
        flush();
      }
      const nextAdded = currentLen === 0 ? sentence.length : sentence.length + 1;
      if (currentLen > 0 && currentLen + nextAdded > targetChars) {
        result.push(current.join(' '));
        current = [];
        currentLen = 0;
      }
      current.push(sentence);
      currentLen += currentLen === 0 ? sentence.length : sentence.length + 1;
    }
    if (current.length > 0) {
      const tail = current.join(' ');
      if (result.length === 0 || result[result.length - 1] !== tail) {
        result.push(tail);
      }
    }
    return result;
  }

  return splitByWordsOrChars(trimmed, targetChars, overlapChars);
}

function splitByWordsOrChars(text: string, targetChars: number, overlapChars: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= 1) {
    const out: string[] = [];
    const step = Math.max(1, targetChars - overlapChars);
    for (let at = 0; at < text.length; at += step) {
      out.push(text.slice(at, at + targetChars));
      if (at + targetChars >= text.length) break;
    }
    return out;
  }

  const out: string[] = [];
  let start = 0;
  while (start < words.length) {
    let end = start;
    let len = 0;
    while (end < words.length) {
      const w = words[end]!;
      if (w.length > targetChars && end === start) {
        out.push(...splitByWordsOrChars(w, targetChars, overlapChars));
        end += 1;
        start = end;
        len = 0;
        break;
      }
      const nextLen = len === 0 ? w.length : len + 1 + w.length;
      if (len > 0 && nextLen > targetChars) break;
      len = nextLen;
      end += 1;
    }
    if (len > 0) {
      out.push(words.slice(start, end).join(' '));
      if (end >= words.length) break;
      let back = end;
      let backLen = 0;
      while (back > start + 1) {
        const prev = words[back - 1]!;
        const added = backLen === 0 ? prev.length : backLen + 1 + prev.length;
        if (added > overlapChars) break;
        backLen = added;
        back -= 1;
      }
      start = back < end ? back : end;
    }
  }
  return out;
}

function chunkTableLines(
  text: string,
  baseMeta: Record<string, unknown>,
  targetChars: number,
  overlapChars: number,
): RagChunkInput[] {
  const rawLines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (rawLines.length === 0) return [];

  const rows: Array<{ row: number; text: string }> = [];
  rawLines.forEach((line, idx) => {
    const rowNum = idx + 1;
    if (line.length <= MAX_SINGLE_ROW_CHARS) {
      rows.push({ row: rowNum, text: line });
    } else {
      for (const part of splitByWordsOrChars(line, targetChars, overlapChars)) {
        rows.push({ row: rowNum, text: part });
      }
    }
  });

  const chunks: RagChunkInput[] = [];
  let start = 0;
  while (start < rows.length) {
    let end = start;
    let len = 0;
    while (end < rows.length) {
      const rowText = rows[end]!.text;
      const nextLen = len === 0 ? rowText.length : len + 1 + rowText.length;
      if (len > 0 && nextLen > targetChars) break;
      len = nextLen;
      end += 1;
    }
    const slice = rows.slice(start, end);
    chunks.push({
      chunkIndex: chunks.length,
      text: slice.map((r) => r.text).join('\n'),
      meta: {
        ...baseMeta,
        format: 'table',
        rowStart: slice[0]!.row,
        rowEnd: slice[slice.length - 1]!.row,
      },
    });
    if (end >= rows.length) break;

    let back = end;
    let backLen = 0;
    while (back > start + 1) {
      const prev = rows[back - 1]!.text;
      const added = backLen === 0 ? prev.length : backLen + 1 + prev.length;
      if (added > overlapChars) break;
      backLen = added;
      back -= 1;
    }
    start = back < end ? back : end;
  }

  return chunks;
}

interface ProseBlock {
  section?: string;
  isHeadingStart: boolean;
  text: string;
}

function parseProseBlocks(text: string): ProseBlock[] {
  const lines = text.split('\n');
  const blocks: ProseBlock[] = [];
  let currentSection: string | undefined;
  let paragraphLines: string[] = [];
  let pendingHeadingLine: string | undefined;

  const flushParagraph = () => {
    const body = paragraphLines.join('\n').trim();
    paragraphLines = [];
    if (!body && !pendingHeadingLine) return;
    const combined = pendingHeadingLine ? (body ? `${pendingHeadingLine}\n\n${body}` : pendingHeadingLine) : body;
    blocks.push({
      ...(currentSection ? { section: currentSection } : {}),
      isHeadingStart: Boolean(pendingHeadingLine),
      text: combined,
    });
    pendingHeadingLine = undefined;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const headingMatch = HEADING_RE.exec(trimmed);
    if (headingMatch) {
      flushParagraph();
      currentSection = headingMatch[2]!.trim();
      pendingHeadingLine = trimmed;
      continue;
    }
    if (trimmed === '') {
      if (paragraphLines.length > 0) flushParagraph();
      continue;
    }
    paragraphLines.push(rawLine.trimEnd());
  }
  flushParagraph();

  return blocks;
}

export function chunkRagText(
  rawText: string,
  docMeta?: Record<string, unknown>,
  opts: { targetChars?: number; overlapChars?: number } = {},
): RagChunkInput[] {
  const normalized = rawText.replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return [];

  const targetChars = opts.targetChars ?? RAG_TARGET_CHARS;
  const overlapChars = opts.overlapChars ?? RAG_OVERLAP_CHARS;
  const baseMeta: Record<string, unknown> = docMeta ? { ...docMeta } : {};

  if (baseMeta.format === 'table' || looksLikeTableText(normalized)) {
    return chunkTableLines(normalized, baseMeta, targetChars, overlapChars);
  }

  const rawBlocks = parseProseBlocks(normalized);
  const expanded: ProseBlock[] = [];
  for (const block of rawBlocks) {
    if (block.text.length <= targetChars) {
      expanded.push(block);
    } else {
      const pieces = splitLongPiece(block.text, targetChars, overlapChars);
      pieces.forEach((piece, idx) => {
        expanded.push({
          ...(block.section ? { section: block.section } : {}),
          isHeadingStart: block.isHeadingStart && idx === 0,
          text: piece,
        });
      });
    }
  }

  const chunks: RagChunkInput[] = [];
  let buffer: ProseBlock[] = [];
  let bufferLen = 0;
  let bufferSection: string | undefined;

  const emitBuffer = (keepOverlap: boolean) => {
    if (buffer.length === 0) return;
    const chunkText = buffer.map((b) => b.text).join('\n\n');
    const section = bufferSection ?? buffer.find((b) => b.section)?.section;
    chunks.push({
      chunkIndex: chunks.length,
      text: chunkText,
      meta: {
        ...baseMeta,
        ...(section ? { section } : {}),
      },
    });
    if (!keepOverlap) {
      buffer = [];
      bufferLen = 0;
      bufferSection = undefined;
      return;
    }
    const kept: ProseBlock[] = [];
    let keptLen = 0;
    for (let i = buffer.length - 1; i >= 0; i--) {
      const b = buffer[i]!;
      const added = kept.length === 0 ? b.text.length : b.text.length + 2;
      if (keptLen + added > overlapChars) break;
      kept.unshift(b);
      keptLen += added;
    }
    buffer = kept;
    bufferLen = keptLen;
    bufferSection = kept.find((b) => b.section)?.section;
  };

  for (const block of expanded) {
    // На новом заголовке закрываем накопленный фрагмент без переноса старого раздела, если буфер уже содержательный.
    if (block.isHeadingStart && bufferLen >= overlapChars) {
      emitBuffer(false);
    }

    const added = bufferLen === 0 ? block.text.length : block.text.length + 2;
    if (bufferLen > 0 && bufferLen + added > targetChars) {
      emitBuffer(!block.isHeadingStart);
      const afterOverlapAdded = bufferLen === 0 ? block.text.length : block.text.length + 2;
      if (bufferLen > 0 && bufferLen + afterOverlapAdded > targetChars) {
        buffer = [];
        bufferLen = 0;
        bufferSection = undefined;
      }
    }

    if (!bufferSection && block.section) {
      bufferSection = block.section;
    }
    buffer.push(block);
    bufferLen += buffer.length === 1 ? block.text.length : block.text.length + 2;
  }

  if (buffer.length > 0) {
    const tailText = buffer.map((b) => b.text).join('\n\n');
    if (chunks.length === 0 || chunks[chunks.length - 1]!.text !== tailText) {
      emitBuffer(false);
    }
  }

  return chunks;
}
