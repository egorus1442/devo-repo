import { cn } from '../lib/cn.js';

export type Tone = 'idle' | 'running' | 'passed' | 'failed' | 'attention';

const TONE_BADGE: Record<Tone, string> = {
  idle: 'bg-status-idle-soft text-ink-muted',
  running: 'bg-status-running-soft text-status-running',
  passed: 'bg-status-passed-soft text-status-passed',
  failed: 'bg-status-failed-soft text-status-failed',
  attention: 'bg-status-attention-soft text-status-attention',
};

const TONE_DOT: Record<Tone, string> = {
  idle: 'bg-status-idle',
  running: 'bg-status-running',
  passed: 'bg-status-passed',
  failed: 'bg-status-failed',
  attention: 'bg-status-attention',
};

export function Badge({
  tone = 'idle',
  dot = true,
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { tone?: Tone; dot?: boolean }) {
  return (
    <span
      className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium', TONE_BADGE[tone], className)}
      {...props}
    >
      {dot && <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', TONE_DOT[tone])} aria-hidden />}
      {children}
    </span>
  );
}
