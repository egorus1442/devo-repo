import type { AgentLlm } from '@office/agent-sdk';

/** Ошибка, текст которой показывается пользователю как есть (пустой ввод, нет речи, длинная запись…). */
export { SpeechError as DigestError } from '@office/agent-sdk/speech/types';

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

import type { Transcriber } from '@office/agent-sdk/speech/types';
export type { DecodedAudio, Transcript, TranscribeOptions, Transcriber } from '@office/agent-sdk/speech/types';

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
