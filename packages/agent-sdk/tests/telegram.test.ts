import { createHmac } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeAll, afterAll, describe, expect, it } from 'vitest';
import { AllowList, verifyInitData } from '../src/telegram/access.js';
import { TelegramApi } from '../src/telegram/api.js';
import { TelegramChannel } from '../src/telegram/bot.js';
import { markdownToTelegram } from '../src/telegram/format.js';
import { telegramSettings } from '../src/telegram/index.js';
import { buildForm, historyView, questionView } from '../src/telegram/views.js';
import type { AgentManifest, RunningAgent } from '../src/types.js';
import { startTestAgent } from './helpers.js';

const TOKEN = '123:TEST';
const USER = { id: 42, username: 'anna', first_name: 'Анна' };

const manifest: Partial<AgentManifest> = {
  slug: 'research',
  name: 'Рисёрч',
  description: 'Исследует тему',
  telegram: { intro: 'Ищу и проверяю', prompt: 'тему исследования' },
  input: {
    type: 'object',
    properties: {
      topic: { type: 'string', format: 'textarea', title: 'Тема исследования' },
      attachments: { type: 'array', title: 'Вложения (необязательно)', items: { type: 'string', format: 'file' } },
      depth: { type: 'string', title: 'Глубина', enum: ['Кратко', 'Подробно'], default: 'Кратко' },
      languages: { type: 'string', title: 'Языки поиска (необязательно)' },
    },
    required: ['topic'],
  },
  output: {
    type: 'object',
    properties: {
      reportPdf: { type: 'string', format: 'file' },
      reportMd: { type: 'string', format: 'file' },
      title: { type: 'string' },
      summary: { type: 'string' },
    },
  },
};

interface Call {
  method: string;
  body: Record<string, any>;
  raw?: string;
  /** message_id, выданный фейком на sendMessage/sendDocument. */
  id?: number;
}

/** Поддельный Bot API: очередь обновлений и журнал вызовов. */
class FakeTelegram {
  calls: Call[] = [];
  updates: Array<Record<string, unknown>> = [];
  private nextUpdate = 1;
  private nextMessage = 100;
  server!: http.Server;
  root = '';

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks);
        if (req.url?.startsWith('/file/')) {
          res.end(Buffer.from('photo-bytes'));
          return;
        }
        const method = req.url!.split('/').pop()!;
        const isJson = (req.headers['content-type'] ?? '').includes('json');
        const body = isJson && raw.length ? (JSON.parse(raw.toString()) as Record<string, any>) : {};
        const call: Call = { method, body, raw: isJson ? undefined : raw.toString('latin1') };
        this.calls.push(call);
        const ok = (result: unknown) => res.end(JSON.stringify({ ok: true, result }));
        if (method === 'getUpdates') {
          const pending = this.updates.filter((u) => (u.update_id as number) >= (body.offset ?? 0));
          setTimeout(() => ok(pending), pending.length ? 0 : 30);
          return;
        }
        if (method === 'sendMessage' || method === 'sendDocument') {
          call.id = this.nextMessage++;
          return ok({ message_id: call.id, chat: { id: USER.id, type: 'private' } });
        }
        if (method === 'getFile') return ok({ file_path: 'photos/p.jpg', file_size: 11 });
        return ok(true);
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.root = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  push(update: Record<string, unknown>): void {
    this.updates.push({ update_id: this.nextUpdate++, ...update });
  }

  text(text: string, from: Record<string, unknown> = USER): void {
    this.push({ message: { message_id: this.nextMessage++, chat: { id: from.id, type: 'private' }, from, text } });
  }

  photo(caption?: string): void {
    this.push({
      message: {
        message_id: this.nextMessage++,
        chat: { id: USER.id, type: 'private' },
        from: USER,
        caption,
        photo: [{ file_id: 'small', width: 10, height: 10 }, { file_id: 'big', width: 100, height: 100, file_size: 11 }],
      },
    });
  }

  click(data: string, messageId: number): void {
    this.push({
      callback_query: { id: `cb${this.nextUpdate}`, from: USER, data, message: { message_id: messageId, chat: { id: USER.id, type: 'private' } } },
    });
  }

  sent(method = 'sendMessage'): Call[] {
    return this.calls.filter((c) => c.method === method);
  }
}

async function until<T>(fn: () => T | undefined, what: string, ms = 8000): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < ms) {
    const value = fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`не дождались: ${what}`);
}

let tg: FakeTelegram;
let agent: RunningAgent & { dataDir: string };
let channel: TelegramChannel | undefined;

beforeAll(async () => {
  tg = new FakeTelegram();
  await tg.start();
});
afterAll(() => tg.server.close());
afterEach(async () => {
  await channel?.stop();
  channel = undefined;
  await agent?.close();
  tg.calls = [];
  tg.updates = [];
});

function startChannel(allowed = 'anna') {
  channel = new TelegramChannel({
    token: TOKEN,
    allowList: new AllowList(allowed),
    manifest: agent.manifest,
    agentUrl: agent.url,
    dataDir: agent.dataDir,
    appUrl: 'https://devo.example/office/tg/research/',
    api: new TelegramApi(TOKEN, tg.root),
    watchIntervalMs: 50,
    log: () => undefined,
  });
  return channel.start();
}

function sentWith(text: string, method = 'sendMessage'): Call | undefined {
  return tg.sent(method).find((c) => String(c.body.text ?? c.raw ?? '').includes(text));
}

describe('Telegram-канал', () => {
  it('чужому пользователю отвечает отказом и показывает его ID', async () => {
    agent = await startTestAgent(async () => ({}), manifest);
    await startChannel('someone_else');
    tg.text('/start');
    const denied = await until(() => sentWith('Нет доступа'), 'отказ');
    expect(denied.body.text).toContain('<code>42</code>');
  });

  it('сценарий как в UI: тема и фото → настройка → запуск → уточнение → результат и PDF', async () => {
    agent = await startTestAgent(async (input, ctx) => {
      const reply = await ctx.askQuestions([{ id: 'region', question: 'Какой регион?', options: ['Европа', 'Азия'] }]);
      const photo = await ctx.files.read(input.attachments[0]);
      await ctx.files.write('report.pdf', `%PDF ${photo.toString()}`);
      await ctx.files.write('report.md', '# md');
      return {
        reportPdf: 'report.pdf',
        reportMd: 'report.md',
        title: 'Литий: обзор',
        summary: `**Главное**: ${input.topic} / ${input.depth} / ${reply.answers.region} / ${ctx.user.name}`,
      };
    }, manifest);
    await startChannel();

    tg.text('/start');
    const start = await until(() => sentWith('Как пользоваться'), 'приветствие');
    expect(start.body.text).not.toContain('Ищу и проверяю');
    expect(tg.calls.find((c) => c.method === 'setMyDescription')?.body.description).toContain('Ищу и проверяю');
    expect(start.body.text).toContain('Напишите тему исследования одним сообщением');
    expect(start.body.reply_markup.inline_keyboard).toEqual([[{ text: '📂 История', callback_data: 'h:0' }]]);
    expect(tg.calls.find((c) => c.method === 'setChatMenuButton')?.body.menu_button).toEqual({ type: 'commands' });

    tg.text('Литиевые батареи');
    tg.photo();
    const card = await until(() => sentWith('Новый запуск'), 'карточка черновика');
    expect(card.body.text).toContain('Литиевые батареи');
    expect(card.body.text).toContain('Вложения: 1');
    const cardId = cardMessageId(card);

    tg.click('f:0', cardId);
    await until(() => tg.calls.find((c) => c.method === 'editMessageText' && JSON.stringify(c.body).includes('o:0:1')), 'варианты глубины');
    tg.click('o:0:1', cardId);
    await until(() => tg.calls.find((c) => c.method === 'editMessageText' && String(c.body.text).includes('Глубина: Подробно')), 'выбор сохранён');

    tg.click('go', cardId);
    const question = await until(() => sentWith('Какой регион?'), 'уточняющий вопрос');
    const status = sentWith('Работаю');
    if (status) expect(tg.calls.find((c) => c.method === 'deleteMessage' && c.body.message_id === status.id)).toBeDefined();
    expect(question.body.reply_markup.inline_keyboard).toEqual([
      [
        { text: 'Европа', callback_data: 'qa:0' },
        { text: 'Азия', callback_data: 'qa:1' },
      ],
    ]);
    tg.click('qa:1', cardMessageId(question));

    const result = await until(() => sentWith('Литий: обзор'), 'результат');
    expect(result.body.text).toContain('<b>Главное</b>: Литиевые батареи / Подробно / Азия / Анна (Telegram)');
    const open = result.body.reply_markup.inline_keyboard[0][0];
    expect(open.web_app.url).toMatch(/^https:\/\/devo\.example\/office\/tg\/research\/ui\/\?run=[0-9a-f-]{36}$/);

    const doc = await until(() => tg.sent('sendDocument')[0], 'PDF');
    expect(doc.raw).toContain('filename="');
    expect(Buffer.from(doc.raw!, 'latin1').toString('utf8')).toContain('filename="Литий обзор.pdf"');
    expect(doc.raw).toContain('%PDF photo-bytes');
    const docs = await until(() => (tg.sent('sendDocument').length === 2 ? tg.sent('sendDocument') : undefined), 'PDF и Markdown');
    expect(Buffer.from(docs[1]!.raw!, 'latin1').toString('utf8')).toContain('filename="Литий обзор.md"');
    expect(sentWith('Спасибо')).toBeUndefined();
    expect(sentWith('Нужны уточнения')).toBeUndefined();
  });

  it('ответ не ушёл (сервис недоступен) — карточка вопроса возвращается с кнопками, повтор доходит', async () => {
    agent = await startTestAgent(async (_input, ctx) => {
      const reply = await ctx.askQuestions([{ id: 'answer', question: 'Всё верно?', options: ['Да', 'Нет'] }]);
      return { summary: `ответ: ${reply.answers.answer}` };
    }, manifest);
    await startChannel();
    tg.text('Тема');
    const card = await until(() => sentWith('Новый запуск'), 'карточка');
    tg.click('go', cardMessageId(card));
    const question = await until(() => sentWith('Всё верно?'), 'вопрос');

    const realFetch = globalThis.fetch;
    let failed = false;
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (!failed && String(input).endsWith('/reply')) {
        failed = true;
        throw new TypeError('fetch failed');
      }
      return realFetch(input, init);
    }) as typeof fetch;
    try {
      tg.click('qa:1', cardMessageId(question));
      await until(() => sentWith('Не удалось отправить ответ'), 'сообщение о сбое');
      const restored = tg.calls.filter((c) => c.method === 'editMessageText' && c.body.message_id === question.id).pop()!;
      expect(restored.body.reply_markup.inline_keyboard.flat().map((b: { text: string }) => b.text)).toEqual(['Да', 'Нет']);

      tg.click('qa:1', cardMessageId(question));
      await until(() => sentWith('ответ: Нет'), 'результат после повтора');
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('черновик, выложенный до паузы, приходит перед вопросом всеми форматами и только один раз', async () => {
    agent = await startTestAgent(async (_input, ctx) => {
      await ctx.files.write('draft_v1.md', '# v1');
      await ctx.files.write('draft_v1.docx', 'docx v1');
      await ctx.files.write('draft_v1.pdf', '%PDF v1');
      await ctx.files.write('changelog.md', '# changes');
      await ctx.files.write('chat.json', '{}');
      await ctx.askQuestions([{ id: 'answer', question: 'Всё верно?', options: ['Подтверждаю'] }]);
      await ctx.askQuestions([{ id: 'answer', question: 'Точно?', options: ['Да'] }]);
      return { summary: 'готово' };
    }, manifest);
    await startChannel();
    tg.text('Тема');
    const card = await until(() => sentWith('Новый запуск'), 'карточка');
    tg.click('go', cardMessageId(card));

    const first = await until(() => sentWith('Всё верно?'), 'первый вопрос');
    const names = tg.sent('sendDocument').map((d) => /filename="([^"]+)"/.exec(Buffer.from(d.raw!, 'latin1').toString('utf8'))?.[1]);
    expect(names).toEqual(['draft_v1.pdf', 'draft_v1.docx', 'draft_v1.md']);
    expect(tg.sent('sendDocument').at(-1)!.id!).toBeLessThan(first.id!);
    expect(first.body.reply_markup.inline_keyboard.flat().some((b: { web_app?: unknown }) => b.web_app)).toBe(true);
    tg.click('qa:0', cardMessageId(first));

    const second = await until(() => sentWith('Точно?'), 'второй вопрос');
    tg.click('qa:0', cardMessageId(second));
    await until(() => sentWith('готово'), 'результат');
    expect(tg.sent('sendDocument')).toHaveLength(3);
  });

  it('история показывает запуски и открывает результат', async () => {
    agent = await startTestAgent(async (input) => ({ summary: `ответ ${input.topic}` }), manifest);
    await startChannel();
    tg.text('Первая тема');
    const card = await until(() => sentWith('Новый запуск'), 'карточка');
    tg.click('go', cardMessageId(card));
    await until(() => sentWith('ответ Первая тема'), 'результат');

    tg.text('/history');
    const history = await until(() => sentWith('История'), 'история');
    const button = history.body.reply_markup.inline_keyboard[0][0];
    expect(button.text).toContain('Первая тема');
    tg.click(button.callback_data, cardMessageId(history));
    await until(() => tg.sent().filter((c) => String(c.body.text).includes('ответ Первая тема')).length === 2 || undefined, 'повторный показ');
  });
});

function cardMessageId(call: Call): number {
  if (call.id === undefined) throw new Error('у вызова нет message_id');
  return call.id;
}

describe('подпись Mini App и список доступа', () => {
  function sign(fields: Record<string, string>, token = TOKEN): string {
    const params = new URLSearchParams(fields);
    const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
    const secret = createHmac('sha256', 'WebAppData').update(token).digest();
    params.set('hash', createHmac('sha256', secret).update(check).digest('hex'));
    return params.toString();
  }
  const now = Math.floor(Date.now() / 1000);
  const fields = { auth_date: String(now), user: JSON.stringify(USER), query_id: 'q' };

  it('верная подпись даёт пользователя, подделка и просрочка — нет', () => {
    expect(verifyInitData(sign(fields), TOKEN)?.id).toBe(42);
    expect(verifyInitData(sign(fields, 'other:token'), TOKEN)).toBeNull();
    expect(verifyInitData(sign(fields).replace('anna', 'evil'), TOKEN)).toBeNull();
    expect(verifyInitData(sign({ ...fields, auth_date: String(now - 2 * 86400) }), TOKEN)).toBeNull();
  });

  it('список: id и @username без учёта регистра; пустой не пускает никого', () => {
    const list = new AllowList('@Anna, 777\n');
    expect(list.allows({ id: 1, username: 'ANNA' })).toBe(true);
    expect(list.allows({ id: 777 })).toBe(true);
    expect(list.allows({ id: 2, username: 'bob' })).toBe(false);
    expect(new AllowList('').allows({ id: 777 })).toBe(false);
  });

  it('публичный вход: статика открыта, данные только по подписи пользователя из списка', async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    process.env.TELEGRAM_ALLOWED_USERS = '@anna';
    process.env.OFFICE_AGENT_KIND = 'preview';
    try {
      agent = await startTestAgent(async (_input, ctx) => ({ summary: ctx.user.name }), manifest);
    } finally {
      delete process.env.TELEGRAM_BOT_TOKEN;
      delete process.env.TELEGRAM_ALLOWED_USERS;
      delete process.env.OFFICE_AGENT_KIND;
    }
    const channelHeader = { 'x-office-channel': 'telegram' };
    expect((await fetch(`${agent.url}/health`, { headers: channelHeader })).status).toBe(200);
    expect((await fetch(`${agent.url}/runs`, { headers: channelHeader })).status).toBe(401);
    const stranger = sign({ ...fields, user: JSON.stringify({ id: 5, username: 'bob' }) });
    expect((await fetch(`${agent.url}/runs`, { headers: { ...channelHeader, 'x-telegram-init-data': stranger } })).status).toBe(403);

    const res = await fetch(`${agent.url}/runs`, {
      method: 'POST',
      headers: { ...channelHeader, 'x-telegram-init-data': sign(fields), 'content-type': 'application/json', 'x-office-user': '{"id":"spoofed"}' },
      body: JSON.stringify({ topic: 'т' }),
    });
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };
    const viaQuery = `${agent.url}/runs/${runId}?tgInitData=${encodeURIComponent(sign(fields))}`;
    let run: any;
    for (let i = 0; i < 100 && run?.status !== 'done'; i++) {
      run = await (await fetch(viaQuery, { headers: channelHeader })).json();
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(run.output.summary).toBe('Анна (Telegram)');
  });
});

describe('оформление', () => {
  it('адрес Mini App только https: с http кнопок нет, иначе Telegram отклоняет сообщение', () => {
    expect(telegramSettings({ OFFICE_PUBLIC_URL: 'http://localhost:8080/office/tg/tz' }).appUrl).toBeUndefined();
    expect(telegramSettings({ OFFICE_PUBLIC_URL: 'https://devo.example/office/tg/tz' }).appUrl).toBe('https://devo.example/office/tg/tz/');
  });

  it('Markdown → HTML Telegram', () => {
    const html = markdownToTelegram('## Итог\n- **важно** и *курсив*\n- [ссылка](https://a.b/c?d=1)\n| A | B |\n|---|---|\n| 1 | 2 |\n<script>');
    expect(html).toBe('<b>Итог</b>\n• <b>важно</b> и <i>курсив</i>\n• <a href="https://a.b/c?d=1">ссылка</a>\nA · B\n1 · 2\n&lt;script&gt;');
  });

  it('форма из манифеста и история с листанием', () => {
    const form = buildForm({ ...(manifest as AgentManifest), schemaVersion: 1 });
    expect(form.text.key).toBe('topic');
    expect(form.files?.key).toBe('attachments');
    expect(form.extras.map((f) => f.label)).toEqual(['Глубина', 'Языки поиска']);
    const runs = Array.from({ length: 10 }, (_, i) => ({
      id: `00000000-0000-0000-0000-00000000000${i % 10}`,
      status: 'done' as const,
      progress: { percent: 100, text: '' },
      output: {},
      error: null,
      input: { topic: `тема ${i}` },
      files: [],
      createdAt: '2026-12-06T19:11:20.535Z',
      updatedAt: '2026-12-06T19:14:20.535Z',
    }));
    const page = historyView(form, runs, 0);
    expect(page.keyboard).toHaveLength(9);
    expect(page.keyboard!.at(-1)![0]!.callback_data).toBe('hp:1');
    expect(page.keyboard![0]![0]!.text).toContain('6 дек');
  });

  it('вопрос на паузе: шаг в заголовке, длинные варианты с номерами, без дублей пропуска, Mini App только при файлах', () => {
    const run = {
      id: 'run-1',
      status: 'needs_input' as const,
      progress: { percent: 40, text: 'Проверка черновика v1' },
      output: null,
      error: null,
      input: {},
      questions: [{ id: 'answer', question: 'Проверьте черновик. Всё верно?', options: ['Подтверждаю', 'Нужны правки, опишу их сообщением'] }],
      questionPrompt: 'Черновик v1 готов.',
      files: [] as string[],
      createdAt: '2026-12-06T19:11:20.535Z',
      updatedAt: '2026-12-06T19:14:20.535Z',
    };
    const session = { runId: run.id, index: 0, answers: {}, files: [] };
    const appUrl = 'https://devo.example/office/tg/tz/';
    const bare = questionView(run, session, appUrl);
    expect(bare.html.split('\n')[0]).toBe('💬 <b>Проверка черновика v1</b>');
    expect(bare.html).toContain('\nЧерновик v1 готов.\n');
    expect(bare.html).toContain('\n1. Подтверждаю\n2. Нужны правки, опишу их сообщением\n');
    expect(bare.keyboard!.map((row) => row.map((b) => b.text))).toEqual([['1. Подтверждаю'], ['2. Нужны правки, опишу их сообщением']]);
    expect(questionView({ ...run, files: ['chat.json'] }, session, appUrl).keyboard!.flat().some((b) => b.web_app)).toBe(false);
    const free = questionView({ ...run, questions: [{ id: 'answer', question: 'Что ещё?' }] }, session);
    expect(free.keyboard).toEqual([[{ text: '⏭ Пропустить', callback_data: 'qs' }]]);
    const echoed = questionView({ ...run, progress: { percent: 40, text: 'Черновик v1 готов.' } }, session);
    expect(echoed.html.split('\n')[0]).toBe('💬 <b>Вопрос</b>');
    const withDraft = questionView({ ...run, files: ['ТЗ_v1.md'] }, session, appUrl);
    expect(withDraft.keyboard!.at(-1)![0]).toMatchObject({ web_app: { url: `${appUrl}ui/?run=run-1` } });
    expect(questionView({ ...run, files: ['ТЗ_v1.md'] }, session).keyboard!.flat().some((b) => b.web_app)).toBe(false);
  });
});
