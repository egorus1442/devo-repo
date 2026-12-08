import { createHmac, timingSafeEqual } from 'node:crypto';
import type { RunUser } from '../types.js';

/** Подпись Mini App действует сутки: дольше окно Telegram открытым не держат. */
const INIT_DATA_MAX_AGE_SEC = 24 * 60 * 60;

export interface TelegramUser {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
}

/**
 * Список доступа из `TELEGRAM_ALLOWED_USERS`: числовые id и/или `@username` через запятую,
 * пробел или перевод строки. Пустой список не пускает никого.
 */
export class AllowList {
  private readonly ids = new Set<string>();
  private readonly usernames = new Set<string>();

  constructor(raw: string | undefined) {
    for (const entry of (raw ?? '').split(/[\s,;]+/)) {
      const item = entry.trim();
      if (!item) continue;
      if (/^-?\d+$/.test(item)) this.ids.add(item);
      else this.usernames.add(item.replace(/^@/, '').toLowerCase());
    }
  }

  get empty(): boolean {
    return this.ids.size === 0 && this.usernames.size === 0;
  }

  allows(user: TelegramUser): boolean {
    if (this.ids.has(String(user.id))) return true;
    return !!user.username && this.usernames.has(user.username.toLowerCase());
  }
}

export function telegramRunUser(user: TelegramUser): RunUser {
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username || String(user.id);
  return { id: `tg:${user.id}`, name: `${name} (Telegram)` };
}

/**
 * Проверка `initData` Telegram Mini App по алгоритму из документации Bot API:
 * HMAC-SHA256 от отсортированных пар с ключом HMAC("WebAppData", токен бота).
 */
export function verifyInitData(initData: string, botToken: string, nowSec = Date.now() / 1000): TelegramUser | null {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return null;
  params.delete('hash');
  const checkString = [...params.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = createHmac('sha256', secret).update(checkString).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return null;

  const authDate = Number(params.get('auth_date'));
  if (!Number.isFinite(authDate) || nowSec - authDate > INIT_DATA_MAX_AGE_SEC) return null;
  try {
    const user = JSON.parse(params.get('user') ?? '') as TelegramUser;
    return typeof user?.id === 'number' ? user : null;
  } catch {
    return null;
  }
}
