import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { TARGET_RATE } from './audio.js';
import { SpeechError, type DecodedAudio, type Transcript, type TranscribeOptions, type Transcriber } from './types.js';

/** Модели лежат в SDK на хосте платформы, вне образов приложений. */
export const MODELS_DIR = fileURLToPath(new URL('../../models/', import.meta.url));
const GIGAAM_DIR = `${MODELS_DIR}gigaam/`;
const VAD_MODEL = `${MODELS_DIR}silero_vad.onnx`;

/** Время на распознавание за прогон; остаток таймаута (10 мин) уходит на загрузку, декодирование и LLM. */
export const ASR_BUDGET_SEC = 420;
/** Сколько секунд наблюдаем за скоростью, прежде чем делать прогноз. */
const MIN_PROBE_SEC = 20;
const WINDOW = 512;
/** Речь короче этого порога с пустым текстом — шум, а не потерянное слово. */
const MIN_UNCLEAR_SEGMENT_SEC = 1.5;
/** Меньше стольких символов в секунду на сегменте ≥ 3 с — распознано явно не всё. */
const MIN_CHARS_PER_SEC = 2;

interface SherpaRecognizer {
  createStream(): { acceptWaveform(w: { sampleRate: number; samples: Float32Array }): void };
  decodeAsync(stream: unknown): Promise<{ text: string }>;
}
interface SherpaVad {
  acceptWaveform(samples: Float32Array): void;
  flush(): void;
  isEmpty(): boolean;
  front(): { start: number; samples: Float32Array };
  pop(): void;
}
interface SherpaModule {
  OfflineRecognizer: { createAsync(config: unknown): Promise<SherpaRecognizer> };
  Vad: new (config: unknown, bufferSizeInSeconds: number) => SherpaVad;
}

let sherpa: SherpaModule | null = null;
let recognizer: Promise<SherpaRecognizer> | null = null;

export function modelInstalled(): boolean {
  return existsSync(`${GIGAAM_DIR}model.int8.onnx`) && existsSync(`${GIGAAM_DIR}tokens.txt`) && existsSync(VAD_MODEL);
}

/** Native-модуль грузится только при наличии аудио: тексты и юнит-тесты его не трогают. */
function loadSherpa(): SherpaModule {
  if (sherpa) return sherpa;
  try {
    sherpa = createRequire(import.meta.url)('sherpa-onnx-node') as SherpaModule;
    return sherpa;
  } catch {
    throw new SpeechError(
      'Распознавание речи недоступно: не удалось загрузить модуль распознавания. Текстовый ввод работает.',
    );
  }
}

/** Распознаватель создаётся один раз на процесс (загрузка модели ~2 с). */
function getRecognizer(): Promise<SherpaRecognizer> {
  if (!modelInstalled()) {
    throw new SpeechError('Распознавание речи недоступно: модель не установлена. Текстовый ввод работает.');
  }
  const mod = loadSherpa();
  recognizer ??= mod.OfflineRecognizer.createAsync({
    featConfig: { sampleRate: TARGET_RATE, featureDim: 64 },
    modelConfig: {
      nemoCtc: { model: `${GIGAAM_DIR}model.int8.onnx` },
      tokens: `${GIGAAM_DIR}tokens.txt`,
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
    },
  });
  // Сбой загрузки не кешируем: следующий прогон попробует снова.
  recognizer.catch(() => {
    recognizer = null;
  });
  return recognizer;
}

export function formatClock(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * Прогноз полного времени распознавания по уже измеренной скорости: `null`, пока данных мало.
 * `doneSec` — сколько аудио обработано за `elapsedSec`, `totalSec` — сколько его всего (с учётом следующих файлов).
 */
export function projectedTotalSec(elapsedSec: number, doneSec: number, totalSec: number): number | null {
  if (elapsedSec < MIN_PROBE_SEC || doneSec <= 0) return null;
  return (elapsedSec / doneSec) * totalSec;
}

/** Помечать ли сегмент как неразборчивый: пусто или подозрительно мало текста для такой длительности. */
export function isUnclear(text: string, durationSec: number): boolean {
  const chars = text.replace(/\s/g, '').length;
  if (durationSec < MIN_UNCLEAR_SEGMENT_SEC) return false;
  if (chars === 0) return true;
  return durationSec >= 3 && chars / durationSec < MIN_CHARS_PER_SEC;
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

/** VAD режет запись на фразы не длиннее 20 с (так модель работает без потери качества). */
async function speechSegments(vadModel: SherpaModule['Vad'], samples: Float32Array, signal: AbortSignal) {
  const vad = new vadModel(
    {
      sileroVad: {
        model: VAD_MODEL,
        threshold: 0.5,
        minSpeechDuration: 0.25,
        minSilenceDuration: 0.5,
        maxSpeechDuration: 20,
        windowSize: WINDOW,
      },
      sampleRate: TARGET_RATE,
      numThreads: 1,
      debug: false,
    },
    60,
  );
  const segments: Array<{ start: number; samples: Float32Array }> = [];
  const drain = () => {
    while (!vad.isEmpty()) {
      const { start, samples: part } = vad.front();
      segments.push({ start, samples: Float32Array.from(part) });
      vad.pop();
    }
  };
  for (let at = 0, windows = 0; at + WINDOW <= samples.length; at += WINDOW, windows += 1) {
    vad.acceptWaveform(samples.subarray(at, at + WINDOW));
    drain();
    // Раз в ~3 с аудио отдаём управление: сервер должен отвечать на опрос прогона.
    if (windows % 100 === 0) {
      await tick();
      signal.throwIfAborted();
    }
  }
  vad.flush();
  drain();
  return segments;
}

export interface SherpaTranscriberOptions {
  /** Сколько секунд отведено на распознавание всей партии файлов. */
  budgetSec?: number;
  now?: () => number;
}

/** Распознавание GigaAM v3 (CTC) через sherpa-onnx: VAD → фразы → текст с пометками неразборчивых мест. */
export function createTranscriber(options: SherpaTranscriberOptions = {}): Transcriber {
  const now = options.now ?? Date.now;
  const budgetSec = options.budgetSec ?? ASR_BUDGET_SEC;
  const startedAt = now();
  /** Аудио, уже обработанное предыдущими файлами этого прогона. */
  let doneBefore = 0;

  return {
    async transcribe(audio: DecodedAudio, opts: TranscribeOptions): Promise<Transcript> {
      const rec = await getRecognizer();
      const mod = loadSherpa();
      const segments = await speechSegments(mod.Vad, audio.samples, opts.signal);
      if (segments.length === 0) return { text: '', durationSec: audio.durationSec, unclearCount: 0, noSpeech: true };

      const speechTotal = segments.reduce((sum, s) => sum + s.samples.length, 0) / TARGET_RATE;
      const parts: string[] = [];
      const timestamps: import('./types.js').Segment[] = [];
      let unclearCount = 0;
      let recognizedChars = 0;
      let doneSec = 0;
      for (const [index, segment] of segments.entries()) {
        opts.signal.throwIfAborted();
        const stream = rec.createStream();
        stream.acceptWaveform({ sampleRate: TARGET_RATE, samples: segment.samples });
        const text = (await rec.decodeAsync(stream)).text.trim();
        const seconds = segment.samples.length / TARGET_RATE;
        const from = segment.start / TARGET_RATE + (opts.offset ?? 0);
        const speaker = opts.identify?.(segment.samples);
        timestamps.push({ start: from, end: from + seconds, speaker, text });
        recognizedChars += text.replace(/\s/g, '').length;
        if (text)
          parts.push(speaker ? `[${formatClock(from)}–${formatClock(from + seconds)}] Спикер ${speaker}: ${text}` : text);
        if (isUnclear(text, seconds)) {
          parts.push(`[неразборчиво ${formatClock(from)}–${formatClock(from + seconds)}]`);
          unclearCount += 1;
        }
        doneSec += seconds;
        opts.onProgress?.((index + 1) / segments.length);

        // Сторож времени: честная ошибка вместо прогона, который не уложится в бюджет.
        const elapsed = (now() - startedAt) / 1000;
        const projected = projectedTotalSec(elapsed, doneBefore + doneSec, doneBefore + speechTotal + (opts.queuedSec ?? 0));
        if (projected !== null && projected > budgetSec) {
          throw new SpeechError(
            `Распознавание идёт слишком медленно: оставшаяся запись не обработается за отведённое время (около ${Math.round(budgetSec / 60)} мин). ` +
              'Разделите запись на части и загрузите по очереди.',
          );
        }
      }
      doneBefore += speechTotal;
      return {
        text: parts.join(opts.identify ? '\n' : ' '),
        segments: timestamps,
        durationSec: audio.durationSec,
        unclearCount,
        noSpeech: recognizedChars === 0,
      };
    },
  };
}
