import { describe, expect, it } from 'vitest';
import { AUDIO_EXTENSIONS, normalizeInput } from '../src/input';
import { DigestError } from '../src/types';

describe('normalizeInput', () => {
  it('обрезает пробелы вокруг текста', () => {
    expect(normalizeInput({ text: '  заметка \n' })).toEqual({ text: 'заметка', audio: [] });
  });

  it('собирает аудио по номеру поля, а не по порядку ключей', () => {
    const { audio } = normalizeInput({ audio10: 'j.mp3', audio2: 'b.wav', audio1: 'a.m4a' });
    expect(audio.map((a) => a.fileName)).toEqual(['a.m4a', 'b.wav', 'j.mp3']);
  });

  it('подписывает файлы по имени, а записи с микрофона — по номеру', () => {
    const { audio } = normalizeInput({ audio1: 'совещание.m4a', audio2: 'recording-2.webm' });
    expect(audio.map((a) => a.label)).toEqual(['Файл «совещание.m4a»', 'Запись с микрофона 2']);
  });

  it('принимает текст вместе с аудио и аудио без текста', () => {
    expect(normalizeInput({ text: 'т', audio1: 'a.ogg' }).audio).toHaveLength(1);
    expect(normalizeInput({ audio1: 'a.ogg' })).toMatchObject({ text: '', audio: [{ fileName: 'a.ogg' }] });
  });

  it.each(['.m4a', '.mp3', '.wav', '.ogg'])('принимает формат %s из ТЗ, в том числе в верхнем регистре', (ext) => {
    expect(AUDIO_EXTENSIONS).toContain(ext);
    expect(() => normalizeInput({ audio1: `note${ext.toUpperCase()}` })).not.toThrow();
  });

  it('принимает форматы записи с микрофона браузера', () => {
    for (const name of ['recording-1.webm', 'recording-1.mp4']) expect(() => normalizeInput({ audio1: name })).not.toThrow();
  });

  it('имя без расширения не отвергает: формат определится по содержимому', () => {
    expect(normalizeInput({ audio1: 'blob' }).audio).toHaveLength(1);
  });

  it('пустой ввод — понятная ошибка', () => {
    for (const input of [{}, { text: '' }, { text: '  \n ' }, { text: '', audio1: '  ' }, { audio1: 5 }]) {
      expect(() => normalizeInput(input)).toThrow(DigestError);
      expect(() => normalizeInput(input)).toThrow('Пустой ввод');
    }
  });

  it('неподдерживаемый формат называет файл', () => {
    expect(() => normalizeInput({ text: 'т', audio1: 'song.flac' })).toThrow('Формат файла «song.flac» не поддерживается');
    expect(() => normalizeInput({ audio1: 'notes.pdf' })).toThrow(DigestError);
  });

  it('больше десяти записей — ошибка', () => {
    const input = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`audio${i + 1}`, `a${i}.mp3`]));
    expect(() => normalizeInput(input)).toThrow('не больше 10');
  });

  it('поля, не похожие на audioN, игнорируются', () => {
    expect(() => normalizeInput({ audio: 'a.mp3', file: 'b.mp3', audio1x: 'c.mp3' })).toThrow('Пустой ввод');
  });
});
