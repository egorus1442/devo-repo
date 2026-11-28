import type { LucideIcon } from 'lucide-react';
import { cn } from '../lib/cn.js';

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-control bg-surface-sunken', className)} />;
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center px-6 py-14 text-center', className)}>
      <span className="mb-4 flex h-11 w-11 items-center justify-center rounded-full bg-surface text-ink-subtle shadow-pill">
        <Icon className="h-5 w-5" aria-hidden />
      </span>
      <p className="text-heading text-ink">{title}</p>
      {description && <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-ink-muted">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorNote({ children, className }: { children?: React.ReactNode; className?: string }) {
  if (!children) return null;
  return (
    <p role="alert" className={cn('rounded-control bg-status-failed-soft px-4 py-3 text-sm text-status-failed', className)}>
      {children}
    </p>
  );
}
