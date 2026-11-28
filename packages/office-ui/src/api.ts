import type { AgentManifest, FormValues, RunView } from './types.js';

/**
 * UI открывается через прокси как `/office/a/<slug>/proxy/ui/`, поэтому API — относительный:
 * `../` от страницы `/ui/` даёт корень агента. В dev (vite на `/`) тоже работает.
 */
export function defaultApiBase(): string {
  return new URL('../', window.location.href).toString();
}

export class AgentApi {
  constructor(private readonly base: string = defaultApiBase()) {}

  private url(path: string): string {
    return new URL(path, this.base).toString();
  }

  private async json<T>(res: Response): Promise<T> {
    if (!res.ok) {
      let message = `Ошибка ${res.status}`;
      try {
        message = ((await res.json()) as { error?: string }).error ?? message;
      } catch {
        /* тело не JSON */
      }
      throw new Error(message);
    }
    return (await res.json()) as T;
  }

  manifest(): Promise<AgentManifest> {
    return fetch(this.url('manifest')).then((r) => this.json<AgentManifest>(r));
  }

  async createRun(values: FormValues): Promise<string> {
    const form = new FormData();
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined || value === null || value === '') continue;
      form.append(key, value instanceof File ? value : String(value));
    }
    const res = await fetch(this.url('runs'), { method: 'POST', body: form });
    return (await this.json<{ runId: string }>(res)).runId;
  }

  run(id: string): Promise<RunView> {
    return fetch(this.url(`runs/${id}`)).then((r) => this.json<RunView>(r));
  }

  runs(): Promise<RunView[]> {
    return fetch(this.url('runs')).then((r) => this.json<RunView[]>(r));
  }

  fileUrl(runId: string, name: string): string {
    return this.url(`runs/${runId}/files/${encodeURIComponent(name)}`);
  }
}
