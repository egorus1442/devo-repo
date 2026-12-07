import { useState } from 'react';
import { Badge } from '../components/Badge.js';
import { cn } from '../lib/cn.js';
import type { RunView } from '../types.js';

/** Полоса прогресса с мягким градиентным акцентом. */
export function RunProgress({ run }: { run: RunView }) {
  const [open, setOpen] = useState(false);
  const active = run.status === 'queued' || run.status === 'running';
  const waiting = run.status === 'needs_input';
  const percent = run.status === 'done' ? 100 : run.progress.percent;
  const fallbackLabel = active
    ? 'Работаю…'
    : waiting
      ? 'Ожидает уточнений'
      : run.status === 'done'
        ? 'Готово'
        : 'Остановлено';

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <p className="text-heading text-ink">{run.progress.text || fallbackLabel}</p>
        <span className="text-sm tabular-nums text-ink-muted">{percent}%</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <div
          className={cn(
            'h-full rounded-full bg-[linear-gradient(90deg,#FF9A3D,#F2542D,#B58CF0,#FF9A3D)] bg-[length:200%_100%] transition-[width] duration-500',
            active && 'animate-sheen',
            run.status === 'failed' && 'grayscale',
          )}
          style={{ width: `${Math.max(percent, active || waiting ? 4 : 0)}%` }}
        />
      </div>
      {run.logs.length > 0 && (
        <div>
          <button type="button" onClick={() => setOpen((v) => !v)} className="text-xs text-ink-muted hover:text-ink">
            {open ? 'Скрыть журнал' : `Журнал · ${run.logs.length}`}
          </button>
          {open && (
            <pre className="mt-3 max-h-56 overflow-auto rounded-control bg-surface p-4 font-mono text-xs leading-relaxed text-ink-muted shadow-pill">
              {run.logs.join('\n')}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

export function RunStatusBadge({ status }: { status: RunView['status'] }) {
  const map = {
    queued: ['idle', 'в очереди'],
    running: ['running', 'выполняется'],
    needs_input: ['attention', 'ждёт ответа'],
    done: ['passed', 'готово'],
    failed: ['failed', 'ошибка'],
  } as const;
  const [tone, label] = map[status];
  return <Badge tone={tone}>{label}</Badge>;
}
