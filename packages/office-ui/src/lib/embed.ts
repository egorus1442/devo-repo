import { isTelegramApp } from './telegram.js';

/** Сообщение окну офиса с высотой контента: офис подгоняет под неё iframe. */
export const EMBED_HEIGHT_MESSAGE = 'office-ui:height';

/** UI открыт во фрейме офиса: шапку агента и фон рисует сама страница офиса. */
export function isEmbedded(): boolean {
  if (typeof window === 'undefined') return false;
  // Telegram Web открывает Mini App во фрейме, но это самостоятельная страница, не окно офиса.
  if (isTelegramApp()) return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/**
 * Прозрачный фон и отчёт о высоте контента. Мерится body, а не documentElement:
 * высота html равна высоте фрейма и не дала бы ему уменьшиться.
 */
export function setupEmbedding(): void {
  if (!isEmbedded()) return;
  document.documentElement.dataset.embedded = '';

  let last = 0;
  const report = () => {
    const height = Math.ceil(document.body.getBoundingClientRect().height);
    if (height === last) return;
    last = height;
    window.parent.postMessage({ type: EMBED_HEIGHT_MESSAGE, height }, '*');
  };
  const start = () => {
    new ResizeObserver(report).observe(document.body);
    report();
  };
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
}
