import { cn } from '../lib/cn.js';

/**
 * Типографика длинного текста (отчёты, статьи из Markdown): заголовки, абзацы, списки, таблицы, код, ссылки.
 * Внутри доступны модификаторы:
 * - `aside.office-prose-lead` — выделенный короткий ответ в начале;
 * - `aside.office-prose-callout` — выделенный блок в тексте;
 * - `div.office-prose-table` — обёртка таблицы с горизонтальной прокруткой;
 * - `figure.office-prose-figure` (+ `figcaption`, `div.office-prose-figure-body`) — схема или график;
 * - `h2.office-prose-appendix` — приглушённый раздел в конце (например, список источников).
 */
export function Prose({ className, ...props }: React.HTMLAttributes<HTMLElement>) {
  return <article className={cn('office-prose', className)} {...props} />;
}
