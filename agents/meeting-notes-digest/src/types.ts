import type { AgentLlm } from '@office/agent-sdk';

/** Ошибка, текст которой показывается пользователю как есть (пустой ввод, нет речи, длинная запись…). */
export class DigestError extends Error {}

/** Одна часть источника: текст заметки, аудиофайл или запись с микрофона. */
export interface AudioRef {
  /** Имя файла во входе прогона (для `ctx.files.read`). */
  fileName: string;
  /** Подпись в промпте и расшифровке: «Файл «a.m4a»» или «Запись с микрофона 1». */
  label: string;
}

export interface NormalizedInput {
  text: string;
  audio: AudioRef[];
}

/** Моно 16 кГц, float32 — формат, который ждёт распознаватель. */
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
}

export interface TranscribeOptions {
  signal: AbortSignal;
  /** Длительность аудио в файлах, которые ещё ждут своей очереди: нужна для прогноза времени всей партии. */
  queuedSec?: number;
  /** Доля обработанной записи, 0…1. */
  onProgress?: (fraction: number) => void;
}

/** Распознавание речи; в тестах подменяется заглушкой. */
export interface Transcriber {
  transcribe(audio: DecodedAudio, opts: TranscribeOptions): Promise<Transcript>;
}

export interface Task {
  what: string;
  /** Исполнитель или направление — только если названы во входе. */
  who: string | null;
  /** Срок — только если назван во входе. */
  due: string | null;
}

/** Структурированный итог; текст результата собирает `render.ts`. */
export interface Digest {
  summary: string[];
  tasks: Task[];
  ideas: string[];
  risks: string[];
  /** Неразборчивые и оборванные места. */
  unclear: string[];
  /** Вопросы для уточнения. */
  questions: string[];
  /** Во входе нет содержания, из которого можно что-то свернуть. */
  empty: boolean;
}

/** Зависимости конвейера: в handler — настоящие, в тестах — заглушки. */
export interface Deps {
  llm: AgentLlm;
  /** Создаётся лениво: пока нет аудио, native-модуль распознавания не загружается. */
  transcriber: () => Transcriber;
}
