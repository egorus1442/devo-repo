import path from 'node:path';
import { createFiles } from './files.js';
import { createLlm } from './llm.js';
import type { AgentContext, AgentManifest, RunUser } from './types.js';

export interface ContextHooks {
  progress(percent: number, text: string): void;
  log(text: string): void;
}

export function createContext(params: {
  manifest: AgentManifest;
  runId: string;
  runDir: string;
  user: RunUser;
  signal: AbortSignal;
  hooks: ContextHooks;
  env?: NodeJS.ProcessEnv;
}): AgentContext {
  const { manifest, runDir, hooks } = params;
  const env = params.env ?? process.env;
  const allowed = new Set((manifest.secrets ?? []).map((s) => s.key));
  return {
    runId: params.runId,
    llm: createLlm(env),
    secrets: {
      get(key) {
        if (!allowed.has(key)) throw new Error(`Секрет «${key}» не объявлен в agent.json (secrets)`);
        const value = env[key];
        if (value === undefined || value === '') throw new Error(`Секрет «${key}» не задан`);
        return value;
      },
    },
    files: createFiles(path.join(runDir, 'input'), path.join(runDir, 'output')),
    progress: (percent, text = '') => hooks.progress(Math.max(0, Math.min(100, Math.round(percent))), text),
    log: (text) => hooks.log(String(text)),
    user: params.user,
    signal: params.signal,
  };
}
