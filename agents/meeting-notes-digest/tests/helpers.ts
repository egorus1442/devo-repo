import { readFileSync } from 'node:fs';
import type { ChatMessage } from '@office/agent-sdk';
import type { Transcript, Transcriber } from '../src/types';

export function fixture(name: string): Buffer {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
}

/** Текст из входа примера приёмки (`requirements/examples/<id>/input/input.json`). */
export function exampleText(id: string): string {
  const url = new URL(`../requirements/examples/${id}/input/input.json`, import.meta.url);
  return (JSON.parse(readFileSync(url, 'utf8')) as { text: string }).text;
}

/** WAV 16 бит: `channels` каналов, синус `freq` Гц, `seconds` секунд. */
export function wav(opts: { seconds: number; rate?: number; channels?: number; freq?: number }): Buffer {
  const { seconds, rate = 16000, channels = 1, freq = 440 } = opts;
  const frames = Math.round(seconds * rate);
  const data = Buffer.alloc(frames * channels * 2);
  for (let i = 0; i < frames; i += 1) {
    const v = Math.round(8000 * Math.sin((2 * Math.PI * freq * i) / rate));
    for (let c = 0; c < channels; c += 1) data.writeInt16LE(v, (i * channels + c) * 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * channels * 2, 28);
  head.writeUInt16LE(channels * 2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

/** Ответ модели в формате JSON из промпта; поля по умолчанию пусты. */
export function digestJson(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return { empty: false, summary: [], tasks: [], ideas: [], risks: [], unclear: [], questions: [], ...patch };
}

export interface FakeLlm {
  available: boolean;
  chat: (messages: ChatMessage[], opts?: { model?: string; json?: boolean; temperature?: number; maxTokens?: number }) => Promise<string>;
  chatRaw: () => Promise<unknown>;
  /** Все вызовы: уровень модели и текст пользовательского сообщения. */
  calls: Array<{ model?: string; json?: boolean; temperature?: number; maxTokens?: number; system: string; user: string }>;
}

/** Заглушка LLM: отвечает по очереди заданными значениями (объект → JSON, строка как есть, Error → бросает). */
export function fakeLlm(replies: Array<unknown>, available = true): FakeLlm {
  const calls: FakeLlm['calls'] = [];
  let next = 0;
  return {
    available,
    calls,
    chatRaw: async () => ({}),
    chat: async (messages, opts) => {
      const system = messages.find((m) => m.role === 'system')?.content;
      const user = messages[messages.length - 1]?.content;
      calls.push({ ...opts, system: String(system), user: String(user) });
      const reply = replies[Math.min(next, replies.length - 1)];
      next += 1;
      if (reply instanceof Error) throw reply;
      return typeof reply === 'string' ? reply : JSON.stringify(reply);
    },
  };
}

export const noTranscriber: Transcriber = {
  transcribe: () => Promise.reject(new Error('распознавание не должно вызываться')),
};

export function transcript(patch: Partial<Transcript> = {}): Transcript {
  return { text: 'Сканеры придут позже.', durationSec: 5, unclearCount: 0, noSpeech: false, ...patch };
}
