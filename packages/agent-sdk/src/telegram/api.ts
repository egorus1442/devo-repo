/** Лимит Bot API на скачивание файла ботом. */
export const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const CALL_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 120_000;

export interface InlineButton {
  text: string;
  callback_data?: string;
  web_app?: { url: string };
  url?: string;
}
export type InlineKeyboard = InlineButton[][];

export interface TgPhotoSize {
  file_id: string;
  file_size?: number;
  width: number;
  height: number;
}

export interface TgDocument {
  file_id: string;
  file_name?: string;
  file_size?: number;
  mime_type?: string;
}

export interface TgMessage {
  message_id: number;
  chat: { id: number; type: string };
  from?: { id: number; username?: string; first_name?: string; last_name?: string; is_bot?: boolean };
  text?: string;
  caption?: string;
  photo?: TgPhotoSize[];
  document?: TgDocument;
  media_group_id?: string;
}

export interface TgCallbackQuery {
  id: string;
  from: { id: number; username?: string; first_name?: string; last_name?: string };
  message?: { message_id: number; chat: { id: number; type: string } };
  data?: string;
}

export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallbackQuery;
}

export class TelegramApiError extends Error {
  constructor(
    readonly method: string,
    readonly status: number,
    readonly description: string,
    readonly retryAfterSec?: number,
  ) {
    super(`Telegram ${method}: ${status} ${description}`);
  }
}

export interface SendOptions {
  keyboard?: InlineKeyboard;
  replyTo?: number;
}

/** Тонкая обёртка над Bot API: только методы, которые нужны каналу агента. */
export class TelegramApi {
  private readonly base: string;
  private readonly fileBase: string;

  constructor(token: string, apiRoot = 'https://api.telegram.org') {
    this.base = `${apiRoot}/bot${token}`;
    this.fileBase = `${apiRoot}/file/bot${token}`;
  }

  async call<T>(method: string, body: Record<string, unknown> = {}, signal?: AbortSignal, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
    const res = await fetch(`${this.base}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    });
    return this.parse<T>(method, res);
  }

  private async parse<T>(method: string, res: Response): Promise<T> {
    let payload: { ok?: boolean; result?: T; description?: string; parameters?: { retry_after?: number } };
    try {
      payload = (await res.json()) as typeof payload;
    } catch {
      throw new TelegramApiError(method, res.status, 'ответ не JSON');
    }
    if (!payload.ok) {
      throw new TelegramApiError(method, res.status, payload.description ?? '', payload.parameters?.retry_after);
    }
    return payload.result as T;
  }

  getUpdates(offset: number, timeoutSec: number, signal: AbortSignal): Promise<TgUpdate[]> {
    return this.call<TgUpdate[]>(
      'getUpdates',
      { offset, timeout: timeoutSec, allowed_updates: ['message', 'callback_query'] },
      signal,
      (timeoutSec + 15) * 1000,
    );
  }

  sendMessage(chatId: number, html: string, opts: SendOptions = {}): Promise<TgMessage> {
    return this.call<TgMessage>('sendMessage', {
      chat_id: chatId,
      text: html,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(opts.keyboard ? { reply_markup: { inline_keyboard: opts.keyboard } } : {}),
      ...(opts.replyTo ? { reply_parameters: { message_id: opts.replyTo, allow_sending_without_reply: true } } : {}),
    });
  }

  /** Повторная правка тем же текстом — не ошибка: Telegram отвечает «message is not modified». */
  async editMessage(chatId: number, messageId: number, html: string, keyboard?: InlineKeyboard): Promise<void> {
    try {
      await this.call('editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text: html,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: keyboard ?? [] },
      });
    } catch (err) {
      if (err instanceof TelegramApiError && err.description.includes('message is not modified')) return;
      throw err;
    }
  }

  async answerCallback(id: string, text?: string): Promise<void> {
    await this.call('answerCallbackQuery', { callback_query_id: id, ...(text ? { text } : {}) }).catch(() => undefined);
  }

  async sendDocument(
    chatId: number,
    file: { name: string; data: Buffer; mime?: string },
    opts: { caption?: string; keyboard?: InlineKeyboard } = {},
  ): Promise<TgMessage> {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('document', new Blob([file.data], { type: file.mime ?? 'application/octet-stream' }), file.name);
    if (opts.caption) {
      form.append('caption', opts.caption);
      form.append('parse_mode', 'HTML');
    }
    if (opts.keyboard) form.append('reply_markup', JSON.stringify({ inline_keyboard: opts.keyboard }));
    const res = await fetch(`${this.base}/sendDocument`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    return this.parse<TgMessage>('sendDocument', res);
  }

  async sendChatAction(chatId: number, action: 'typing' | 'upload_document'): Promise<void> {
    await this.call('sendChatAction', { chat_id: chatId, action }).catch(() => undefined);
  }

  async download(fileId: string): Promise<Buffer> {
    const file = await this.call<{ file_path?: string; file_size?: number }>('getFile', { file_id: fileId });
    if (!file.file_path) throw new Error('Telegram не отдал путь к файлу');
    const res = await fetch(`${this.fileBase}/${file.file_path}`, { signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Не удалось скачать файл из Telegram: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
}
