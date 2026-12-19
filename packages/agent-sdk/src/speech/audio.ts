import { decodeChunked } from '@audio/decode';
import getType from 'audio-type';
import { SpeechError, type DecodedAudio } from './types.js';

export const TARGET_RATE = 16000;
/** Суммарный предел длительности аудио за запуск: больше агент не успевает обработать за время прогона. */
export const MAX_TOTAL_AUDIO_SEC = 1200;

const CHUNK_BYTES = 256 * 1024;
/** Форматы, которые мы принимаем после определения по содержимому (контейнер может не совпадать с расширением). */
const SUPPORTED = new Set(['wav', 'mp3', 'm4a', 'oga', 'opus', 'webm', 'flac', 'aac']);

/**
 * Потоковое сведение в моно и ресемплинг до 16 кГц усреднением по окну («площадь под сигналом»):
 * при понижении частоты это простой фильтр без алиасинга, при повышении — ступенчатая интерполяция.
 * Единицы целочисленные (входной отсчёт = 16000, выходной = частота входа), поэтому границы окон точны.
 */
export class Resampler {
  private readonly parts: Float32Array[] = [];
  private acc = 0;
  private binLeft: number;
  private out: number[] = [];

  constructor(private readonly inRate: number) {
    this.binLeft = inRate;
  }

  /** Принимает каналы одного куска декодера, сводит в моно и добавляет выходные отсчёты. */
  push(channels: Float32Array[]): void {
    const first = channels[0];
    if (!first) return;
    const n = first.length;
    const mono = new Float32Array(n);
    for (const ch of channels) for (let i = 0; i < n; i += 1) mono[i]! += ch[i] ?? 0;
    if (channels.length > 1) for (let i = 0; i < n; i += 1) mono[i]! /= channels.length;

    if (this.inRate === TARGET_RATE) {
      this.parts.push(mono);
      return;
    }
    for (let i = 0; i < n; i += 1) {
      const x = mono[i]!;
      let left = TARGET_RATE;
      while (left > 0) {
        const take = Math.min(left, this.binLeft);
        this.acc += x * take;
        left -= take;
        this.binLeft -= take;
        if (this.binLeft === 0) {
          this.out.push(this.acc / this.inRate);
          this.acc = 0;
          this.binLeft = this.inRate;
          if (this.out.length >= 65536) this.flushOut();
        }
      }
    }
  }

  private flushOut(): void {
    this.parts.push(Float32Array.from(this.out));
    this.out = [];
  }

  /** Склеивает результат; неполное последнее окно (меньше выходного отсчёта) отбрасывается. */
  finish(): Float32Array {
    if (this.out.length > 0) this.flushOut();
    const total = this.parts.reduce((sum, p) => sum + p.length, 0);
    const samples = new Float32Array(total);
    let at = 0;
    for (const p of this.parts) {
      samples.set(p, at);
      at += p.length;
    }
    this.parts.length = 0;
    return samples;
  }
}

async function* chunksOf(data: Uint8Array): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < data.length; at += CHUNK_BYTES) yield data.subarray(at, at + CHUNK_BYTES);
}

/**
 * Декодирует файл (формат по содержимому) в моно 16 кГц. Декодирование идёт кусками, исходные буферы
 * высокой частоты сразу отбрасываются; как только длительность превышает `maxSec`, разбор прекращается
 * с понятной ошибкой — обрезанный результат не возвращается никогда.
 */
export async function* decodeParts(
  data: Uint8Array,
  label: string,
  maxSec: number,
  split = true,
): AsyncGenerator<DecodedAudio> {
  // audio-type читает весь ArrayBuffer и игнорирует смещение Node Buffer.
  const type = getType(Uint8Array.from(data.subarray(0, 65536)));
  if (!type || !SUPPORTED.has(type)) throw new SpeechError(`${label}: файл не удалось прочитать как аудио.`);

  let resampler: Resampler | null = null;
  let rate = 0;
  let inputSamples = 0;
  let at = 0;
  try {
    for await (const piece of decodeChunked(chunksOf(data), type as Parameters<typeof decodeChunked>[1])) {
      if (!piece.channelData.length || !piece.sampleRate) continue;
      if (!resampler) {
        rate = piece.sampleRate;
        resampler = new Resampler(rate);
      } else if (piece.sampleRate !== rate) {
        throw new Error('sample rate changed');
      }
      inputSamples += piece.channelData[0]!.length;
      if (inputSamples / rate > maxSec) {
        throw new SpeechError(
          `Суммарная длительность аудио больше ${Math.round((split ? maxSec : MAX_TOTAL_AUDIO_SEC) / 60)} минут (остановились на «${label}»). ` +
            'Для такой записи агент не может честно выдать полный результат: разделите её на части и загрузите по очереди.',
        );
      }
      resampler.push(piece.channelData);
      if (split && inputSamples - at >= 120 * rate) {
        const samples = resampler.finish();
        yield { samples, durationSec: samples.length / TARGET_RATE };
        at = inputSamples;
      }
    }
  } catch (err) {
    if (err instanceof SpeechError) throw err;
    throw new SpeechError(`${label}: файл не удалось прочитать как аудио.`);
  }
  const samples = resampler?.finish() ?? new Float32Array(0);
  if (samples.length || !at) yield { samples, durationSec: samples.length / TARGET_RATE };
}
export async function decodeAudio(data: Uint8Array, label: string, maxSec: number) {
  for await (const part of decodeParts(data, label, maxSec, false)) return part;
  throw new SpeechError('Пустая запись');
}
