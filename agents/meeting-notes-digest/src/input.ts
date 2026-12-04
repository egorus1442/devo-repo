import { type AudioRef, DigestError, type NormalizedInput } from './types';

/** Форматы из ТЗ плюс те, в которых записывает микрофон браузера (Chrome/Firefox — webm, Safari — mp4). */
export const AUDIO_EXTENSIONS = ['.m4a', '.mp3', '.wav', '.ogg', '.webm', '.mp4', '.oga', '.opus'];

/** Сколько аудио можно передать за один запуск (поля `audio1…audio10` в agent.json). */
export const MAX_AUDIO_FILES = 10;

const AUDIO_KEY = /^audio(\d+)$/;
const MIC_NAME = /^recording-(\d+)\.[a-z0-9]+$/i;

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

function labelFor(fileName: string): string {
  const mic = MIC_NAME.exec(fileName);
  return mic ? `Запись с микрофона ${Number(mic[1])}` : `Файл «${fileName}»`;
}

/**
 * Приводит вход прогона к виду «текст + список аудио» в порядке номеров полей.
 * Пустой ввод и неподдерживаемый формат — понятная ошибка (`DigestError`), не пустой результат.
 */
export function normalizeInput(input: Record<string, unknown>): NormalizedInput {
  const text = typeof input.text === 'string' ? input.text.trim() : '';

  const audio: AudioRef[] = Object.entries(input)
    .flatMap(([key, value]) => {
      const match = AUDIO_KEY.exec(key);
      return match && typeof value === 'string' && value.trim() ? [{ n: Number(match[1]), fileName: value.trim() }] : [];
    })
    .sort((a, b) => a.n - b.n)
    .map(({ fileName }) => ({ fileName, label: labelFor(fileName) }));

  if (!text && audio.length === 0) {
    throw new DigestError('Пустой ввод: напишите текст, загрузите аудиофайл или запишите голос.');
  }
  if (audio.length > MAX_AUDIO_FILES) {
    throw new DigestError(`За один запуск можно передать не больше ${MAX_AUDIO_FILES} аудиозаписей, получено ${audio.length}.`);
  }
  for (const { fileName } of audio) {
    const ext = extensionOf(fileName);
    // Имя без расширения не отвергаем: формат определится по содержимому.
    if (ext && !AUDIO_EXTENSIONS.includes(ext)) {
      throw new DigestError(`Формат файла «${fileName}» не поддерживается. Загрузите запись в формате m4a, mp3, wav или ogg.`);
    }
  }
  return { text, audio };
}
