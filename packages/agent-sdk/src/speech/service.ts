import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { createTranscriber, modelInstalled, MODELS_DIR } from './asr.js';
import { decodeParts, TARGET_RATE } from './audio.js';
import type { Transcript, DecodedAudio, Segment } from './types.js';

const speakerModel = MODELS_DIR + 'speaker.onnx';
export function speechStatus() {
  return { available: modelInstalled(), diarization: existsSync(speakerModel) };
}
interface Stream {
  acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void;
}
interface Extractor {
  createStream(): Stream;
  isReady(s: Stream): boolean;
  compute(s: Stream, external: boolean): Float32Array;
}
let extractor: Extractor | undefined;
function newSession() {
  if (!existsSync(speakerModel)) throw new Error('Модель диаризации не установлена');
  const { SpeakerEmbeddingExtractor } = createRequire(import.meta.url)('sherpa-onnx-node');
  const model: Extractor = (extractor ??= new SpeakerEmbeddingExtractor({
    model: speakerModel,
    numThreads: 1,
    provider: 'cpu',
    debug: false,
  }));
  // Центры кластеров хранятся только в пределах одной записи и общие для всех её частей.
  const voices: Float32Array[] = [];
  let previous = 1;
  return (samples: Float32Array) => {
    const stream = model.createStream();
    stream.acceptWaveform({ samples, sampleRate: TARGET_RATE });
    if (!model.isReady(stream)) return previous;
    const vector = model.compute(stream, false);
    const length = Math.hypot(...vector);
    if (!length) return previous;
    const normalized = vector.map((v) => v / length);
    // Порог косинусного сходства для WeSpeaker. Короткие междометия наследуют предыдущий голос.
    let best = 0.52;
    let index = -1;
    voices.forEach((v, i) => {
      const score = v.reduce((sum, value, j) => sum + value * normalized[j]!, 0);
      if (score > best) {
        best = score;
        index = i;
      }
    });
    if (index < 0) {
      if (samples.length < TARGET_RATE * 0.7 && voices.length) return previous;
      index = voices.push(normalized) - 1;
    }
    previous = index + 1;
    return previous;
  };
}

let queue = Promise.resolve();
export function transcribe(
  bytes: Buffer,
  options: { maxMinutes: number; diarization?: boolean; pcm?: boolean; signal: AbortSignal; progress: (n: number) => void },
) {
  const job = queue.then(async () => {
    options.signal.throwIfAborted();
    if (options.pcm && options.diarization) throw new Error('Для диаризации передайте аудиофайл');
    const identify = options.diarization ? newSession() : undefined;
    const maxSec = options.maxMinutes * 60;
    const recognizer = createTranscriber({ budgetSec: options.pcm ? 420 : Infinity });
    const result: Transcript & { segments: Segment[] } = {
      text: '',
      durationSec: 0,
      noSpeech: true,
      unclearCount: 0,
      segments: [],
    };
    let parts: DecodedAudio[] | AsyncIterable<DecodedAudio>;
    if (options.pcm) {
      if (bytes.length % 4 || bytes.length > Math.min(1200, maxSec) * TARGET_RATE * 4)
        throw new Error('Недопустимый размер PCM');
      const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
      parts = [{ samples, durationSec: samples.length / TARGET_RATE }];
    } else parts = decodeParts(bytes, 'Аудио', maxSec);
    for await (const part of parts) {
      options.signal.throwIfAborted();
      const offset = result.durationSec;
      const out = await recognizer.transcribe(part, {
        identify,
        offset,
        signal: options.signal,
        onProgress: (f) => options.progress(options.pcm ? f : (offset + part.durationSec * f) / maxSec),
      });
      result.durationSec += part.durationSec;
      result.unclearCount += out.unclearCount;
      result.noSpeech &&= out.noSpeech;
      result.segments.push(...(out.segments ?? []));
      result.text = [result.text, out.text].filter(Boolean).join(identify ? '\n' : ' ');
    }
    options.progress(1);
    return result;
  });
  queue = job.then(
    () => {},
    () => {},
  );
  return job;
}
