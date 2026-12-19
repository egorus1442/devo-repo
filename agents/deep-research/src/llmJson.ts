import { chatJson as requestJson, type JsonCallOptions } from '@office/agent-sdk/calcJson';
import type { AgentLlm, ChatMessage } from '@office/agent-sdk';
export { asIntArray, asString, asStringArray, extractJson } from '@office/agent-sdk/calcJson';

// Не исполняем частично восстановленные команды. Для сбоя или неполного JSON есть один повтор.
export function chatJson(llm: AgentLlm, messages: ChatMessage[], opts: JsonCallOptions) {
  return requestJson(llm, messages, { retries: 1, ...opts, requireComplete: true });
}
