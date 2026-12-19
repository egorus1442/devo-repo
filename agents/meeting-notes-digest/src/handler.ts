import { defineAgent, type AgentContext } from '@office/agent-sdk';
import { createTranscriber } from './asr';
import { runDigest } from './digest';

/** Тонкий вход: собирает реальные зависимости (LLM, распознавание речи, время) и запускает свёртку. */
export async function handler(input: Record<string, unknown>, ctx: AgentContext) {
  return runDigest(input, ctx, {
    llm: ctx.llm,
    transcriber: () =>
      ctx.audio.enabled
        ? {
            transcribe: (audio, opts) =>
              ctx.audio.transcribe(Buffer.from(audio.samples.buffer, audio.samples.byteOffset, audio.samples.byteLength), {
                pcm: true,
                signal: opts.signal,
                onProgress: opts.onProgress,
              }),
          }
        : createTranscriber(),
  });
}

export default defineAgent(handler);
