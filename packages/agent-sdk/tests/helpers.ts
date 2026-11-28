import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startAgent } from '../src/server.js';
import type { AgentHandler, AgentManifest, RunningAgent } from '../src/types.js';

export const baseManifest: AgentManifest = {
  schemaVersion: 1,
  slug: 'test-agent',
  name: 'Тест',
  description: 'тестовый агент',
  input: {
    type: 'object',
    properties: {
      text: { type: 'string' },
      count: { type: 'integer' },
      file: { type: 'string', format: 'file' },
    },
    required: ['text'],
  },
  output: { type: 'object', properties: { result: { type: 'string' }, out: { type: 'string', format: 'file' } } },
  secrets: [{ key: 'MY_KEY', description: 'ключ' }],
  limits: { runTimeoutSec: 5 },
};

export async function startTestAgent(
  handler: AgentHandler,
  manifest: Partial<AgentManifest> = {},
): Promise<RunningAgent & { dataDir: string }> {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'office-sdk-test-'));
  const agent = await startAgent(handler, {
    port: 0,
    host: '127.0.0.1',
    dataDir,
    manifest: { ...baseManifest, ...manifest },
    uiDir: path.join(dataDir, 'ui'),
  });
  return Object.assign(agent, { dataDir });
}

export async function waitRun(url: string, id: string): Promise<any> {
  for (let i = 0; i < 100; i++) {
    const run = (await (await fetch(`${url}/runs/${id}`)).json()) as { status: string };
    if (run.status === 'done' || run.status === 'failed') return run;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error('прогон не завершился');
}
