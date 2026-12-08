/** Лимит Telegram — 4096 символов; запас оставлен под заголовок и разметку. */
export const MAX_TEXT = 3500;

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function truncate(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const cut = trimmed.slice(0, max);
  const paragraph = cut.lastIndexOf('\n\n');
  const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('\n'));
  const at = paragraph > max * 0.6 ? paragraph : sentence > max * 0.6 ? sentence + 1 : max;
  return `${cut.slice(0, at).trimEnd()}…`;
}

function inline(text: string): string {
  return escapeHtml(text)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label: string, url: string) => `<a href="${url.replace(/"/g, '&quot;')}">${label}</a>`)
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/__([^_\n]+)__/g, '<b>$1</b>')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1<i>$2</i>');
}

/**
 * Markdown отчёта → HTML-подмножество Telegram (b, i, code, pre, a). Заголовки становятся
 * жирными строками, списки — строками с «•», таблицы — строками через «·».
 */
export function markdownToTelegram(md: string): string {
  const out: string[] = [];
  let fence: string[] | null = null;
  for (const raw of md.replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s*```/.test(raw)) {
      if (fence) {
        out.push(`<pre>${escapeHtml(fence.join('\n'))}</pre>`);
        fence = null;
      } else fence = [];
      continue;
    }
    if (fence) {
      fence.push(raw);
      continue;
    }
    const line = raw.trimEnd();
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      out.push(`<b>${inline(heading[1]!)}</b>`);
      continue;
    }
    if (/^\s*\|?\s*:?-{3,}/.test(line) && line.includes('-')) continue;
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()).filter(Boolean);
      out.push(inline(cells.join(' · ')));
      continue;
    }
    const bullet = /^(\s*)[-*+•]\s+(.*)$/.exec(line);
    if (bullet) {
      out.push(`${bullet[1]!.length >= 2 ? '   ' : ''}• ${inline(bullet[2]!)}`);
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      out.push(`<i>${inline(line.replace(/^\s*>\s?/, ''))}</i>`);
      continue;
    }
    out.push(inline(line));
  }
  if (fence) out.push(`<pre>${escapeHtml(fence.join('\n'))}</pre>`);
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function progressBar(percent: number, width = 10): string {
  const p = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.round((p / 100) * width);
  return `${'▰'.repeat(filled)}${'▱'.repeat(width - filled)} ${p}%`;
}

const TIME_ZONE = process.env.TELEGRAM_TIMEZONE || 'Europe/Moscow';

export function formatDate(iso: string): string {
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: TIME_ZONE,
  })
    .format(new Date(iso))
    .replace(/\.?,/, ',');
}

export function formatDuration(fromIso: string, toIso: string): string {
  const sec = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 1000));
  if (sec < 60) return `${sec} с`;
  const min = Math.floor(sec / 60);
  const rest = sec % 60;
  return rest ? `${min} мин ${rest} с` : `${min} мин`;
}

/** Имя файла для Telegram из заголовка отчёта: читаемое, без запрещённых символов. */
export function fileTitle(title: string, ext: string): string {
  const base = title.replace(/[\\/:*?"<>|\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Отчёт';
  return `${base}${ext}`;
}
