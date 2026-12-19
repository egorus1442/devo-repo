import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createContext } from '../src/context.js';
import { createRag, RagError } from '../src/rag.js';
import { RAG_MAX_DOC_BYTES } from '../src/ragChunker.js';
import { createFiles } from '../src/files.js';
import { createTestContext } from '../src/testing.js';
import type { AgentManifest } from '../src/types.js';

interface Seen {
  method?: string;
  url?: string;
  auth?: string;
  contentType?: string;
  body?: any;
}

const servers: http.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function startServer(
  respond: (seen: Seen) => { status: number; body?: unknown },
): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      const entry: Seen = {
        method: req.method,
        url: req.url,
        auth: req.headers.authorization,
        contentType: req.headers['content-type'],
        body: data ? JSON.parse(data) : undefined,
      };
      seen.push(entry);
      const r = respond(entry);
      res.statusCode = r.status;
      res.setHeader('content-type', 'application/json');
      res.end(r.body === undefined ? '' : JSON.stringify(r.body));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/internal/rag`, seen };
}

function makeRag() {
  const runDir = mkdtempSync(path.join(os.tmpdir(), 'rag-test-'));
  mkdirSync(path.join(runDir, 'input'), { recursive: true });
  const files = createFiles(path.join(runDir, 'input'), path.join(runDir, 'output'));
  return { runDir, files };
}

function setup(env: NodeJS.ProcessEnv) {
  const { runDir, files } = makeRag();
  const warnings: string[] = [];
  const rag = createRag({
    env,
    runId: 'run/1',
    runDir,
    files,
    signal: new AbortController().signal,
    warn: (t) => warnings.push(t),
  });
  return { rag, runDir, files, warnings };
}

/** Минимальный PDF с одной строкой латиницы (Helvetica). */
function tinyPdf(text: string): Buffer {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = `BT /F1 14 Tf 20 100 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe('ctx.rag: клиент платформы', () => {
  it('PUT/POST/GET/DELETE: URL, метод, авторизация, тело', async () => {
    const srv = await startServer((s) => {
      if (s.method === 'PUT') return { status: 200, body: { docId: 'a/б', chunks: 2 } };
      if (s.method === 'POST') return { status: 200, body: [{ docId: 'a/б', title: 'T', chunkIndex: 0, text: 'x', meta: {}, score: 0.9 }] };
      if (s.method === 'GET') return { status: 200, body: [{ docId: 'a/б', title: 'T', chunks: 2, createdAt: '2026-01-01' }] };
      return { status: 204 };
    });
    const { rag, warnings, runDir } = setup({ OFFICE_RAG_URL: `${srv.url}/`, OFFICE_AGENT_TOKEN: 'tok-123456' });
    expect(rag.available).toBe(true);

    expect(await rag.addText('a/б', 'Текст', { title: 'T', meta: { k: 1 } })).toEqual({ docId: 'a/б', chunks: 2 });
    const hits = await rag.search('текст', { k: 3, docIds: ['a/б'] });
    expect(hits[0]!.score).toBe(0.9);
    expect(await rag.list()).toHaveLength(1);
    await rag.remove('a/б');
    await rag.clear();

    const enc = encodeURIComponent('a/б');
    expect(srv.seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      `PUT /internal/rag/runs/run%2F1/documents/${enc}`,
      'POST /internal/rag/runs/run%2F1/search',
      'GET /internal/rag/runs/run%2F1/documents',
      `DELETE /internal/rag/runs/run%2F1/documents/${enc}`,
      'DELETE /internal/rag/runs/run%2F1',
    ]);
    expect(srv.seen.every((s) => s.auth === 'Bearer tok-123456')).toBe(true);
    expect(srv.seen.map((s) => s.contentType)).toEqual(['application/json', 'application/json', undefined, undefined, undefined]);
    expect(srv.seen[0]!.body).toEqual({ title: 'T', text: 'Текст', meta: { k: 1 } });
    expect(srv.seen[1]!.body).toEqual({ query: 'текст', k: 3, docIds: ['a/б'] });
    expect(warnings).toEqual([]);
    expect(existsSync(path.join(runDir, '.rag'))).toBe(false);
  });

  it('503 → локальный режим, одно предупреждение, дальше платформа не вызывается', async () => {
    const srv = await startServer(() => ({ status: 503, body: { error: { code: 'infra_unavailable', message: 'нет' } } }));
    const { rag, warnings, runDir } = setup({ OFFICE_RAG_URL: srv.url, OFFICE_AGENT_TOKEN: 'tok-123456' });
    await rag.addText('d1', 'Литий добывают из рассолов и пород.');
    await rag.addText('d2', 'Никель нужен для сталей.');
    const hits = await rag.search('литий');
    expect(hits.map((h) => h.docId)).toEqual(['d1']);
    expect(warnings).toHaveLength(1);
    expect(srv.seen).toHaveLength(1);
    expect(existsSync(path.join(runDir, '.rag', 'store.json'))).toBe(true);
    expect(existsSync(path.join(runDir, 'output'))).toBe(false);
  });

  it('сеть недоступна при первом обращении → локальный режим', async () => {
    const srv = await startServer(() => ({ status: 200 }));
    const url = srv.url;
    servers.pop()!.close();
    const { rag, warnings } = setup({ OFFICE_RAG_URL: url });
    await rag.addText('d', 'привет мир');
    expect((await rag.search('мир'))[0]!.docId).toBe('d');
    expect(warnings).toHaveLength(1);
  });

  it('413 → понятная ошибка, без локального режима', async () => {
    const srv = await startServer(() => ({ status: 413, body: { error: { code: 'payload_too_large', message: 'документ больше 5 МБ' } } }));
    const { rag, warnings, runDir } = setup({ OFFICE_RAG_URL: srv.url, OFFICE_AGENT_TOKEN: 'tok-123456' });
    const err = await rag.addText('big', 'текст').catch((e) => e);
    expect(err).toBeInstanceOf(RagError);
    expect(err.status).toBe(413);
    expect(err.code).toBe('payload_too_large');
    expect(err.message).toContain('документ больше 5 МБ');
    expect(warnings).toEqual([]);
    expect(existsSync(path.join(runDir, '.rag'))).toBe(false);
    expect(await rag.addText('big', 'текст').catch((e) => e.status)).toBe(413);
    expect(srv.seen).toHaveLength(2);
  });

  it('401 → RagError без токена в сообщении', async () => {
    const token = 'super-secret-token-xyz';
    const srv = await startServer((s) => ({
      status: 401,
      body: { error: { code: 'unauthorized', message: `bad token ${s.auth} / ${token}` } },
    }));
    const { rag, warnings } = setup({ OFFICE_RAG_URL: srv.url, OFFICE_AGENT_TOKEN: token });
    const err = await rag.search('x').catch((e) => e);
    expect(err).toBeInstanceOf(RagError);
    expect(err.status).toBe(401);
    expect(err.message).toContain('401');
    expect(err.message).not.toContain(token);
    expect(warnings).toEqual([]);
  });

  it('502 с не-JSON телом: обрезанный текст и статус', async () => {
    const srv = await startServer(() => ({ status: 502, body: 'x' }));
    const { rag } = setup({ OFFICE_RAG_URL: srv.url });
    const err = await rag.list().catch((e) => e);
    expect(err).toBeInstanceOf(RagError);
    expect(err.status).toBe(502);
  });

  it('после успешного ответа платформы сетевой сбой — ошибка, а не fallback', async () => {
    const srv = await startServer(() => ({ status: 200, body: [] }));
    const { rag, warnings } = setup({ OFFICE_RAG_URL: srv.url });
    await rag.list();
    servers.pop()!.close();
    await expect(rag.list()).rejects.toBeInstanceOf(RagError);
    expect(warnings).toEqual([]);
  });

  it('прерванный ctx.signal → ошибка', async () => {
    const srv = await startServer(() => ({ status: 200, body: [] }));
    const { runDir, files } = makeRag();
    const ac = new AbortController();
    ac.abort();
    const rag = createRag({ env: { OFFICE_RAG_URL: srv.url }, runId: 'r', runDir, files, signal: ac.signal, warn: () => {} });
    await expect(rag.list()).rejects.toThrow(/отменён/);
  });
});

describe('ctx.rag: локальный режим', () => {
  const manifest: AgentManifest = {
    schemaVersion: 1,
    slug: 'a',
    name: 'a',
    description: '',
    input: { type: 'object', properties: {} },
    output: { type: 'object', properties: {} },
  };

  it('createContext: без OFFICE_RAG_URL available=false, одно предупреждение в лог, данные в .rag/', async () => {
    const runDir = mkdtempSync(path.join(os.tmpdir(), 'rag-ctx-'));
    mkdirSync(path.join(runDir, 'input'), { recursive: true });
    const logs: string[] = [];
    const ctx = createContext({
      manifest,
      runId: 'r1',
      runDir,
      user: { id: 'u', name: 'u' },
      signal: new AbortController().signal,
      env: {},
      hooks: { log: (t) => logs.push(t), progress: () => {} },
    });
    expect(ctx.rag.available).toBe(false);
    await ctx.rag.addText('d', 'Первый документ про литий');
    await ctx.rag.addText('d2', 'Второй документ про никель');
    expect(logs.filter((l) => l.includes('RAG'))).toHaveLength(1);
    const stored = JSON.parse(readFileSync(path.join(runDir, '.rag', 'store.json'), 'utf8'));
    expect(stored.docs).toHaveLength(2);

    // новый контекст того же прогона (перезапуск агента) видит данные
    const ctx2 = createContext({
      manifest,
      runId: 'r1',
      runDir,
      user: { id: 'u', name: 'u' },
      signal: new AbortController().signal,
      env: {},
      hooks: { log: () => {}, progress: () => {} },
    });
    expect((await ctx2.rag.search('никель'))[0]!.docId).toBe('d2');
  });

  it('идемпотентность по docId + sha256: тот же текст — без изменений, другой — замена', async () => {
    const { rag, runDir } = setup({});
    const text = 'Альфа бета гамма.';
    const first = await rag.addText('d', text);
    const stored1 = readFileSync(path.join(runDir, '.rag', 'store.json'), 'utf8');
    const createdAt = (await rag.list())[0]!.createdAt;
    expect(await rag.addText('d', text, { title: 'Другой заголовок' })).toEqual(first);
    expect(readFileSync(path.join(runDir, '.rag', 'store.json'), 'utf8')).toBe(stored1);

    await rag.addText('d', 'Совсем другой текст про дельту');
    expect(await rag.search('альфа')).toEqual([]);
    const hits = await rag.search('дельту');
    expect(hits).toHaveLength(1);
    const docs = await rag.list();
    expect(docs).toHaveLength(1);
    expect(docs[0]!.createdAt).toBe(createdAt);
  });

  it('BM25: кириллица, регистр, ранжирование, k, docIds', async () => {
    const { rag } = setup({});
    await rag.addText('a', 'Договор поставки. Срок поставки — 30 дней. Поставка оплачивается по факту.');
    await rag.addText('b', 'Устав общества. Участники общества принимают решения.');
    await rag.addText('c', 'ПОСТАВКА ПОСТАВКА поставка оборудования, поставка запчастей');
    const hits = await rag.search('Поставка оборудования');
    expect(hits[0]!.docId).toBe('c');
    expect(hits.map((h) => h.docId)).not.toContain('b');
    expect((await rag.search('поставка', { k: 1 }))).toHaveLength(1);
    expect((await rag.search('поставка', { docIds: ['a'] })).map((h) => h.docId)).toEqual(['a']);
    expect(await rag.search('!!!')).toEqual([]);
    expect(await rag.search('2024год')).toEqual([]);
  });

  it('k ограничен 20', async () => {
    const { rag } = setup({});
    const lines = Array.from({ length: 200 }, (_, i) => `# Раздел ${i}\n\n${'слово '.repeat(450)} уникум${i}`).join('\n\n');
    await rag.addText('big', lines);
    expect((await rag.search('слово', { k: 100 })).length).toBe(20);
  });

  it('remove / clear / list', async () => {
    const { rag } = setup({});
    await rag.addText('a', 'раз два', { title: 'Первый' });
    await rag.addText('b', 'три четыре');
    expect((await rag.list()).map((d) => [d.docId, d.title, d.chunks]).sort()).toEqual([
      ['a', 'Первый', 1],
      ['b', 'b', 1],
    ]);
    await rag.remove('a');
    await rag.remove('нет-такого');
    expect((await rag.list()).map((d) => d.docId)).toEqual(['b']);
    expect(await rag.search('раз')).toEqual([]);
    await rag.clear();
    expect(await rag.list()).toEqual([]);
  });

  it('лимит документа 5 МБ → 413, пустой текст и docId → ошибка', async () => {
    const { rag } = setup({});
    const err = await rag.addText('big', 'а'.repeat(RAG_MAX_DOC_BYTES / 2 + 1)).catch((e) => e);
    expect(err).toBeInstanceOf(RagError);
    expect(err.status).toBe(413);
    await expect(rag.addText('e', '   ')).rejects.toThrow(/пустой текст/);
    await expect(rag.addText('', 'x')).rejects.toThrow(/docId/);
  });

  it('лимит 20 МБ на прогон и 10 000 фрагментов', async () => {
    const { rag } = setup({});
    const chunk = 'б'.repeat(2_000_000); // 4 МБ в UTF-8, один абзац режется на несколько фрагментов
    for (let i = 0; i < 5; i++) await rag.addText(`d${i}`, chunk);
    const err = await rag.addText('d5', chunk).catch((e) => e);
    expect(err).toBeInstanceOf(RagError);
    expect(err.status).toBe(413);
    expect(err.message).toMatch(/20 МБ/);
    // замена существующего документа лимит не превышает
    await rag.addText('d0', `${chunk}ы`);
    await rag.clear();

    // фрагменты: строка таблицы в 1500 символов = один фрагмент; 3 документа по 3000 строк (≈4,5 МБ) → 9000 фрагментов
    const rows = Array.from({ length: 3000 }, (_, i) => `к: ${'z'.repeat(1490)}${i}`).join('\n');
    const meta = { format: 'table' };
    for (let i = 0; i < 3; i++) await rag.addText(`rows${i}`, rows, { meta });
    const err2 = await rag.addText('rows3', rows, { meta }).catch((e) => e);
    expect(err2.status).toBe(413);
    expect(err2.message).toMatch(/10000 фрагментов/);
  }, 60_000);
});

describe('ctx.rag.addFile', () => {
  const rows = [
    { Отдел: 'ИТ', Сумма: 10, Комментарий: null },
    { Отдел: 'HR', Сумма: 5.5, Комментарий: 'найм' },
  ];

  async function localCtxRag(inputFiles: Record<string, Buffer | string>) {
    const ctx = createTestContext({ inputFiles });
    const rag = createRag({ env: {}, runId: 'r', runDir: ctx.runDir, files: ctx.files, signal: ctx.signal, warn: () => {} });
    return { rag, ctx };
  }

  it('txt: docId и title — имя файла, meta.file', async () => {
    const { rag } = await localCtxRag({ 'заметка.txt': 'Первая строка про яблоки.' });
    expect(await rag.addFile('заметка.txt')).toEqual({ docId: 'заметка.txt', chunks: 1 });
    const [hit] = await rag.search('яблоки');
    expect(hit!.title).toBe('заметка.txt');
    expect(hit!.meta).toEqual({ file: 'заметка.txt' });
  });

  it('md: сохраняется раздел в meta.section; свои docId и title', async () => {
    const { rag } = await localCtxRag({ 'a.md': '# Цели\n\nПовысить выручку.\n\n# Риски\n\nСрыв сроков.' });
    expect(await rag.addFile('a.md', { docId: 'goals', title: 'Цели проекта' })).toMatchObject({ docId: 'goals' });
    const [hit] = await rag.search('сроков');
    expect(hit!.title).toBe('Цели проекта');
    expect(hit!.meta.section).toBeDefined();
    expect(hit!.meta.file).toBe('a.md');
  });

  it('docx', async () => {
    const { rag, ctx } = await localCtxRag({});
    await ctx.files.writeDocx('r.docx', '# Отчёт\nМарсианский грунт содержит железо');
    await rag.addFile('r.docx');
    const [hit] = await rag.search('марсианский');
    expect(hit!.docId).toBe('r.docx');
    expect(hit!.meta.file).toBe('r.docx');
  });

  it('pdf', async () => {
    const { rag } = await localCtxRag({ 'x.pdf': tinyPdf('Quantum turbine specification') });
    await rag.addFile('x.pdf');
    const [hit] = await rag.search('turbine');
    expect(hit!.docId).toBe('x.pdf');
    expect(hit!.text).toContain('Quantum');
  });

  it('xlsx: строка таблицы → «колонка: значение; …», meta.format=table', async () => {
    const { rag, ctx } = await localCtxRag({});
    await ctx.files.writeXlsx('t.xlsx', rows);
    await rag.addFile('t.xlsx');
    const [hit] = await rag.search('найм');
    expect(hit!.text).toBe('Отдел: ИТ; Сумма: 10\nОтдел: HR; Сумма: 5.5; Комментарий: найм');
    expect(hit!.meta).toMatchObject({ format: 'table', file: 't.xlsx', rowStart: 1, rowEnd: 2 });
  });

  it('csv', async () => {
    const { rag } = await localCtxRag({ 'd.csv': 'Отдел;Сумма\nИТ;10\nHR;"5,5"\n' });
    await rag.addFile('d.csv');
    const [hit] = await rag.search('hr');
    expect(hit!.text).toBe('Отдел: ИТ; Сумма: 10\nОтдел: HR; Сумма: 5,5');
    expect(hit!.meta).toMatchObject({ format: 'table', file: 'd.csv' });
  });

  it('пустой файл → понятная ошибка; нет файла → ошибка', async () => {
    const { rag } = await localCtxRag({ 'e.txt': '  \n ', 'e.csv': 'a;b\n' });
    await expect(rag.addFile('e.txt')).rejects.toThrow(/не извлёкся текст/);
    await expect(rag.addFile('e.csv')).rejects.toThrow(/не извлёкся текст/);
    await expect(rag.addFile('нет.txt')).rejects.toThrow(/не найден/);
  });

  it('на платформе отправляется text-таблица и meta', async () => {
    const srv = await startServer(() => ({ status: 200, body: { docId: 'd.csv', chunks: 1 } }));
    const ctx = createTestContext({ inputFiles: { 'd.csv': 'a,b\n1,2\n' } });
    const rag = createRag({ env: { OFFICE_RAG_URL: srv.url }, runId: 'r', runDir: ctx.runDir, files: ctx.files, signal: ctx.signal, warn: () => {} });
    await rag.addFile('d.csv', { title: 'Таблица' });
    expect(srv.seen[0]!.body).toEqual({ title: 'Таблица', text: 'a: 1; b: 2', meta: { format: 'table', file: 'd.csv' } });
  });
});

describe('мок ctx.rag из createTestContext', () => {
  it('в памяти: available=false, те же методы, без файлов на диске', async () => {
    const ctx = createTestContext({ inputFiles: { 'n.txt': 'Заметка про кофе и чай' } });
    expect(ctx.rag.available).toBe(false);
    await ctx.rag.addFile('n.txt');
    await ctx.rag.addText('x', 'Совсем другое: вода');
    const hits = await ctx.rag.search('кофе');
    expect(hits.map((h) => h.docId)).toEqual(['n.txt']);
    expect(await ctx.rag.search('кофе')).toEqual(hits); // детерминированно
    expect(existsSync(path.join(ctx.runDir, '.rag'))).toBe(false);
    expect(ctx.logs).toEqual([]);
    await ctx.rag.remove('n.txt');
    expect((await ctx.rag.list()).map((d) => d.docId)).toEqual(['x']);
    await ctx.rag.clear();
    expect(await ctx.rag.list()).toEqual([]);
  });
});
