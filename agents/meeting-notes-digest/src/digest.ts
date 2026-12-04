import type { AgentContext } from '@office/agent-sdk';
import { decodeAudio, MAX_TOTAL_AUDIO_SEC } from './audio';
import { guardDigest } from './guard';
import { normalizeInput } from './input';
import { asString, asStringArray, chatJson } from './llmJson';
import { compressMessages, digestMessages, tooLong, type SourcePart } from './prompt';
import { isDigestEmpty, renderDigest } from './render';
import { type Deps, type DecodedAudio, type Digest, DigestError, type Task } from './types';

export type DigestOutput = {
  result: string;
  notice?: string;
  transcript?: string;
};

/** Неясных мест и вопросов не больше стольких: длинный список уточнений тонет в самом результате. */
const MAX_CLARIFICATIONS = 4;

const NO_VALUE = new Set(['null', 'none', 'нет', 'не указан', 'не указано', 'не названо', 'не назван', '-', '—']);

function asNullable(value: unknown): string | null {
  const text = asString(value, 200);
  return text && !NO_VALUE.has(text.toLowerCase()) ? text : null;
}

/** Ответ модели → `Digest`: лишнее отбрасывается, неверные типы превращаются в пустые значения. */
export function parseDigest(value: Record<string, unknown>): Digest {
  const tasks: Task[] = Array.isArray(value.tasks)
    ? value.tasks.flatMap((raw): Task[] => {
        if (typeof raw === 'string') return asString(raw) ? [{ what: asString(raw), who: null, due: null }] : [];
        if (!raw || typeof raw !== 'object') return [];
        const item = raw as Record<string, unknown>;
        const what = asString(item.what);
        return what ? [{ what, who: asNullable(item.who), due: asNullable(item.due) }] : [];
      })
    : [];
  return {
    empty: value.empty === true,
    summary: asStringArray(value.summary, 8, 500),
    tasks: tasks.slice(0, 50),
    ideas: asStringArray(value.ideas),
    risks: asStringArray(value.risks),
    unclear: asStringArray(value.unclear, MAX_CLARIFICATIONS),
    questions: asStringArray(value.questions, MAX_CLARIFICATIONS),
  };
}

/** Один проход: повторное сжатие модель превращает в перечень слов и начинает добавлять от себя. */
const MAX_COMPRESS_PASSES = 1;

/** Сжатие допустимо, только если оно сократило слова, а не выбросило пункты. */
function keepsContent(before: Digest, after: Digest): boolean {
  return (
    !isDigestEmpty(after) &&
    after.summary.length >= Math.min(3, before.summary.length) &&
    after.tasks.length >= before.tasks.length &&
    after.ideas.length >= before.ideas.length &&
    after.risks.length >= before.risks.length &&
    after.questions.length >= before.questions.length
  );
}

const MINUTES = (sec: number) => Math.max(1, Math.round(sec / 60));

/** Сводит поток мыслей (текст и/или аудио) в один результат из четырёх блоков. */
export async function runDigest(input: Record<string, unknown>, ctx: AgentContext, deps: Deps): Promise<DigestOutput> {
  const { text, audio } = normalizeInput(input);
  if (!deps.llm.available) {
    throw new DigestError('Языковая модель офиса недоступна: собрать сообщение сейчас нельзя. Обратитесь к администратору.');
  }

  const parts: SourcePart[] = [];
  const notes: string[] = [];
  const transcripts: string[] = [];
  let unclearCount = 0;

  if (text) parts.push({ label: 'Текст', body: text });

  if (audio.length > 0) {
    // Сначала декодируем всё: слишком длинная запись отвергается до долгого распознавания.
    ctx.progress(3, 'Читаю аудио');
    const decoded: Array<{ label: string; audio: DecodedAudio }> = [];
    let usedSec = 0;
    for (const ref of audio) {
      ctx.signal.throwIfAborted();
      let data: Buffer;
      try {
        data = await ctx.files.read(ref.fileName);
      } catch {
        throw new DigestError(`${ref.label}: файл не найден среди загруженных.`);
      }
      const clip = await decodeAudio(data, ref.label, MAX_TOTAL_AUDIO_SEC - usedSec);
      usedSec += clip.durationSec;
      decoded.push({ label: ref.label, audio: clip });
    }
    ctx.log(`Аудио: ${decoded.length} шт., ${MINUTES(usedSec)} мин`);

    const transcriber = deps.transcriber();
    let doneSec = 0;
    for (const [index, item] of decoded.entries()) {
      ctx.signal.throwIfAborted();
      const total = Math.max(usedSec, 1);
      ctx.progress(8 + Math.round((doneSec / total) * 60), `Распознаю речь: ${item.label}`);
      const transcript = await transcriber.transcribe(item.audio, {
        signal: ctx.signal,
        queuedSec: decoded.slice(index + 1).reduce((sum, d) => sum + d.audio.durationSec, 0),
        onProgress: (fraction) => ctx.progress(8 + Math.round(((doneSec + fraction * item.audio.durationSec) / total) * 60), `Распознаю речь: ${item.label}`),
      });
      doneSec += item.audio.durationSec;
      if (transcript.noSpeech) {
        notes.push(`${item.label}: разборчивой речи не найдено.`);
        continue;
      }
      unclearCount += transcript.unclearCount;
      parts.push({ label: item.label, body: transcript.text });
      transcripts.push(`${item.label}\n${transcript.text}`);
    }
  }

  if (parts.length === 0) {
    throw new DigestError(
      audio.length === 1
        ? 'В записи не найдено разборчивой речи (тишина, шум или слишком тихий голос), поэтому сообщение не составлено. Проверьте запись и повторите.'
        : 'Ни в одной из записей не найдено разборчивой речи, поэтому сообщение не составлено. Проверьте записи и повторите.',
    );
  }

  const sourceText = parts.map((part) => part.body).join('\n\n');
  ctx.progress(72, 'Собираю результат');
  const ask = await chatJson(deps.llm, digestMessages(parts), { model: 'smart', temperature: 0, maxTokens: 4000, signal: ctx.signal, retries: 1 });
  if (!ask.ok) throw new DigestError(`Не удалось собрать сообщение: ${ask.reason}. Повторите запуск чуть позже.`);

  const checked = (digest: Digest): { digest: Digest; dropped: number } => {
    const { digest: clean, dropped } = guardDigest(digest, sourceText);
    for (const item of dropped) ctx.log(`Убрано как не подтверждённое входом (${item.field}): ${item.value}`);
    return { digest: clean, dropped: dropped.length };
  };

  const first = checked(parseDigest(ask.value));
  let digest = first.digest;
  // Сколько пунктов и полей убрано из итогового результата: пользователь должен знать, что часть сказанного не вошла.
  let droppedCount = first.dropped;
  if (isDigestEmpty(digest)) {
    throw new DigestError('Во входе не нашлось содержания, из которого можно составить сообщение: нет ни фактов, ни задач, ни вопросов. Добавьте текст или запись по существу.');
  }

  let result = renderDigest(digest);
  // Результат должен быть короче заметки: один проход сжатия, если вышло длинно.
  for (let pass = 1; pass <= MAX_COMPRESS_PASSES && tooLong(result.length, sourceText.length); pass += 1) {
    ctx.progress(86 + pass * 3, 'Сокращаю результат');
    const shorter = await chatJson(deps.llm, compressMessages(digest), { model: 'fast', temperature: 0, maxTokens: 4000, signal: ctx.signal });
    if (!shorter.ok) {
      ctx.log(`Сокращение пропущено: ${shorter.reason}`);
      break;
    }
    const { digest: candidate, dropped: candidateDropped } = checked({ ...parseDigest(shorter.value), empty: false });
    const rendered = renderDigest(candidate);
    // Сжатие принимаем, только если стало короче, а пункты и резюме из 3 предложений не потерялись.
    const accepted = rendered.length < result.length && keepsContent(digest, candidate);
    ctx.log(`Сокращение ${pass}: ${result.length} → ${rendered.length} символов, ${accepted ? 'принято' : 'отклонено'}`);
    if (!accepted) break;
    digest = candidate;
    droppedCount += candidateDropped;
    result = rendered;
  }

  if (droppedCount > 0) notes.push(`Часть пунктов исключена как не подтверждённая записью или текстом (${droppedCount}): исполнители, сроки и числа, которых никто не называл, в результат не попадают.`);

  if (unclearCount > 0) notes.push(`В записи есть неразборчивые места (${unclearCount}): они помечены в блоке «Риски и открытые вопросы» и в расшифровке.`);
  ctx.progress(100, 'Готово');
  return {
    result,
    ...(notes.length > 0 ? { notice: notes.join('\n') } : {}),
    ...(transcripts.length > 0 ? { transcript: transcripts.join('\n\n') } : {}),
  };
}
