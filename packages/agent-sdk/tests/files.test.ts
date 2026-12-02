import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestContext } from '../src/testing.js';
import { createLlm, LlmUnavailableError } from '../src/llm.js';
import { parseCsv } from '../src/tables.js';

describe('ctx.files', () => {
  it('xlsx: writeXlsx → readTable, пустые строки пропускаются', async () => {
    const ctx = createTestContext();
    const name = await ctx.files.writeXlsx('t.xlsx', [
      { Отдел: 'ИТ', Сумма: 10 },
      { Отдел: 'HR', Сумма: 5.5 },
    ]);
    expect(await ctx.files.readTable(name)).toEqual([
      { Отдел: 'ИТ', Сумма: 10 },
      { Отдел: 'HR', Сумма: 5.5 },
    ]);
  });

  it('csv: разделитель ;, кавычки, BOM', async () => {
    const ctx = createTestContext({ inputFiles: { 'a.csv': '\uFEFFОтдел;Сумма\n"И;Т";10\n\n;\nHR;"5,5"\n' } });
    expect(await ctx.files.readTable('a.csv')).toEqual([
      { Отдел: 'И;Т', Сумма: '10' },
      { Отдел: 'HR', Сумма: '5,5' },
    ]);
    expect(parseCsv('a,b\n1,"x""y"')).toEqual([['a', 'b'], ['1', 'x"y']]);
  });

  it('docx: writeDocx → readText (заголовок, список, таблица)', async () => {
    const ctx = createTestContext();
    const name = await ctx.files.writeDocx('r.docx', '# Заголовок\nТекст **жирный**\n- пункт\n\n| A | B |\n| --- | --- |\n| 1 | 2 |');
    const text = await ctx.files.readText(name);
    expect(text).toContain('Заголовок');
    expect(text).toContain('жирный');
    expect(text).toContain('пункт');
    expect(text).toMatch(/A\s+B/);
  });

  it('write/read и защита имени файла', async () => {
    const ctx = createTestContext();
    await ctx.files.write('x.txt', 'abc');
    expect((await ctx.files.read('x.txt')).toString()).toBe('abc');
    expect(readFileSync(path.join(ctx.runDir, 'output', 'x.txt'), 'utf8')).toBe('abc');
    await expect(ctx.files.write('../evil.txt', 'x')).resolves.toBe('evil.txt');
    await expect(ctx.files.write('.hidden', 'x')).rejects.toThrow();
    await expect(ctx.files.read('нет.txt')).rejects.toThrow(/не найден/);
  });

  it('progress и log пишутся в хуки', () => {
    const ctx = createTestContext();
    ctx.progress(250, 'x');
    ctx.log('l');
    expect(ctx.progressLog).toEqual([{ percent: 100, text: 'x' }]);
    expect(ctx.logs).toEqual(['l']);
  });
});

describe('ctx.llm', () => {
  it('без OFFICE_LLM_URL — LlmUnavailableError', async () => {
    const llm = createLlm({});
    expect(llm.available).toBe(false);
    await expect(llm.chat([{ role: 'user', content: 'hi' }])).rejects.toBeInstanceOf(LlmUnavailableError);
  });

  it('ходит на /v1/chat/completions с Bearer-токеном', async () => {
    const http = await import('node:http');
    let seen: { auth?: string; url?: string; body?: any } = {};
    const server = http.createServer((req, res) => {
      let data = '';
      req.on('data', (c) => (data += c));
      req.on('end', () => {
        seen = { auth: req.headers.authorization, url: req.url, body: JSON.parse(data) };
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: 'ответ' } }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;
    const llm = createLlm({ OFFICE_LLM_URL: `http://127.0.0.1:${port}/`, OFFICE_AGENT_TOKEN: 'tok' });
    expect(await llm.chat([{ role: 'user', content: 'hi' }], { temperature: 0 })).toBe('ответ');
    expect(seen.url).toBe('/v1/chat/completions');
    expect(seen.auth).toBe('Bearer tok');
    expect(seen.body.messages[0].content).toBe('hi');
    expect(seen.body.model).toBe('default');

    await llm.chat([{ role: 'user', content: 'hi' }], { model: 'smart' });
    server.close();
    expect(seen.body.model).toBe('smart');
  });
});
