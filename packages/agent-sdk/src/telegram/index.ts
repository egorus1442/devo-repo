import type { RunUser } from '../types.js';
import { AllowList, telegramRunUser, verifyInitData } from './access.js';

export { TelegramChannel, type TelegramChannelOptions } from './bot.js';
export { AllowList, verifyInitData } from './access.js';

/**
 * Настройки канала из окружения контейнера. Токен и список доступа — секреты агента
 * (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_USERS`), адрес Mini App и вид версии ставит платформа.
 */
export interface TelegramSettings {
  token?: string;
  allowList: AllowList;
  appUrl?: string;
  /** Бот опрашивает Telegram только в рабочей версии: черновик доработки не должен перехватывать сообщения. */
  pollingEnabled: boolean;
}

export function telegramSettings(env: NodeJS.ProcessEnv = process.env): TelegramSettings {
  const token = env.TELEGRAM_BOT_TOKEN?.trim() || undefined;
  // Telegram принимает кнопки Mini App только с https: с http (локальный стенд) любое сообщение с кнопкой падает.
  const appUrl = env.OFFICE_PUBLIC_URL?.trim().startsWith('https://') ? env.OFFICE_PUBLIC_URL.trim() : undefined;
  return {
    token,
    allowList: new AllowList(env.TELEGRAM_ALLOWED_USERS),
    appUrl: appUrl ? (appUrl.endsWith('/') ? appUrl : `${appUrl}/`) : undefined,
    pollingEnabled: !!token && env.OFFICE_AGENT_KIND !== 'preview',
  };
}

export type ChannelAuth = { user: RunUser } | { status: 401 | 403; error: string };

/** Пользователь Mini App по подписанному `initData`; без токена бота публичный вход закрыт. */
export function authorizeTelegram(settings: TelegramSettings, initData: string): ChannelAuth {
  if (!settings.token) return { status: 403, error: 'Telegram-канал не настроен' };
  const user = initData ? verifyInitData(initData, settings.token) : null;
  if (!user) return { status: 401, error: 'Откройте приложение из Telegram' };
  if (!settings.allowList.allows(user)) return { status: 403, error: 'Нет доступа' };
  return { user: telegramRunUser(user) };
}
