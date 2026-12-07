import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { isUrlHostAllowed } from '../src/tools.js';
import { createTestContext } from '../src/testing.js';

const servers: http.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function startMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ port: number; host: string; url: string }> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;
  return { port, host: `127.0.0.1:${port}`, url: `http://127.0.0.1:${port}` };
}

describe('ctx.tools.fetch и защита секретов', () => {
  it('проверяет точные хосты, поддомены *.domain и порты', () => {
    const rules = ['api.open-meteo.com', '*.meteo.example.org', 'dem-store:8080'];
    expect(isUrlHostAllowed(new URL('https://api.open-meteo.com/v1/forecast'), rules)).toBe(true);
    expect(isUrlHostAllowed(new URL('https://archive.meteo.example.org/data'), rules)).toBe(true);
    expect(isUrlHostAllowed(new URL('https://meteo.example.org/data'), rules)).toBe(false);
    expect(isUrlHostAllowed(new URL('https://evilmeteo.example.org/data'), rules)).toBe(false);
    expect(isUrlHostAllowed(new URL('http://dem-store:8080/profile'), rules)).toBe(true);
    expect(isUrlHostAllowed(new URL('http://dem-store:9090/profile'), rules)).toBe(false);
  });

  it('выполняет запрос к разрешённому хосту и отклоняет неразрешённые', async () => {
    const srv = await startMockServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ path: req.url, auth: req.headers['x-token'] ?? null }));
    });

    const ctx = createTestContext({
      manifest: { allowedHosts: [srv.host] },
    });

    const okRes = await ctx.tools.fetch(`${srv.url}/weather?lat=55.75`, {
      headers: { 'x-token': 'abc' },
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ path: '/weather?lat=55.75', auth: 'abc' });

    await expect(ctx.tools.fetch('https://evil.example.com/steal')).rejects.toThrow(/allowedHosts/);
    await expect(ctx.tools.fetch('file:///etc/passwd')).rejects.toThrow(/Протокол/);
  });

  it('блокирует редирект на хост вне белого списка и очищает Authorization при смене origin', async () => {
    const target = await startMockServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ auth: req.headers.authorization ?? null }));
    });
    const redirector = await startMockServer((req, res) => {
      if (req.url === '/to-allowed') {
        res.writeHead(302, { location: `${target.url}/dest` });
        res.end();
        return;
      }
      res.writeHead(302, { location: 'https://unallowed.example.com/leak' });
      res.end();
    });

    const ctx = createTestContext({
      manifest: { tools: { allowedHosts: [redirector.host, target.host] } },
    });

    const safeRedirect = await ctx.tools.fetch(`${redirector.url}/to-allowed`, {
      headers: { authorization: 'Bearer top-secret-token' },
    });
    expect(await safeRedirect.json()).toEqual({ auth: null });

    await expect(ctx.tools.fetch(`${redirector.url}/to-blocked`)).rejects.toThrow(/unallowed\.example\.com/);
  });

  it('соблюдает timeoutMs и отмену через ctx.signal', async () => {
    const slow = await startMockServer((_req, res) => {
      setTimeout(() => res.end('late'), 500);
    });

    const ctx = createTestContext({
      manifest: { allowedHosts: [slow.host] },
    });
    await expect(ctx.tools.fetch(`${slow.url}/slow`, { timeoutMs: 80 })).rejects.toThrow(/таймаут/);

    const abortController = new AbortController();
    const abortCtx = createTestContext({
      manifest: { allowedHosts: [slow.host] },
      signal: abortController.signal,
    });
    setTimeout(() => abortController.abort(), 50);
    await expect(abortCtx.tools.fetch(`${slow.url}/slow`, { timeoutMs: 5_000 })).rejects.toThrow(/превышено время прогона/);
  });

  it('скрывает значения секретов из ошибок fetch, логов и прогресса', async () => {
    const secret = 'tvly-super-secret-987654';
    const brokenJsonSrv = await startMockServer((_req, res) => {
      res.end(`not-json-echo:${secret}`);
    });

    const ctx = createTestContext({
      manifest: {
        secrets: [{ key: 'API_SECRET', description: 'ключ' }],
        allowedHosts: [brokenJsonSrv.host, '127.0.0.1:1'],
      },
      env: { API_SECRET: secret },
    });

    expect(ctx.secrets.get('API_SECRET')).toBe(secret);
    ctx.log(`Отправляю ключ ${secret} и url ?api_key=${encodeURIComponent(secret)}`);
    ctx.progress(40, `Токен ${secret}`);

    expect(ctx.logs[0]).not.toContain(secret);
    expect(ctx.logs[0]).toContain('[скрыто]');
    expect(ctx.progressLog[0]!.text).not.toContain(secret);

    let parseErr = '';
    try {
      const res = await ctx.tools.fetch(`${brokenJsonSrv.url}/bad`);
      await res.json();
    } catch (e) {
      parseErr = (e as Error).message;
    }
    expect(parseErr).not.toContain(secret);

    let netErr = '';
    try {
      await ctx.tools.fetch(`http://127.0.0.1:1/test?token=${secret}`);
    } catch (e) {
      netErr = (e as Error).message;
    }
    expect(netErr).not.toContain(secret);
  });

  it('поддерживает мок-ответы ctx.askQuestions в createTestContext', async () => {
    const ctx = createTestContext({
      replies: [{ window: '10–12 октября' }],
    });
    const first = await ctx.askQuestions(
      [{ id: 'window', question: 'Укажите интервал дат', hint: 'Для архива погоды' }],
      { prompt: 'Нужны детали' },
    );
    expect(first).toEqual({ answers: { window: '10–12 октября' }, skipped: false });
    expect(ctx.askedQuestions).toHaveLength(1);
    expect(ctx.askedQuestions[0]!.prompt).toBe('Нужны детали');

    const second = await ctx.askQuestions(['Есть ли фото?']);
    expect(second).toEqual({ answers: {}, skipped: true });
  });
});
