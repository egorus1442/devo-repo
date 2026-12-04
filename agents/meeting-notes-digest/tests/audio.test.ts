import { describe, expect, it } from 'vitest';
import { decodeAudio, MAX_TOTAL_AUDIO_SEC, Resampler, TARGET_RATE } from '../src/audio';
import { DigestError } from '../src/types';
import { fixture, wav } from './helpers';

const NEVER = 1e9;

function rms(samples: Float32Array): number {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.sqrt(sum / Math.max(1, samples.length));
}

describe('Resampler', () => {
  it('16 кГц проходит без изменений, стерео сводится в моно средним', () => {
    const r = new Resampler(16000);
    r.push([Float32Array.from([1, 0.5]), Float32Array.from([0, 0.5])]);
    expect([...r.finish()]).toEqual([0.5, 0.5]);
  });

  it('48 кГц → 16 кГц: втрое меньше отсчётов, постоянный сигнал сохраняет уровень', () => {
    const r = new Resampler(48000);
    r.push([new Float32Array(48000).fill(0.25)]);
    const out = r.finish();
    expect(out).toHaveLength(16000);
    expect(Math.max(...out)).toBeCloseTo(0.25, 5);
    expect(Math.min(...out)).toBeCloseTo(0.25, 5);
  });

  it('44,1 кГц: длительность сохраняется с точностью до отсчёта', () => {
    const r = new Resampler(44100);
    r.push([new Float32Array(44100 * 2).fill(0.1)]);
    expect(r.finish().length).toBe(32000);
  });

  it('куски разной длины дают тот же результат, что один большой', () => {
    const signal = Float32Array.from({ length: 44100 }, (_, i) => Math.sin(i / 20));
    const whole = new Resampler(44100);
    whole.push([signal]);
    const chunked = new Resampler(44100);
    for (let at = 0; at < signal.length; at += 1001) chunked.push([signal.subarray(at, at + 1001)]);
    const a = whole.finish();
    const b = chunked.finish();
    expect(b.length).toBe(a.length);
    expect(Array.from(b).every((v, i) => Math.abs(v - a[i]!) < 1e-5)).toBe(true);
  });

  it('повышение частоты 8 кГц → 16 кГц удваивает число отсчётов', () => {
    const r = new Resampler(8000);
    r.push([new Float32Array(8000).fill(0.5)]);
    expect(r.finish()).toHaveLength(16000);
  });
});

describe('decodeAudio', () => {
  it('wav 16 кГц моно: длительность и уровень сохраняются', async () => {
    const out = await decodeAudio(wav({ seconds: 2 }), 'x', NEVER);
    expect(out.durationSec).toBeCloseTo(2, 2);
    expect(out.samples.length).toBe(32000);
    expect(rms(out.samples)).toBeGreaterThan(0.1);
  });

  it.each([
    [44100, 2],
    [48000, 2],
    [48000, 1],
  ])('wav %i Гц, каналов %i → моно 16 кГц', async (rate, channels) => {
    const out = await decodeAudio(wav({ seconds: 1.5, rate, channels, freq: 300 }), 'x', NEVER);
    expect(out.durationSec).toBeCloseTo(1.5, 2);
    expect(Math.abs(out.samples.length - 1.5 * TARGET_RATE)).toBeLessThanOrEqual(2);
    expect(rms(out.samples)).toBeGreaterThan(0.1);
  });

  it.each([
    ['sample.m4a', 2.3],
    ['sample.ogg', 0.3],
    ['sample.webm', 1],
    ['tone.mp3', 3],
  ])('читает %s', async (name, seconds) => {
    const out = await decodeAudio(fixture(name), name, NEVER);
    expect(out.durationSec).toBeGreaterThan(seconds - 0.1);
    expect(out.durationSec).toBeLessThan(seconds + 0.2);
    expect(out.samples.every((s) => Number.isFinite(s))).toBe(true);
  });

  it('не аудио — понятная ошибка с подписью файла', async () => {
    await expect(decodeAudio(Buffer.from('это не аудио'), 'Файл «x.wav»', NEVER)).rejects.toThrow('Файл «x.wav»: файл не удалось прочитать как аудио');
    await expect(decodeAudio(Buffer.alloc(0), 'x', NEVER)).rejects.toBeInstanceOf(DigestError);
  });

  it('длиннее лимита — ошибка, а не обрезанный результат', async () => {
    const promise = decodeAudio(wav({ seconds: 30, rate: 8000 }), 'Файл «long.wav»', 10);
    await expect(promise).rejects.toBeInstanceOf(DigestError);
    await expect(promise).rejects.toThrow(/больше 20 минут.*«Файл «long.wav»».*разделите/s);
  });

  it('ровно в лимит — проходит', async () => {
    const out = await decodeAudio(wav({ seconds: 10, rate: 8000 }), 'x', 10);
    expect(out.durationSec).toBeCloseTo(10, 1);
  });

  it('лимит суммарной длительности — 20 минут', () => {
    expect(MAX_TOTAL_AUDIO_SEC).toBe(1200);
  });
});
