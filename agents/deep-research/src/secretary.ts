import path from 'node:path';
import type {
  AgentContext,
  AgentFiles,
  AgentLlm,
  AgentQuestion,
  ChatContentPart,
  ChatMessage,
  TableRow,
} from '@office/agent-sdk';
import {
  buildMultimodalUserContent,
  formatAttachmentsForPrompt,
  type FormatAttachmentsOptions,
  MAX_DOC_CHARS,
  MAX_TABLE_CHARS,
  MAX_TABLE_ROWS,
} from './attachments';
import { SECRETARY_LIMIT_MS, type Budget } from './budget';
import { prepareImageForLlm, type PreparedImage, PROVIDER_MAX_IMAGE_BYTES } from './images';
import type { RunSettings } from './input';
import { asString, asStringArray, chatJson } from './llmJson';
import type { AttachmentNote, AttachmentTableMeta, ClarificationAnswer, ResearchMode, TaskSpec } from './types';

export {
  buildMultimodalUserContent,
  formatAttachmentsForPrompt,
  type FormatAttachmentsOptions,
  MAX_DOC_CHARS,
  MAX_TABLE_CHARS,
  MAX_TABLE_ROWS,
};

const IMAGE_MIMES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const TABLE_EXTS = new Set(['.xlsx', '.csv', '.tsv']);
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_IMAGES = 4;
const MIN_QUESTIONS = 2;
const MAX_QUESTIONS = 5;

export interface ParsedAttachment {
  name: string;
  kind: 'document' | 'table' | 'image';
  /** Извлечённый текст для документов (до 24 000 символов) и превью для таблиц (до 60 строк и 16 000 символов). */
  text?: string;
  /** Data URL для передачи снимка в мультимодальный `llm.chat`. */
  dataUrl?: string;
  /** Метаданные таблицы (все колонки и размер). */
  tableMeta?: AttachmentTableMeta;
}

function parseTableAttachment(rows: TableRow[]): { text: string; tableMeta: AttachmentTableMeta } {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  if (rows.length === 0) {
    return {
      text: '(таблица пуста)',
      tableMeta: { columns, totalRows: 0, sampleRows: 0 },
    };
  }
  const sample = rows.slice(0, MAX_TABLE_ROWS);
  const header = columns.join(' | ');
  const body = sample.map((row) =>
    columns.map((col) => String(row[col] ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)).join(' | '),
  );
  const suffix = rows.length > sample.length ? `\n… ещё строк: ${rows.length - sample.length}` : '';
  const text = `${header}\n${body.join('\n')}${suffix}`.slice(0, MAX_TABLE_CHARS);
  return {
    text,
    tableMeta: {
      columns,
      totalRows: rows.length,
      sampleRows: sample.length,
    },
  };
}

function normalizeDocumentText(rawText: string): string {
  return rawText
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_DOC_CHARS);
}

/** Читает вложения из `input/`: документы и таблицы — в текст, изображения — в base64 data URL. */
export async function readInputAttachments(
  names: string[],
  files: AgentFiles,
): Promise<{ parsed: ParsedAttachment[]; notes: string[] }> {
  const parsed: ParsedAttachment[] = [];
  const notes: string[] = [];
  let imageCount = 0;

  for (const rawName of names) {
    const name = rawName.trim();
    if (!name) continue;
    const ext = path.extname(name).toLowerCase();
    const mime = IMAGE_MIMES[ext];

    if (mime) {
      if (imageCount >= MAX_IMAGES) {
        notes.push(`Снимок «${name}» пропущен: поддерживается до ${MAX_IMAGES} изображений за раз.`);
        continue;
      }
      try {
        const buf = await files.read(name);
        if (buf.byteLength > MAX_IMAGE_BYTES) {
          notes.push(`Снимок «${name}» больше 25 МБ и пропущен.`);
          continue;
        }
        let image: PreparedImage;
        try {
          image = await prepareImageForLlm(buf, mime);
        } catch {
          if (buf.byteLength > PROVIDER_MAX_IMAGE_BYTES) {
            notes.push(`Снимок «${name}» не удалось уменьшить, а в исходном виде он слишком большой — пропущен.`);
            continue;
          }
          image = { mime, data: buf, resized: false };
        }
        imageCount += 1;
        parsed.push({
          name,
          kind: 'image',
          dataUrl: `data:${image.mime};base64,${image.data.toString('base64')}`,
        });
      } catch {
        notes.push(`Не удалось прочитать изображение «${name}».`);
      }
      continue;
    }

    if (TABLE_EXTS.has(ext)) {
      try {
        const rows = await files.readTable(name);
        const { text, tableMeta } = parseTableAttachment(rows);
        parsed.push({ name, kind: 'table', text, tableMeta });
      } catch {
        notes.push(`Не удалось разобрать таблицу «${name}».`);
      }
      continue;
    }

    try {
      const rawText = await files.readText(name);
      const clean = normalizeDocumentText(rawText);
      parsed.push({ name, kind: 'document', text: clean || '(пустой документ)' });
    } catch {
      notes.push(`Не удалось прочитать документ «${name}».`);
    }
  }

  return { parsed, notes };
}

interface RawSecretaryResponse {
  mode: ResearchMode;
  objective: string;
  knownFacts: string[];
  attachmentSummaries: Array<{ name: string; summary: string }>;
  prompt: string;
  questions: AgentQuestion[];
  assumptions: string[];
}

function parseQuestions(raw: unknown): AgentQuestion[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentQuestion[] = [];
  const usedIds = new Set<string>();
  for (const item of raw) {
    const obj = item as Record<string, unknown> | null;
    const question = asString(obj?.question ?? obj?.text, 240);
    if (!question) continue;
    let id = asString(obj?.id, 40)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (!id || usedIds.has(id)) id = `q_${out.length + 1}`;
    usedIds.add(id);
    const hint = asString(obj?.hint ?? obj?.why, 200);
    const options = asStringArray(obj?.options, 5, 80);
    out.push({
      id,
      question,
      ...(hint ? { hint } : {}),
      ...(options.length >= 2 ? { options } : {}),
      required: false,
    });
    if (out.length >= MAX_QUESTIONS) break;
  }
  return out;
}

export function parseSecretaryResponse(value: Record<string, unknown>, fallbackTopic: string): RawSecretaryResponse {
  const mode: ResearchMode = value.mode === 'investigation' ? 'investigation' : 'overview';
  const objective = typeof value.objective === 'string' && value.objective.trim()
    ? value.objective.replace(/\s+/g, ' ').trim()
    : fallbackTopic;
  const knownFacts = asStringArray(value.knownFacts, 12, 300);
  const attachmentSummaries = (Array.isArray(value.attachmentSummaries) ? value.attachmentSummaries : [])
    .map((item) => {
      const obj = item as Record<string, unknown> | null;
      return {
        name: asString(obj?.name, 120),
        summary: asString(obj?.summary, 400),
      };
    })
    .filter((a) => a.name && a.summary);
  const prompt =
    asString(value.prompt, 240) ||
    'Уточните известные детали, чтобы сузить круг версий (или нажмите «Продолжить с тем, что есть»).';
  const questions = mode === 'investigation' ? parseQuestions(value.questions) : [];
  const assumptions = asStringArray(value.assumptions, 4, 280);
  return { mode, objective, knownFacts, attachmentSummaries, prompt, questions, assumptions };
}

function buildSecretaryMessages(settings: RunSettings, attachments: ParsedAttachment[]): ChatMessage[] {
  const system = [
    'Ты — Секретарь аналитического агента-исследователя. Твоя задача — изучить входной запрос и вложения, определить характер задачи и при необходимости задать 2–5 точечных уточняющих вопросов перед запуском расследования.',
    'Правила:',
    '1. Никаких зашитых анкет или шаблонов под одну тему: оценивай только конкретную задачу пользователя.',
    '2. Определи поле mode:',
    '   - "overview" — общий обзорный, справочный или тематический запрос (например: обзор технологий, способов защиты, рынка, нормативной базы, либо короткая общая тема из 1–2 слов). Для "overview" НИКОГДА не задавай вопросов (questions: []).',
    '   - "investigation" — конкретное аналитическое расследование или инженерный разбор (конкретный объект, событие/инцидент, образец узла/детали/техники, приложенный снимок/документ, цепочка поставок или аномалия связи), где ответ нельзя просто списать с одной статьи и нужно проверять несколько версий.',
    '3. Если приложены изображения — внимательно разбери видимые детали (маркировки, разъёмы, элементы конструкции, следы доработок, рельеф, ориентиры) и запиши выжимку в attachmentSummaries и knownFacts.',
    '4. Для mode = "investigation": проверь, есть ли критические «белые пятна», которые человек может знать, но не указал (например: окно дат/времени, район или условия обнаружения, питание/интерфейсы/размеры узла, сопутствующие признаки).',
    '   - Если вводных уже достаточно для выдвижения и проверки версий — верни questions: [].',
    '   - Если не хватает ключевых улик — сформулируй от 2 до 5 коротких точечных вопросов (questions). У каждого вопроса: id (латиницей), question (по-русски), hint (зачем эта деталь для отсева версий), при уместности — options (2–4 коротких варианта).',
    '5. В assumptions запиши 1–3 разумных допущения на случай, если дополнительных сведений нет.',
    'Ответ — строго JSON без пояснений:',
    '{"mode":"overview|investigation","objective":"…","knownFacts":["…"],"attachmentSummaries":[{"name":"…","summary":"…"}],"prompt":"…","questions":[{"id":"timeframe","question":"…","hint":"…","options":["…"]}],"assumptions":["…"]}',
  ].join('\n');

  const docBlocks = attachments
    .filter((a) => a.kind !== 'image')
    .map((a) => {
      if (a.kind === 'table' && a.tableMeta) {
        const cols = a.tableMeta.columns.length > 0 ? `; колонки: ${a.tableMeta.columns.join(', ')}` : '';
        return `Вложение «${a.name}» (таблица, строк: ${a.tableMeta.totalRows}${cols}):\n${a.text ?? ''}`;
      }
      return `Вложение «${a.name}» (${a.kind === 'table' ? 'таблица' : 'документ'}):\n${a.text ?? ''}`;
    });

  const imageNames = attachments.filter((a) => a.kind === 'image').map((a) => a.name);
  const textContent = [
    `Запрос пользователя: ${settings.topic}`,
    imageNames.length > 0 ? `Приложенные изображения (${imageNames.length}): ${imageNames.join(', ')}` : '',
    ...docBlocks,
  ]
    .filter(Boolean)
    .join('\n\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: buildMultimodalUserContent(textContent, attachments) },
  ];
}

export function mergeAttachmentNotes(
  parsed: ParsedAttachment[],
  fromModel: Array<{ name: string; summary: string }>,
): AttachmentNote[] {
  const byName = new Map(fromModel.map((item) => [item.name.toLowerCase(), item.summary]));
  return parsed.map((item) => {
    const modelSummary = byName.get(item.name.toLowerCase());
    const compactText = (item.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 320);
    const fallback =
      item.kind === 'image'
        ? 'Приложено изображение (описание моделью не получено).'
        : compactText || (item.kind === 'table' ? '(таблица пуста)' : '(пустой документ)');
    return {
      name: item.name,
      kind: item.kind,
      summary: modelSummary || fallback,
      ...(item.text !== undefined ? { text: item.text } : {}),
      ...(item.dataUrl !== undefined ? { dataUrl: item.dataUrl } : {}),
      ...(item.tableMeta !== undefined ? { tableMeta: item.tableMeta } : {}),
    };
  });
}

async function summarizeReplyImages(
  llm: AgentLlm,
  topic: string,
  images: ParsedAttachment[],
  budget: Budget,
): Promise<Array<{ name: string; summary: string }>> {
  if (!llm.available || images.length === 0) return [];
  const parts: ChatContentPart[] = [
    {
      type: 'text',
      text: `Задача: ${topic}\nКратко опиши ключевые технические и визуальные детали на дополнительных снимках (${images.map((i) => i.name).join(', ')}). Ответ JSON: {"attachmentSummaries":[{"name":"…","summary":"…"}]}`,
    },
    ...images.map((img): ChatContentPart => ({ type: 'image_url', image_url: { url: img.dataUrl! } })),
  ];
  const res = await chatJson(
    llm,
    [
      { role: 'system', content: 'Ты — Секретарь аналитического агента. Извлеки сухие факты со снимков в JSON.' },
      { role: 'user', content: parts },
    ],
    { model: 'smart', temperature: 0.1, signal: budget.signalFor(SECRETARY_LIMIT_MS) },
  );
  if (!res.ok || !Array.isArray(res.value.attachmentSummaries)) return [];
  return res.value.attachmentSummaries
    .map((x) => {
      const obj = x as Record<string, unknown> | null;
      return { name: asString(obj?.name, 120), summary: asString(obj?.summary, 400) };
    })
    .filter((x) => x.name && x.summary);
}

/**
 * Шаг 2 схемы: Секретарь.
 * Разбирает запрос и вложения, при нехватке вводных для расследования ставит прогон
 * на паузу через `ctx.askQuestions(...)` и собирает итоговое ТЗ (`TaskSpec`).
 */
export async function runSecretary(args: {
  settings: RunSettings;
  ctx: AgentContext;
  llm: AgentLlm;
  budget: Budget;
  progress?: (percent: number, text: string) => void;
}): Promise<TaskSpec> {
  const { settings, ctx, llm, budget, progress } = args;
  const { parsed: initialAttachments, notes } = await readInputAttachments(settings.attachments, ctx.files);

  if (initialAttachments.length > 0) {
    progress?.(6, `Читаю вложения (${initialAttachments.length})`);
  }

  // Без модели паузу не ставим: собираем прямое ТЗ из текста и прочитанных документов/таблиц.
  if (!llm.available) {
    const attachmentNotes = mergeAttachmentNotes(initialAttachments, []);
    const knownFacts = attachmentNotes
      .filter((a) => a.kind !== 'image' && a.summary)
      .map((a) => `Из файла «${a.name}»: ${a.summary}`);
    if (initialAttachments.some((a) => a.kind === 'image')) {
      notes.push('Приложенные изображения не разобраны: языковая модель недоступна.');
    }
    return {
      mode: 'overview',
      originalTopic: settings.topic,
      objective: settings.topic,
      knownFacts,
      attachments: attachmentNotes,
      clarifications: [],
      skippedClarification: false,
      assumptions: [],
      notes,
    };
  }

  const messages = buildSecretaryMessages(settings, initialAttachments);
  const response = await chatJson(llm, messages, {
    model: 'smart',
    temperature: 0.2,
    signal: budget.signalFor(SECRETARY_LIMIT_MS),
  });

  if (!response.ok) {
    notes.push(`Первичный разбор Секретаря выполнен упрощённо: ${response.reason}.`);
    const attachmentNotes = mergeAttachmentNotes(initialAttachments, []);
    return {
      mode: 'overview',
      originalTopic: settings.topic,
      objective: settings.topic,
      knownFacts: attachmentNotes.filter((a) => a.kind !== 'image').map((a) => `Из файла «${a.name}»: ${a.summary}`),
      attachments: attachmentNotes,
      clarifications: [],
      skippedClarification: false,
      assumptions: [],
      notes,
    };
  }

  const draft = parseSecretaryResponse(response.value, settings.topic);
  const allAttachmentNotes = mergeAttachmentNotes(initialAttachments, draft.attachmentSummaries);
  const knownFacts = [...draft.knownFacts];
  for (const att of allAttachmentNotes) {
    const line = `Вложение «${att.name}»: ${att.summary}`;
    if (att.summary && !knownFacts.some((f) => f.includes(att.name))) {
      knownFacts.push(line);
    }
  }

  // Обзорный запрос или уже достаточно данных (вопросов меньше MIN_QUESTIONS) — идём сразу дальше.
  if (draft.mode === 'overview' || draft.questions.length < MIN_QUESTIONS) {
    return {
      mode: draft.mode,
      originalTopic: settings.topic,
      objective: draft.objective,
      knownFacts,
      attachments: allAttachmentNotes,
      clarifications: [],
      skippedClarification: false,
      assumptions: draft.assumptions,
      notes,
    };
  }

  // Расследование с пробелами: ставим прогон на паузу и ждём ответов человека (таймер бюджета стоит на паузе).
  budget.pause();
  let reply;
  try {
    reply = await ctx.askQuestions(draft.questions, { prompt: draft.prompt });
  } finally {
    budget.resume();
  }

  const clarifications: ClarificationAnswer[] = [];
  if (!reply.skipped) {
    for (const q of draft.questions) {
      const answer = asString(reply.answers[q.id], 500);
      if (answer) {
        clarifications.push({ id: q.id, question: q.question, answer });
        knownFacts.push(`${q.question} — ${answer}`);
      }
    }
    if (reply.comment) {
      const comment = asString(reply.comment, 600);
      if (comment) {
        clarifications.push({ id: 'comment', question: 'Дополнительный комментарий', answer: comment });
        knownFacts.push(`Комментарий пользователя: ${comment}`);
      }
    }
  }

  if (reply.files && reply.files.length > 0) {
    const extra = await readInputAttachments(reply.files, ctx.files);
    notes.push(...extra.notes);
    const extraImages = extra.parsed.filter((a) => a.kind === 'image');
    const extraSummaries = await summarizeReplyImages(llm, draft.objective, extraImages, budget);
    const mergedExtra = mergeAttachmentNotes(extra.parsed, extraSummaries);
    for (const att of mergedExtra) {
      const existingIdx = allAttachmentNotes.findIndex((item) => item.name === att.name);
      if (existingIdx >= 0) allAttachmentNotes[existingIdx] = att;
      else allAttachmentNotes.push(att);
      knownFacts.push(`Дополнительное вложение «${att.name}»: ${att.summary}`);
    }
  }

  const answeredSome = clarifications.length > 0 || Boolean(reply.files?.length);
  const assumptions = [...draft.assumptions];
  if (reply.skipped || !answeredSome) {
    if (assumptions.length === 0) {
      assumptions.push('Дополнительные вводные не предоставлены: расследование проведено по первичным данным с разбором нескольких версий.');
    }
  }

  return {
    mode: 'investigation',
    originalTopic: settings.topic,
    objective: draft.objective,
    knownFacts,
    attachments: allAttachmentNotes,
    clarifications,
    skippedClarification: reply.skipped,
    assumptions: assumptions.slice(0, 4),
    notes,
  };
}
