import type { FormValues, RunView } from '@office/office-ui';

/** Состояние экрана агента: открытый прогон, ошибка и номер «поколения» формы. */
export interface ScreenState {
  run: RunView | null;
  /** Ключ формы: при смене `InputForm` монтируется заново и становится пустой. */
  formKey: number;
  error: string | null;
}

export type ScreenAction =
  | { type: 'started' }
  | { type: 'polled'; run: RunView }
  | { type: 'selected'; run: RunView }
  | { type: 'reset' }
  | { type: 'failed'; message: string };

export const initialState: ScreenState = { run: null, formKey: 0, error: null };

/** Прогон идёт: сброс экрана в это время прервал бы наблюдение за ним. */
export function isActive(run: RunView | null): boolean {
  return run?.status === 'queued' || run?.status === 'running';
}

export function screenReducer(state: ScreenState, action: ScreenAction): ScreenState {
  switch (action.type) {
    case 'started':
      return { ...state, error: null };
    case 'polled':
      return { ...state, run: action.run };
    case 'selected':
      return { ...state, run: action.run, error: null };
    case 'reset':
      // Прежний текст, файлы, результат и ошибка исчезают: форма перемонтируется пустой.
      return { run: null, error: null, formKey: state.formKey + 1 };
    case 'failed':
      return { ...state, error: action.message };
  }
}

/** Должно совпадать с полями `audio1…audio10` в agent.json. */
export const MAX_AUDIO_FILES = 10;
/** Запись с микрофона обрывается сама: агент принимает не больше 20 минут аудио за запуск. */
export const MAX_RECORDING_SEC = 20 * 60;

const AUDIO_EXTENSIONS = ['.m4a', '.mp3', '.wav', '.ogg', '.webm', '.mp4', '.oga', '.opus'];

export function isAllowedAudio(file: { name: string }): boolean {
  const name = file.name.toLowerCase();
  return AUDIO_EXTENSIONS.some((ext) => name.endsWith(ext));
}

/** Значения формы для `POST /runs`: текст и аудио в полях `audio1…audioN` — по одному файлу на поле. */
export function buildRunValues(text: string, files: File[]): FormValues {
  const values: FormValues = {};
  if (text.trim()) values.text = text;
  files.forEach((file, index) => {
    values[`audio${index + 1}`] = file;
  });
  return values;
}

/** Можно ли запускать: есть текст или хотя бы один файл. */
export function hasInput(text: string, files: File[]): boolean {
  return text.trim().length > 0 || files.length > 0;
}

/** «1:05», «12:30»: таймер записи и длительности. */
export function formatDuration(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/** Формат записи по возможностям браузера: Chrome и Firefox — webm/opus, Safari — mp4. */
export function pickRecordingType(isSupported: (type: string) => boolean): string | undefined {
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((type) => isSupported(type));
}

/** Расширение файла записи по MIME-типу: по нему агент определяет подпись «Запись с микрофона». */
export function recordingExtension(mimeType: string): string {
  if (mimeType.includes('mp4')) return 'm4a';
  if (mimeType.includes('ogg')) return 'ogg';
  return 'webm';
}

export function recordingName(index: number, mimeType: string): string {
  return `recording-${index}.${recordingExtension(mimeType)}`;
}

export interface ResultBlock {
  title: string;
  body: string;
}

/** Результат агента → блоки «заголовок + текст» (формат задан `render.ts` агента: блоки через пустую строку). */
export function splitResult(result: string): ResultBlock[] {
  return result
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const [title = '', ...rest] = chunk.split('\n');
      return { title, body: rest.join('\n') };
    });
}

export interface ClipboardDeps {
  writeText?: (text: string) => Promise<void>;
  /** Запасной путь для iframe без права `clipboard-write`: скрытое поле + `execCommand('copy')`. */
  legacyCopy?: (text: string) => boolean;
}

/** Копирует текст в буфер обмена; `true` — получилось. */
export async function copyText(text: string, deps: ClipboardDeps): Promise<boolean> {
  if (deps.writeText) {
    try {
      await deps.writeText(text);
      return true;
    } catch {
      /* нет права на буфер (например, во фрейме) — пробуем запасной путь */
    }
  }
  try {
    return deps.legacyCopy?.(text) ?? false;
  } catch {
    return false;
  }
}

/** Настоящие зависимости браузера; вызывается только из обработчика клика. */
export function browserClipboard(): ClipboardDeps {
  return {
    writeText: navigator.clipboard ? (text) => navigator.clipboard.writeText(text) : undefined,
    legacyCopy: (text) => {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
      document.body.appendChild(area);
      area.select();
      try {
        return document.execCommand('copy');
      } finally {
        document.body.removeChild(area);
      }
    },
  };
}
