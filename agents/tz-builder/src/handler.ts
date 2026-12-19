import { defineAgent, type AgentContext } from '@office/agent-sdk';
import { runInterview, type TzInput, type TzOutput } from './interview.js';

export async function handler(input: TzInput, ctx: AgentContext): Promise<TzOutput> {
  if (!input.task?.trim()) throw new Error('Опишите задачу своими словами: что хотите автоматизировать и зачем');
  return runInterview(input, ctx);
}

export default defineAgent(handler);
