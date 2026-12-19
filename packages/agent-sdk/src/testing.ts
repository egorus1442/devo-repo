import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createContext } from './context.js';
import { createMemoryRag } from './rag.js';
import type {
  AgentContext,
  AgentManifest,
  AgentQuestion,
  AskQuestionsOptions,
  QuestionReply,
} from './types.js';

export type MockReplyInput = Partial<QuestionReply> | Record<string, string>;

function toQuestionReply(input: MockReplyInput | undefined): QuestionReply {
  if (!input) return { answers: {}, skipped: true };
  if ('answers' in input || 'skipped' in input || 'comment' in input || 'files' in input) {
    const r = input as Partial<QuestionReply>;
    return {
      answers: (r.answers as Record<string, string> | undefined) ?? {},
      skipped: r.skipped ?? false,
      ...(r.comment ? { comment: r.comment } : {}),
      ...(r.files ? { files: r.files } : {}),
    };
  }
  return { answers: input as Record<string, string>, skipped: false };
}

/** Контекст для юнит-тестов handler: рабочая папка во временном каталоге, файлы кладутся в input/. */
export function createTestContext(opts: {
  manifest?: Partial<AgentManifest>;
  inputFiles?: Record<string, Buffer | string>;
  /** Папка прогона: передайте ту же, чтобы сымитировать перезапуск агента посреди прогона. */
  runDir?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  /** Заготовленные ответы для последовательных вызовов `ctx.askQuestions(...)`. */
  replies?: MockReplyInput[];
  /** Обработчик уточняющих вопросов в тестах. */
  onAskQuestions?: (
    questions: AgentQuestion[],
    opts?: AskQuestionsOptions,
  ) => MockReplyInput | Promise<MockReplyInput>;
} = {}): AgentContext & {
  runDir: string;
  logs: string[];
  progressLog: Array<{ percent: number; text: string }>;
  askedQuestions: Array<{ questions: AgentQuestion[]; prompt?: string }>;
} {
  const runDir = opts.runDir ?? mkdtempSync(path.join(os.tmpdir(), 'office-test-'));
  mkdirSync(path.join(runDir, 'input'), { recursive: true });
  mkdirSync(path.join(runDir, 'output'), { recursive: true });
  for (const [name, data] of Object.entries(opts.inputFiles ?? {})) writeFileSync(path.join(runDir, 'input', name), data);
  const logs: string[] = [];
  const progressLog: Array<{ percent: number; text: string }> = [];
  const askedQuestions: Array<{ questions: AgentQuestion[]; prompt?: string }> = [];
  let replyCursor = 0;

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
    signal: opts.signal ?? new AbortController().signal,
    env: opts.env ?? {},
    hooks: {
      log: (t) => logs.push(t),
      progress: (percent, text) => progressLog.push({ percent, text }),
      askQuestions: async (questions, askOpts) => {
        askedQuestions.push({ questions, prompt: askOpts?.prompt });
        if (opts.onAskQuestions) {
          return toQuestionReply(await opts.onAskQuestions(questions, askOpts));
        }
        const preset = opts.replies?.[replyCursor++];
        return toQuestionReply(preset);
      },
    },
  });
  // Мок RAG: хранилище в памяти, без файлов и сети (детерминированный BM25).
  ctx.rag = createMemoryRag(ctx.files);
  return Object.assign(ctx, { runDir, logs, progressLog, askedQuestions });
}
