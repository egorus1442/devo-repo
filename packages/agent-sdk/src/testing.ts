import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createContext } from './context.js';
import type { AgentContext, AgentManifest } from './types.js';

/** Контекст для юнит-тестов handler: рабочая папка во временном каталоге, файлы кладутся в input/. */
export function createTestContext(opts: {
  manifest?: Partial<AgentManifest>;
  inputFiles?: Record<string, Buffer | string>;
  env?: NodeJS.ProcessEnv;
} = {}): AgentContext & { runDir: string; logs: string[]; progressLog: Array<{ percent: number; text: string }> } {
  const runDir = mkdtempSync(path.join(os.tmpdir(), 'office-test-'));
  mkdirSync(path.join(runDir, 'input'), { recursive: true });
  mkdirSync(path.join(runDir, 'output'), { recursive: true });
  for (const [name, data] of Object.entries(opts.inputFiles ?? {})) writeFileSync(path.join(runDir, 'input', name), data);
  const logs: string[] = [];
  const progressLog: Array<{ percent: number; text: string }> = [];
  const manifest: AgentManifest = {
    schemaVersion: 1,
    slug: 'test-agent',
    name: 'Тест',
    description: '',
    input: { type: 'object', properties: {} },
    output: { type: 'object', properties: {} },
    ...opts.manifest,
  };
  const ctx = createContext({
    manifest,
    runId: 'test-run',
    runDir,
    user: { id: 'test', name: 'Тест' },
    signal: new AbortController().signal,
    env: opts.env ?? {},
    hooks: {
      log: (t) => logs.push(t),
      progress: (percent, text) => progressLog.push({ percent, text }),
    },
  });
  return Object.assign(ctx, { runDir, logs, progressLog });
}
