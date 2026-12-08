const STORAGE_KEY = 'office.telegramInitData';

interface TelegramWindow {
  TelegramWebviewProxy?: { postEvent(type: string, data: string): void };
}

/**
 * Подписанные данные Telegram Mini App. Telegram передаёт их в `#tgWebAppData` при открытии;
 * хеш теряется при навигации, поэтому копия хранится в sessionStorage. Вне Telegram — null.
 */
export function telegramInitData(): string | null {
  if (typeof window === 'undefined') return null;
  const fromHash = new URLSearchParams(window.location.hash.slice(1)).get('tgWebAppData');
  try {
    if (fromHash) {
      window.sessionStorage.setItem(STORAGE_KEY, fromHash);
      return fromHash;
    }
    return window.sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return fromHash;
  }
}

export function isTelegramApp(): boolean {
  return telegramInitData() !== null;
}

function postEvent(type: string): void {
  const proxy = (window as unknown as TelegramWindow).TelegramWebviewProxy;
  if (proxy) proxy.postEvent(type, '');
  else if (window.parent !== window) window.parent.postMessage(JSON.stringify({ eventType: type, eventData: '' }), '*');
}

/** Сообщает Telegram, что приложение готово, и раскрывает его на всю высоту. */
export function initTelegramApp(): void {
  if (!isTelegramApp()) return;
  postEvent('web_app_ready');
  postEvent('web_app_expand');
}

/** Прогон, который нужно открыть сразу (`?run=<id>` — кнопка «Открыть полностью» в боте). */
export function initialRunId(): string | null {
  if (typeof window === 'undefined') return null;
  const id = new URLSearchParams(window.location.search).get('run');
  return id && /^[0-9a-f-]{36}$/.test(id) ? id : null;
}
