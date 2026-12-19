import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { RunUser } from '../types.js';

export interface DraftFile {
  name: string;
  /** Путь в `<dataDir>/telegram/files/`; удаляется после запуска прогона. */
  path: string;
}

export interface Draft {
  values: Record<string, string>;
  files: DraftFile[];
  /** Сообщение-карточка черновика, которое перерисовывается при изменениях. */
  cardId?: number;
}

export interface QuestionSession {
  runId: string;
  index: number;
  answers: Record<string, string>;
  files: DraftFile[];
  messageId?: number;
}

export interface ChatState {
  chatId: number;
  user: RunUser;
  draft?: Draft;
  /** Поле черновика, значение которого ждём следующим сообщением. */
  awaitingField?: string;
  questions?: QuestionSession;
}

export interface RunWatch {
  runId: string;
  chatId: number;
  progressId?: number;
  lastShown?: string;
  lastEditAt?: number;
  lastTypingAt?: number;
  /** PDF, уже присланные в чат на паузах (черновики): повторно не шлём. */
  sentFiles?: string[];
}

interface Snapshot {
  offset: number;
  chats: Record<string, ChatState>;
  watches: Record<string, RunWatch>;
}

const SAVE_DELAY_MS = 300;

/** Состояние канала в `<dataDir>/telegram/state.json`: переживает перезапуск контейнера и смену версии. */
export class BotState {
  readonly dir: string;
  readonly filesDir: string;
  private readonly file: string;
  private data: Snapshot = { offset: 0, chats: {}, watches: {} };
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly locks = new Map<number, Promise<unknown>>();

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'telegram');
    this.filesDir = path.join(this.dir, 'files');
    this.file = path.join(this.dir, 'state.json');
    mkdirSync(this.filesDir, { recursive: true });
    if (existsSync(this.file)) {
      try {
        this.data = { ...this.data, ...(JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Snapshot>) };
      } catch {
        /* битый файл — начинаем с чистого состояния */
      }
    }
  }

  get offset(): number {
    return this.data.offset;
  }

  set offset(value: number) {
    this.data.offset = value;
    this.save();
  }

  chat(chatId: number, user: RunUser): ChatState {
    const key = String(chatId);
    const existing = this.data.chats[key];
    if (existing) {
      existing.user = user;
      return existing;
    }
    const created: ChatState = { chatId, user };
    this.data.chats[key] = created;
    return created;
  }

  findChat(chatId: number): ChatState | undefined {
    return this.data.chats[String(chatId)];
  }

  watches(): RunWatch[] {
    return Object.values(this.data.watches);
  }

  watch(runId: string, chatId: number): RunWatch {
    const existing = this.data.watches[runId];
    if (existing) return existing;
    const created: RunWatch = { runId, chatId };
    this.data.watches[runId] = created;
    this.save();
    return created;
  }

  unwatch(runId: string): void {
    delete this.data.watches[runId];
    this.save();
  }

  /** Отложенная запись: серия изменений за одно событие даёт одну запись на диск. */
  save(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, SAVE_DELAY_MS);
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.file);
  }

  /** События одного чата (сообщения, нажатия, опрос прогона) обрабатываются строго по очереди. */
  withChat<T>(chatId: number, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(chatId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    this.locks.set(chatId, tail);
    void tail.then(() => {
      if (this.locks.get(chatId) === tail) this.locks.delete(chatId);
    });
    return next;
  }
}
