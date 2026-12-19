import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { safeName } from '../files.js';
import type { AgentManifest } from '../types.js';
import { type AllowList, telegramRunUser } from './access.js';
import { AgentClient, type RunView } from './agentClient.js';
import {
  MAX_DOWNLOAD_BYTES,
  TelegramApi,
  TelegramApiError,
  type InlineKeyboard,
  type TgCallbackQuery,
  type TgMessage,
  type TgUpdate,
} from './api.js';
import { escapeHtml as escapeText, fileTitle } from './format.js';
import { BotState, type ChatState, type DraftFile, type RunWatch } from './state.js';
import {
  AFTER_RESULT,
  answeredView,
  buildForm,
  deniedView,
  DOC_EXTS,
  draftView,
  failedView,
  fieldPromptView,
  fieldValue,
  finishedView,
  historyView,
  optionsView,
  progressView,
  questionView,
  resultParts,
  resultView,
  sortDocuments,
  startView,
  startedView,
  type FormModel,
  type View,
} from './views.js';

const LONG_POLL_SEC = 50;
const WATCH_INTERVAL_MS = 2500;
/** Telegram ограничивает частоту правок; прогресс чаще раза в 3 с обновлять незачем. */
const PROGRESS_EDIT_MS = 3000;
const TYPING_MS = 4500;
/** Альбом приходит пачкой сообщений: карточку перерисовываем один раз после паузы. */
const DRAFT_DEBOUNCE_MS = 900;

const MIME: Record<string, string> = { '.pdf': 'application/pdf', '.md': 'text/markdown', '.docx': 'application/octet-stream' };

export interface TelegramChannelOptions {
  token: string;
  allowList: AllowList;
  manifest: AgentManifest;
  /** Адрес HTTP API этого же агента (loopback). */
  agentUrl: string;
  dataDir: string;
  /** Публичный адрес UI агента для Mini App (`OFFICE_PUBLIC_URL`); без него кнопки «Открыть» не показываются. */
  appUrl?: string;
  api?: TelegramApi;
  watchIntervalMs?: number;
  log?: (message: string) => void;
}

/**
 * Telegram-канал агента: тот же сценарий, что в UI Devo (форма → прогон → уточнения → результат,
 * история), в виде диалога с кнопками. Работает через long polling, вебхук и публичный порт не нужны.
 */
export class TelegramChannel {
  private readonly api: TelegramApi;
  private readonly client: AgentClient;
  private readonly state: BotState;
  private readonly form: FormModel;
  private readonly abort = new AbortController();
  private readonly draftTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private watchTimer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private loopDone: Promise<void> = Promise.resolve();

  constructor(private readonly opts: TelegramChannelOptions) {
    this.api = opts.api ?? new TelegramApi(opts.token);
    this.client = new AgentClient(opts.agentUrl);
    this.state = new BotState(opts.dataDir);
    this.form = buildForm(opts.manifest);
  }

  private log(message: string): void {
    const text = message.split(this.opts.token).join('***');
    (this.opts.log ?? ((m: string) => console.log(`[telegram] ${m}`)))(text);
  }

  async start(): Promise<void> {
    await this.configureBot();
    if (this.abort.signal.aborted) return;
    this.watchTimer = setInterval(() => void this.tick(), this.opts.watchIntervalMs ?? WATCH_INTERVAL_MS);
    this.loopDone = this.loop();
  }

  async stop(): Promise<void> {
    this.abort.abort();
    if (this.watchTimer) clearInterval(this.watchTimer);
    for (const timer of this.draftTimers.values()) clearTimeout(timer);
    await this.loopDone;
    this.state.flush();
  }

  /** Команды, меню и описание бота берутся из манифеста: одинаково для любого агента. */
  private async configureBot(): Promise<void> {
    const { manifest } = this.opts;
    const intro = manifest.telegram?.intro ?? manifest.description;
    const calls: Array<[string, Record<string, unknown>]> = [
      ['deleteWebhook', {}],
      [
        'setMyCommands',
        {
          commands: [
            { command: 'new', description: 'Новый запуск' },
            { command: 'history', description: 'История запусков' },
            { command: 'help', description: 'Как пользоваться' },
          ],
        },
      ],
      ['setMyShortDescription', { short_description: intro.slice(0, 120) }],
      ['setMyDescription', { description: `${manifest.name}\n\n${intro}`.slice(0, 512) }],
      // Mini App открывается только кнопкой у готового отчёта.
      ['setChatMenuButton', { menu_button: { type: 'commands' } }],
    ];
    for (const [method, body] of calls) {
      await this.api.call(method, body).catch((err: Error) => this.log(`${method}: ${err.message}`));
    }
  }

  private async loop(): Promise<void> {
    let delay = 1000;
    while (!this.abort.signal.aborted) {
      try {
        const updates = await this.api.getUpdates(this.state.offset, LONG_POLL_SEC, this.abort.signal);
        delay = 1000;
        for (const update of updates) {
          this.state.offset = update.update_id + 1;
          void this.dispatch(update);
        }
      } catch (err) {
        if (this.abort.signal.aborted) break;
        if (err instanceof TelegramApiError && (err.status === 401 || err.status === 404)) {
          this.log('токен бота отклонён Telegram — канал остановлен');
          return;
        }
        // 409: тот же токен опрашивает другая копия агента (например, при смене версии).
        const wait = err instanceof TelegramApiError && err.status === 409 ? 10_000 : delay;
        this.log(`getUpdates: ${(err as Error).message}; повтор через ${Math.round(wait / 1000)} с`);
        await sleep(wait, this.abort.signal);
        delay = Math.min(delay * 2, 30_000);
      }
    }
  }

  private async dispatch(update: TgUpdate): Promise<void> {
    const cq = update.callback_query;
    const msg = update.message;
    const from = cq?.from ?? msg?.from;
    const chatId = cq?.message?.chat.id ?? msg?.chat.id;
    const chatType = cq?.message?.chat.type ?? msg?.chat.type;
    if (!from || chatId === undefined || chatType !== 'private') return;

    if (!this.opts.allowList.allows(from)) {
      if (cq) await this.api.answerCallback(cq.id, 'Нет доступа');
      else await this.send(chatId, deniedView(from.id, from.username));
      return;
    }
    const chat = this.state.chat(chatId, telegramRunUser(from));
    await this.state.withChat(chatId, async () => {
      try {
        if (cq) await this.onCallback(chat, cq);
        else if (msg) await this.onMessage(chat, msg);
      } catch (err) {
        this.log(`обработка обновления: ${(err as Error).message}`);
        if (cq) await this.api.answerCallback(cq.id);
        await this.send(chatId, { html: `⚠️ Что-то пошло не так: ${escapeText((err as Error).message)}` }).catch(() => undefined);
      } finally {
        this.state.save();
      }
    });
  }

  // ---------- сообщения ----------

  private async onMessage(chat: ChatState, msg: TgMessage): Promise<void> {
    const text = msg.text?.trim();
    if (text?.startsWith('/')) return this.command(chat, text.slice(1).split(/[\s@]/)[0]!.toLowerCase());

    const files = await this.receiveFiles(chat, msg);
    const content = text ?? msg.caption?.trim() ?? '';

    if (chat.questions) {
      if (files.length > 0) {
        chat.questions.files.push(...files);
        await this.send(chat.chatId, { html: `📎 Приложено к ответу: ${escapeText(files.map((f) => f.name).join(', '))}` });
      }
      if (content) await this.answerQuestion(chat, content);
      return;
    }

    const draft = (chat.draft ??= { values: {}, files: [] });
    if (chat.awaitingField && content) {
      draft.values[chat.awaitingField] = content;
      chat.awaitingField = undefined;
    } else if (content) {
      const key = this.form.text.key;
      draft.values[key] = draft.values[key] ? `${draft.values[key]}\n${content}` : content;
    }
    draft.files.push(...files);
    this.scheduleDraft(chat);
  }

  private async command(chat: ChatState, name: string): Promise<void> {
    switch (name) {
      case 'new':
        return this.newDraft(chat);
      case 'history':
        await this.send(chat.chatId, historyView(this.form, await this.client.runs(), 0));
        return;
      case 'cancel':
        this.dropDraft(chat);
        await this.send(chat.chatId, { html: 'Черновик удалён.' });
        return;
      default:
        await this.send(chat.chatId, startView(this.opts.manifest, this.form));
    }
  }

  private async newDraft(chat: ChatState): Promise<void> {
    this.dropDraft(chat);
    const hint = this.form.files ? ' Можно сразу приложить фото и документы.' : '';
    await this.send(chat.chatId, { html: `Напишите ${escapeText(this.form.text.label.toLowerCase())} одним сообщением.${hint}` });
  }

  private dropDraft(chat: ChatState): void {
    for (const file of chat.draft?.files ?? []) rmSync(file.path, { force: true });
    chat.draft = undefined;
    chat.awaitingField = undefined;
  }

  private async receiveFiles(chat: ChatState, msg: TgMessage): Promise<DraftFile[]> {
    const items: Array<{ id: string; name: string; size?: number }> = [];
    if (msg.document) items.push({ id: msg.document.file_id, name: msg.document.file_name ?? 'file', size: msg.document.file_size });
    if (msg.photo?.length) {
      const best = msg.photo[msg.photo.length - 1]!;
      items.push({ id: best.file_id, name: `photo-${msg.message_id}.jpg`, size: best.file_size });
    }
    if (items.length === 0) return [];
    if (!this.form.files && !chat.questions) {
      await this.send(chat.chatId, { html: 'Этот агент не принимает файлы — опишите задачу текстом.' });
      return [];
    }
    const saved: DraftFile[] = [];
    for (const item of items) {
      if ((item.size ?? 0) > MAX_DOWNLOAD_BYTES) {
        await this.send(chat.chatId, { html: `Файл «${escapeText(item.name)}» больше 20 МБ — Telegram не отдаёт ботам такие файлы.` });
        continue;
      }
      const data = await this.api.download(item.id);
      const name = safeFileName(item.name);
      const target = path.join(this.state.filesDir, `${randomUUID()}-${name}`);
      writeFileSync(target, data);
      saved.push({ name, path: target });
    }
    return saved;
  }

  // ---------- черновик ----------

  private scheduleDraft(chat: ChatState): void {
    clearTimeout(this.draftTimers.get(chat.chatId));
    this.draftTimers.set(
      chat.chatId,
      setTimeout(() => {
        this.draftTimers.delete(chat.chatId);
        void this.state.withChat(chat.chatId, () => this.resendDraft(chat)).catch((err: Error) => this.log(`карточка: ${err.message}`));
      }, DRAFT_DEBOUNCE_MS),
    );
  }

  /** Карточка всегда внизу чата: старая удаляется, новая отправляется. */
  private async resendDraft(chat: ChatState): Promise<void> {
    const draft = chat.draft;
    if (!draft) return;
    if (draft.cardId) await this.api.call('deleteMessage', { chat_id: chat.chatId, message_id: draft.cardId }).catch(() => undefined);
    draft.cardId = (await this.send(chat.chatId, draftView(this.form, draft))).message_id;
    this.state.save();
  }

  private async editCard(chat: ChatState, view: View): Promise<void> {
    if (chat.draft?.cardId) await this.api.editMessage(chat.chatId, chat.draft.cardId, view.html, view.keyboard);
  }

  private async onCallback(chat: ChatState, cq: TgCallbackQuery): Promise<void> {
    const data = cq.data ?? '';
    const messageId = cq.message?.message_id;
    const [action, a, b] = data.split(':');

    if (['go', 'cx', 'f', 'o', 'back', 'clr'].includes(action!)) {
      if (!chat.draft || chat.draft.cardId !== messageId) {
        await this.api.answerCallback(cq.id, 'Эта карточка устарела');
        return;
      }
    }
    if (['qa', 'qs', 'qk'].includes(action!) && chat.questions?.messageId !== messageId) {
      await this.api.answerCallback(cq.id, 'Этот вопрос уже неактуален');
      return;
    }

    switch (action) {
      case 'go':
        return this.startRun(chat, cq);
      case 'cx':
        await this.editCard(chat, { html: 'Черновик удалён.' });
        this.dropDraft(chat);
        break;
      case 'f':
        await this.pickField(chat, Number(a));
        break;
      case 'o': {
        const f = this.form.extras[Number(a)];
        const option = f?.field.enum?.[Number(b)];
        if (f && option !== undefined) chat.draft!.values[f.key] = option;
        await this.editCard(chat, draftView(this.form, chat.draft!));
        break;
      }
      case 'clr':
        if (chat.awaitingField) delete chat.draft!.values[chat.awaitingField];
        chat.awaitingField = undefined;
        await this.editCard(chat, draftView(this.form, chat.draft!));
        break;
      case 'back':
        chat.awaitingField = undefined;
        await this.editCard(chat, draftView(this.form, chat.draft!));
        break;
      case 'qa': {
        const run = await this.client.run(chat.questions!.runId);
        const option = run.questions?.[chat.questions!.index]?.options?.[Number(a)];
        await this.answerQuestion(chat, option, run);
        break;
      }
      case 'qs':
        await this.answerQuestion(chat, undefined);
        break;
      case 'qk': {
        const session = chat.questions!;
        if (session.messageId) await this.api.editMessage(chat.chatId, session.messageId, '⏭ Продолжаю без уточнений.');
        await this.submitAnswers(chat, true);
        break;
      }
      case 'h':
        await this.send(chat.chatId, historyView(this.form, await this.client.runs(), Number(a) || 0));
        break;
      case 'hp':
        if (messageId) {
          const view = historyView(this.form, await this.client.runs(), Number(a) || 0);
          await this.api.editMessage(chat.chatId, messageId, view.html, view.keyboard);
        }
        break;
      case 'r':
        await this.openRun(chat, data.slice(2));
        break;
      case 'new':
        await this.newDraft(chat);
        break;
    }
    await this.api.answerCallback(cq.id);
  }

  private async pickField(chat: ChatState, index: number): Promise<void> {
    const f = this.form.extras[index];
    if (!f) return;
    const draft = chat.draft!;
    if (f.field.enum?.length) {
      await this.editCard(chat, optionsView(this.form, draft, index));
    } else if (f.field.type === 'boolean') {
      draft.values[f.key] = fieldValue(this.form, draft, f) === 'true' ? 'false' : 'true';
      await this.editCard(chat, draftView(this.form, draft));
    } else {
      chat.awaitingField = f.key;
      await this.editCard(chat, fieldPromptView(f, draft.values[f.key] ?? ''));
    }
  }

  private async startRun(chat: ChatState, cq: TgCallbackQuery): Promise<void> {
    const draft = chat.draft!;
    const text = draft.values[this.form.text.key]?.trim();
    if (!text) {
      await this.api.answerCallback(cq.id, `Сначала напишите: ${this.form.text.label}`);
      return;
    }
    const fileField = this.form.files?.key;
    const runId = await this.client.createRun(
      chat.user,
      draft.values,
      fileField ? draft.files.map((f) => ({ ...f, field: fileField })) : [],
    );
    await this.api.answerCallback(cq.id, 'Запускаю');
    await this.editCard(chat, startedView(this.form, draft));
    this.dropDraft(chat);
    const watch = this.state.watch(runId, chat.chatId);
    await this.showProgress(watch, await this.client.run(runId), true);
  }

  // ---------- прогон ----------

  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await Promise.all(
        this.state.watches().map((watch) =>
          this.state
            .withChat(watch.chatId, () => this.checkRun(watch))
            .catch((err: Error) => this.log(`прогон ${watch.runId.slice(0, 8)}: ${err.message}`)),
        ),
      );
    } finally {
      this.ticking = false;
    }
  }

  private async checkRun(watch: RunWatch): Promise<void> {
    let run: RunView;
    try {
      run = await this.client.run(watch.runId);
    } catch (err) {
      if ((err as Error).message.includes('не найден')) this.state.unwatch(watch.runId);
      return;
    }
    const chat = this.state.findChat(watch.chatId);

    if (run.status === 'queued' || run.status === 'running') {
      await this.showProgress(watch, run);
      await this.typing(watch);
      return;
    }
    if (run.status === 'needs_input') {
      if (!chat || chat.questions) return;
      await this.clearProgress(watch);
      await this.sendNewDocuments(watch, run);
      chat.questions = { runId: run.id, index: 0, answers: {}, files: [] };
      chat.questions.messageId = (await this.send(chat.chatId, questionView(run, chat.questions, this.opts.appUrl))).message_id;
      this.state.save();
      return;
    }

    this.state.unwatch(run.id);
    if (chat?.questions?.runId === run.id) chat.questions = undefined;
    if (watch.progressId) await this.api.editMessage(watch.chatId, watch.progressId, finishedView(run).html).catch(() => undefined);
    if (run.status === 'done') await this.deliver(watch.chatId, run);
    else await this.send(watch.chatId, failedView(run));
  }

  private async showProgress(watch: RunWatch, run: RunView, fresh = false): Promise<void> {
    // На паузе статус не нужен: следующий опрос пришлёт карточку вопроса.
    if (run.status === 'needs_input') return;
    const view = progressView(run);
    if (fresh || !watch.progressId) {
      watch.progressId = (await this.send(watch.chatId, view)).message_id;
    } else {
      if (view.html === watch.lastShown) return;
      if (Date.now() - (watch.lastEditAt ?? 0) < PROGRESS_EDIT_MS) return;
      try {
        await this.api.editMessage(watch.chatId, watch.progressId, view.html);
      } catch (err) {
        if (err instanceof TelegramApiError && err.status === 429) return;
        throw err;
      }
    }
    watch.lastShown = view.html;
    watch.lastEditAt = Date.now();
    this.state.save();
  }

  /** Статус «Работаю» временный: перед вопросом он удаляется, чтобы в чате оставался только диалог. */
  private async clearProgress(watch: RunWatch): Promise<void> {
    if (!watch.progressId) return;
    await this.api.call('deleteMessage', { chat_id: watch.chatId, message_id: watch.progressId }).catch(() => undefined);
    watch.progressId = undefined;
    watch.lastShown = undefined;
  }

  /** «Печатает…» в шапке чата, пока агент думает. Telegram гасит его через 5 с. */
  private async typing(watch: RunWatch): Promise<void> {
    if (Date.now() - (watch.lastTypingAt ?? 0) < TYPING_MS) return;
    watch.lastTypingAt = Date.now();
    await this.api.sendChatAction(watch.chatId, 'typing');
  }

  /** Новый документ, выложенный до паузы (например, черновик на проверку), приходит перед вопросом: PDF и его DOCX/MD с тем же именем. */
  private async sendNewDocuments(watch: RunWatch, run: RunView): Promise<void> {
    const sent = (watch.sentFiles ??= []);
    const stem = (f: string) => f.slice(0, f.length - path.extname(f).length);
    const pdfs = run.files.filter((f) => path.extname(f).toLowerCase() === '.pdf' && !sent.includes(f));
    const fresh = sortDocuments(run.files.filter((f) => !sent.includes(f) && DOC_EXTS.includes(path.extname(f).toLowerCase()) && pdfs.some((p) => stem(p) === stem(f))));
    for (const name of fresh) {
      await this.api.sendChatAction(watch.chatId, 'upload_document');
      await this.api.sendDocument(watch.chatId, { name, data: await this.client.file(run.id, name), mime: MIME[path.extname(name).toLowerCase()] });
      sent.push(name);
      this.state.save();
    }
  }

  // ---------- уточнения ----------

  private async answerQuestion(chat: ChatState, value: string | undefined, known?: RunView): Promise<void> {
    const session = chat.questions!;
    const run = known ?? (await this.client.run(session.runId));
    const questions = run.questions ?? [];
    const question = questions[session.index];
    if (run.status !== 'needs_input' || !question) {
      chat.questions = undefined;
      return;
    }
    if (value) session.answers[question.id] = value;
    if (session.messageId) await this.api.editMessage(chat.chatId, session.messageId, answeredView(question, value).html);
    session.index += 1;
    if (session.index < questions.length) {
      session.messageId = (await this.send(chat.chatId, questionView(run, session, this.opts.appUrl))).message_id;
    } else {
      try {
        await this.submitAnswers(chat, false);
      } catch (err) {
        session.index -= 1;
        const view = questionView(run, session, this.opts.appUrl);
        if (session.messageId) await this.api.editMessage(chat.chatId, session.messageId, view.html, view.keyboard).catch(() => undefined);
        this.log(`ответ не отправлен: ${(err as Error).message}`);
        await this.send(chat.chatId, { html: '⚠️ Не удалось отправить ответ: сервис временно недоступен. Ответьте ещё раз через минуту.' });
      }
    }
  }

  private async submitAnswers(chat: ChatState, skipped: boolean): Promise<void> {
    const session = chat.questions!;
    await this.client.reply(session.runId, { answers: skipped ? {} : session.answers, skipped, files: session.files });
    for (const file of session.files) rmSync(file.path, { force: true });
    chat.questions = undefined;
    const watch = this.state.watch(session.runId, chat.chatId);
    watch.lastTypingAt = 0;
    await this.typing(watch);
    await this.showProgress(watch, await this.client.run(session.runId), true);
  }

  // ---------- результат и история ----------

  private async deliver(chatId: number, run: RunView): Promise<void> {
    const { title, files } = resultParts(this.opts.manifest, run);
    const view = resultView(this.opts.manifest, run, this.opts.appUrl);
    if (files.length === 0) view.keyboard = [...(view.keyboard ?? []), ...AFTER_RESULT];
    await this.send(chatId, view);
    for (const [i, name] of files.entries()) {
      await this.api.sendChatAction(chatId, 'upload_document');
      const ext = path.extname(name);
      await this.api.sendDocument(
        chatId,
        { name: title ? fileTitle(title, ext) : name, data: await this.client.file(run.id, name), mime: MIME[ext.toLowerCase()] },
        { keyboard: i === files.length - 1 ? AFTER_RESULT : undefined },
      );
    }
  }

  private async openRun(chat: ChatState, runId: string): Promise<void> {
    const run = await this.client.run(runId);
    if (run.status === 'done') return this.deliver(chat.chatId, run);
    if (run.status === 'failed') {
      await this.send(chat.chatId, failedView(run));
      return;
    }
    const watch = this.state.watch(run.id, chat.chatId);
    watch.chatId = chat.chatId;
    watch.lastShown = undefined;
    await this.showProgress(watch, run, true);
  }

  private async send(chatId: number, view: View): Promise<TgMessage> {
    const keyboard: InlineKeyboard | undefined = view.keyboard?.length ? view.keyboard : undefined;
    try {
      return await this.api.sendMessage(chatId, view.html, { keyboard });
    } catch (err) {
      if (err instanceof TelegramApiError && err.status === 429 && err.retryAfterSec) {
        await sleep(err.retryAfterSec * 1000, this.abort.signal);
        return this.api.sendMessage(chatId, view.html, { keyboard });
      }
      throw err;
    }
  }
}

function safeFileName(name: string): string {
  try {
    return safeName(name);
  } catch {
    return `file-${Date.now()}${path.extname(name).replace(/[^.\w]/g, '')}`;
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
