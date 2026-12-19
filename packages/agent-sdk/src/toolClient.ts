export function toolClient(env: NodeJS.ProcessEnv, runId: string, signal: AbortSignal, heartbeat?: () => void) {
  const base = env.OFFICE_LLM_URL?.replace(/\/+$/, '');
  const enabled = Boolean(base && env.OFFICE_AGENT_TOKEN);
  const headers = { authorization: 'Bearer ' + (env.OFFICE_AGENT_TOKEN ?? ''), 'x-office-run': runId };
  async function call<T>(
    id: string,
    body: unknown,
    abort: AbortSignal = signal,
    progress?: (fraction: number) => void,
  ): Promise<T> {
    if (!enabled) throw new Error('Платформа инструментов не подключена');
    const binary = Buffer.isBuffer(body);
    const response = await fetch(base + '/tools/' + id, {
      method: 'POST',
      headers: { ...headers, 'content-type': binary ? 'application/octet-stream' : 'application/json' },
      body: binary ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength) : JSON.stringify(body),
      signal: abort,
    });
    if (!response.ok) {
      const error = new Error(
        ((await response.json().catch(() => ({}))) as { error?: { message?: string } })?.error?.message ??
          'Ошибка сервиса ' + response.status,
      );
      throw Object.assign(error, { status: response.status });
    }
    if (!response.headers.get('content-type')?.includes('ndjson')) return response.json() as Promise<T>;
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const lines = (pending + decoder.decode(chunk.value, { stream: true })).split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        if (!line) continue;
        heartbeat?.();
        const event = JSON.parse(line);
        if (event.error) throw new Error(event.error);
        if (event.result !== undefined) return event.result;
        if (typeof event.progress === 'number') progress?.(event.progress);
      }
    }
    throw new Error('Соединение прервано до получения результата');
  }
  return { call, enabled };
}
