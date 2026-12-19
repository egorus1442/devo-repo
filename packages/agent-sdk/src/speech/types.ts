export class SpeechError extends Error {}
export interface Segment {
  start: number;
  end: number;
  text: string;
  speaker?: number;
}

export interface DecodedAudio {
  samples: Float32Array;
  durationSec: number;
}

/** Расшифровка одной записи. */
export interface Transcript {
  /** Текст с метками `[неразборчиво 03:12–03:20]` на месте неразобранных мест. */
  text: string;
  durationSec: number;
  /** Сколько мест помечено как неразборчивые. */
  unclearCount: number;
  /** В записи нет речи (тишина, шум). */
  noSpeech: boolean;
  segments?: Segment[];
}

export interface TranscribeOptions {
  signal: AbortSignal;
  identify?: (samples: Float32Array) => number;
  offset?: number;
  /** Длительность аудио в файлах, которые ещё ждут своей очереди: нужна для прогноза времени всей партии. */
  queuedSec?: number;
  /** Доля обработанной записи, 0…1. */
  onProgress?: (fraction: number) => void;
}

/** Распознавание речи; в тестах подменяется заглушкой. */
export interface Transcriber {
  transcribe(audio: DecodedAudio, opts: TranscribeOptions): Promise<Transcript>;
}
