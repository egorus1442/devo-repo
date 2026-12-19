import type { AgentLlm, ChatMessage, ChatOptions } from './types.js';

export class LlmUnavailableError extends Error {
  constructor(message = 'LLM-шлюз не настроен (нет OFFICE_LLM_URL)') {
    super(message);
    this.name = 'LlmUnavailableError';
  }
}

const REQUEST_TIMEOUT_MS = 240_000;

/** Клиент LLM-шлюза офиса: OpenAI-совместимый /v1/chat/completions с токеном агента. */
export function createLlm(env: NodeJS.ProcessEnv = process.env, runId?: string): AgentLlm {
  const chatRaw = async (messages: ChatMessage[], opts: ChatOptions = {}): Promise<unknown> => {
    const base = env.OFFICE_LLM_URL?.replace(/\/+$/, '');
    if (!base) throw new LlmUnavailableError();
    const body: Record<string, unknown> = {
      model: opts.model ?? env.OFFICE_LLM_MODEL ?? 'default',
      messages,
    };
    if (opts.temperature !== undefined) body.temperature = opts.temperature;
    if (opts.maxTokens !== undefined) body.max_tokens = opts.maxTokens;
    if (opts.json) body.response_format = { type: 'json_object' };

    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(runId ? { 'x-office-run': runId } : {}),
          authorization: `Bearer ${env.OFFICE_AGENT_TOKEN ?? ''}`,
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      throw new LlmUnavailableError(`LLM-шлюз недоступен: ${(err as Error).message}`);
    }
    if (!res.ok) throw new Error(`LLM-шлюз вернул ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res.json();
  };

  return {
    get available() {
      return Boolean(env.OFFICE_LLM_URL);
    },
    chatRaw,
    async chat(messages, opts) {
      const data = (await chatRaw(messages, opts)) as {
        choices?: Array<{ finish_reason?: string; message?: { content?: unknown } }>;
      };
      const choice = data.choices?.[0];
      if (opts?.requireComplete && ['length', 'max_tokens'].includes(choice?.finish_reason ?? '')) {
        throw new Error('Модель прервала ответ по лимиту токенов');
      }
      const content = choice?.message?.content;
      if (typeof content !== 'string') throw new Error('LLM-шлюз вернул ответ без текста');
      return content;
    },
  };
}
