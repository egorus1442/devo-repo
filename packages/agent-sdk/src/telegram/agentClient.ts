import { readFileSync } from 'node:fs';
import type { AgentQuestion, RunProgress, RunStatus, RunUser } from '../types.js';
import type { DraftFile } from './state.js';

export interface RunView {
  id: string;
  status: RunStatus;
  progress: RunProgress;
  output: Record<string, unknown> | null;
  error: string | null;
  input: Record<string, unknown>;
  questions?: AgentQuestion[];
  questionPrompt?: string | null;
  files: string[];
  createdAt: string;
  updatedAt: string;
}

/** Клиент HTTP API своего же агента: бот пользуется тем же контрактом, что и UI Devo. */
export class AgentClient {
  constructor(private readonly baseUrl: string) {}

  private async json<T>(res: Response): Promise<T> {
    if (!res.ok) {
      let message = `Ошибка агента ${res.status}`;
      try {
        message = ((await res.json()) as { error?: string }).error ?? message;
      } catch {
        /* тело не JSON */
      }
      throw new Error(message);
    }
    return (await res.json()) as T;
  }

  private form(fields: Record<string, string>, files: Array<DraftFile & { field: string }>): FormData {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) if (value !== '') form.append(key, value);
    for (const file of files) form.append(file.field, new Blob([readFileSync(file.path)]), file.name);
    return form;
  }

  async createRun(user: RunUser, fields: Record<string, string>, files: Array<DraftFile & { field: string }>): Promise<string> {
    const res = await fetch(`${this.baseUrl}/runs`, {
      method: 'POST',
      headers: { 'x-office-user': encodeURIComponent(JSON.stringify(user)) },
      body: this.form(fields, files),
    });
    return (await this.json<{ runId: string }>(res)).runId;
  }

  async reply(runId: string, reply: { answers: Record<string, string>; skipped: boolean; files: DraftFile[] }): Promise<void> {
    const form = this.form({ answers: JSON.stringify(reply.answers), skipped: String(reply.skipped) }, []);
    reply.files.forEach((file, i) => form.append(`file_${i + 1}`, new Blob([readFileSync(file.path)]), file.name));
    const res = await fetch(`${this.baseUrl}/runs/${runId}/reply`, { method: 'POST', body: form });
    await this.json(res);
  }

  run(id: string): Promise<RunView> {
    return fetch(`${this.baseUrl}/runs/${id}`).then((r) => this.json<RunView>(r));
  }

  runs(): Promise<RunView[]> {
    return fetch(`${this.baseUrl}/runs`).then((r) => this.json<RunView[]>(r));
  }

  async file(runId: string, name: string): Promise<Buffer> {
    const res = await fetch(`${this.baseUrl}/runs/${runId}/files/${encodeURIComponent(name)}`);
    if (!res.ok) throw new Error(`Файл ${name} недоступен: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
}
