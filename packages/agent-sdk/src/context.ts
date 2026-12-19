import { createCapabilities } from './capabilities.js';
import path from 'node:path';
import { createFiles } from './files.js';
import { createLlm } from './llm.js';
import { createRag } from './rag.js';
import { createRunState } from './runState.js';
import { createSecretRedactor } from './redact.js';
import { createTools, normalizeQuestions } from './tools.js';
import type {
  AgentContext,
  AgentManifest,
  AgentQuestion,
  AskQuestionsOptions,
  QuestionReply,
  RunUser,
} from './types.js';

export interface ContextHooks {
  progress(percent: number, text: string): void;
  log(text: string): void;
  askQuestions?(questions: AgentQuestion[], opts?: AskQuestionsOptions): Promise<QuestionReply>;
  heartbeat?(): void;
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
  const redact = createSecretRedactor(allowed, env);

  const files = createFiles(path.join(runDir, 'input'), path.join(runDir, 'output'));

  const llm = createLlm(env, params.runId);
  const tools = createTools({ manifest, signal: params.signal, redact, onHeartbeat: () => hooks.heartbeat?.() });
  return {
    ...createCapabilities(env, params.runId, params.signal, files, llm, tools, hooks.heartbeat,
      createSecretRedactor([...allowed, 'OFFICE_AGENT_TOKEN'], env)),
    runId: params.runId,
    llm,
    rag: createRag({
      env,
      runId: params.runId,
      runDir,
      files,
      signal: params.signal,
      redact,
      warn: (text) => {
        hooks.heartbeat?.();
        hooks.log(redact(text));
      },
    }),
    secrets: {
      get(key) {
        if (!allowed.has(key)) throw new Error(`Секрет «${key}» не объявлен в agent.json (secrets)`);
        const value = env[key];
        if (value === undefined || value === '') throw new Error(`Секрет «${key}» не задан`);
        return value;
      },
    },
    files,
    state: createRunState(runDir),
    tools,
    async askQuestions(questions, opts) {
      const normalized = normalizeQuestions(questions);
      if (normalized.length === 0) {
        return { answers: {}, skipped: false };
      }
      if (!hooks.askQuestions) {
        return { answers: {}, skipped: true };
      }
      const sanitizedOpts = opts?.prompt ? { ...opts, prompt: redact(opts.prompt) } : opts;
      return hooks.askQuestions(normalized, sanitizedOpts);
    },
    progress: (percent, text = '') => {
      hooks.heartbeat?.();
      hooks.progress(Math.max(0, Math.min(100, Math.round(percent))), redact(text));
    },
    log: (text) => {
      hooks.heartbeat?.();
      hooks.log(redact(String(text)));
    },
    user: params.user,
    signal: params.signal,
  };
}
