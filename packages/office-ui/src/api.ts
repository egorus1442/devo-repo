import { telegramInitData } from './lib/telegram.js';
import type { AgentManifest, FormValues, RunReplyPayload, RunView } from './types.js';

/**
 * UI открывается через прокси как `/office/a/<slug>/proxy/ui/`, поэтому API — относительный:
 * `../` от страницы `/ui/` даёт корень агента. В dev (vite на `/`) тоже работает.
 */
export function defaultApiBase(): string {
  return new URL('../', window.location.href).toString();
}

export class AgentApi {
  /** В Telegram Mini App каждый запрос несёт подпись Telegram: по ней агент узнаёт пользователя. */
  private readonly initData = telegramInitData();

  constructor(private readonly base: string = defaultApiBase()) {}

  private url(path: string): string {
    return new URL(path, this.base).toString();
  }

  private fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.initData) headers.set('x-telegram-init-data', this.initData);
    return fetch(this.url(path), { ...init, headers });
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
    return this.fetch('manifest').then((r) => this.json<AgentManifest>(r));
  }

  async createRun(values: FormValues): Promise<string> {
    const form = new FormData();
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined || value === null || value === '') continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item !== undefined && item !== null) {
            form.append(key, item instanceof File ? item : String(item));
          }
        }
        continue;
      }
      form.append(key, value instanceof File ? value : String(value));
    }
    const res = await this.fetch('runs', { method: 'POST', body: form });
    return (await this.json<{ runId: string }>(res)).runId;
  }

  async replyRun(id: string, reply: RunReplyPayload | Record<string, string>): Promise<void> {
    const isStructured =
      reply !== null &&
      typeof reply === 'object' &&
      ('answers' in reply || 'skipped' in reply || 'comment' in reply || 'files' in reply);

    const payload: RunReplyPayload = isStructured
      ? (reply as RunReplyPayload)
      : { answers: reply as Record<string, string> };

    if (payload.files && payload.files.length > 0) {
      const form = new FormData();
      form.append('answers', JSON.stringify(payload.answers ?? {}));
      if (payload.skipped !== undefined) form.append('skipped', String(payload.skipped));
      if (payload.comment) form.append('comment', payload.comment);
      payload.files.forEach((file, index) => form.append(`file_${index + 1}`, file));
      const res = await this.fetch(`runs/${encodeURIComponent(id)}/reply`, {
        method: 'POST',
        body: form,
      });
      await this.json<{ runId: string }>(res);
      return;
    }

    const res = await this.fetch(`runs/${encodeURIComponent(id)}/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        answers: payload.answers ?? {},
        skipped: payload.skipped ?? false,
        ...(payload.comment ? { comment: payload.comment } : {}),
      }),
    });
    await this.json<{ runId: string }>(res);
  }

  run(id: string): Promise<RunView> {
    return this.fetch(`runs/${id}`).then((r) => this.json<RunView>(r));
  }

  runs(): Promise<RunView[]> {
    return this.fetch('runs').then((r) => this.json<RunView[]>(r));
  }

  /** Ссылку открывает браузер без наших заголовков, поэтому подпись Telegram идёт в query. */
  fileUrl(runId: string, name: string, opts?: { inline?: boolean }): string {
    const url = new URL(this.url(`runs/${runId}/files/${encodeURIComponent(name)}`));
    if (opts?.inline) url.searchParams.set('inline', '1');
    if (this.initData) url.searchParams.set('tgInitData', this.initData);
    return url.toString();
  }
}
