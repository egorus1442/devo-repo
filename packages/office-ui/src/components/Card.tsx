import { cn } from '../lib/cn.js';

/** Серая панель со скруглением и без теней; `tone="white"` — белая пилюля-карточка с тонкой тенью. */
export function Card({
  className,
  tone = 'panel',
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { tone?: 'panel' | 'white' }) {
  return (
    <div
      className={cn(tone === 'panel' ? 'rounded-panel bg-office-panel' : 'rounded-card bg-surface shadow-pill', className)}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex items-start justify-between gap-4 px-7 pt-6', className)} {...props} />;
}

export function CardBody({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('px-7 py-6', className)} {...props} />;
}

export function CardTitle({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) {
  return <h2 className={cn('text-title text-ink', className)} {...props} />;
}

/** Капслочный надзаголовок с разрядкой. */
export function Eyebrow({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn('text-eyebrow uppercase text-ink-subtle', className)} {...props} />;
}
