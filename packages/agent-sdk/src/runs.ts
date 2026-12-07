import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { RunRecord, RunUser } from './types.js';

export const RUN_ID_PATTERN = /^[0-9a-f-]{36}$/;
const MAX_LOG_LINES = 500;

/** Хранилище прогонов: `<dataDir>/runs/<runId>/{run.json,input/,output/}`; БД у агента нет. */
export class RunStore {
  private readonly runs = new Map<string, RunRecord>();
  readonly root: string;

  constructor(dataDir: string) {
    this.root = path.join(dataDir, 'runs');
    mkdirSync(this.root, { recursive: true });
    this.restore();
  }

  /**
   * Прогоны в состояниях `queued` / `running`, прерванные перезапуском агента, помечаются как `failed`.
   * Прогоны в состоянии `needs_input` сохраняют вопросы и могут быть продолжены через `POST /runs/:id/reply`.
   */
  private restore(): void {
    for (const entry of readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !RUN_ID_PATTERN.test(entry.name)) continue;
      try {
        const run = JSON.parse(readFileSync(path.join(this.root, entry.name, 'run.json'), 'utf8')) as RunRecord;
        if (run.status === 'queued' || run.status === 'running') {
          run.status = 'failed';
          run.error = 'Агент был перезапущен во время прогона';
          this.runs.set(run.id, run);
          this.persist(run);
        } else this.runs.set(run.id, run);
      } catch {
        /* битый run.json пропускаем */
      }
    }
  }

  runDir(id: string): string {
    return path.join(this.root, id);
  }

  create(user: RunUser | null): RunRecord {
    const id = randomUUID();
    const now = new Date().toISOString();
    const run: RunRecord = {
      id,
      status: 'queued',
      progress: { percent: 0, text: '' },
      logs: [],
      output: null,
      error: null,
      user,
      input: {},
      createdAt: now,
      updatedAt: now,
    };
    mkdirSync(path.join(this.runDir(id), 'input'), { recursive: true });
    mkdirSync(path.join(this.runDir(id), 'output'), { recursive: true });
    this.runs.set(id, run);
    this.persist(run);
    return run;
  }

  get(id: string): RunRecord | undefined {
    return this.runs.get(id);
  }

  update(id: string, patch: Partial<RunRecord>): RunRecord {
    const run = this.runs.get(id);
    if (!run) throw new Error(`Прогон не найден: ${id}`);
    Object.assign(run, patch, { updatedAt: new Date().toISOString() });
    this.persist(run);
    return run;
  }

  appendLog(id: string, text: string): void {
    const run = this.runs.get(id);
    if (!run) return;
    run.logs.push(text);
    if (run.logs.length > MAX_LOG_LINES) run.logs.splice(0, run.logs.length - MAX_LOG_LINES);
    this.update(id, {});
  }

  remove(id: string): void {
    this.runs.delete(id);
  }

  list(limit = 50): RunRecord[] {
    // reverse + стабильная сортировка: при равных createdAt новее тот, что добавлен позже.
    return [...this.runs.values()]
      .reverse()
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
      .slice(0, limit);
  }

  private persist(run: RunRecord): void {
    const dir = this.runDir(run.id);
    if (!existsSync(dir)) return;
    const tmp = path.join(dir, 'run.json.tmp');
    writeFileSync(tmp, JSON.stringify(run, null, 2));
    renameSync(tmp, path.join(dir, 'run.json'));
  }
}
