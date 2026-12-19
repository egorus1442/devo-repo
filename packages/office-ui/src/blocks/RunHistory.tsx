import type { ReactNode } from 'react';
import { cn } from '../lib/cn.js';
import { RunStatusBadge } from './RunProgress.js';
import type { RunView } from '../types.js';

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function RunHistory({
  runs,
  activeId,
  onSelect,
  renderStatus,
}: {
  runs: RunView[];
  renderStatus?: (run: RunView) => ReactNode;
  activeId?: string | null;
  onSelect: (run: RunView) => void;
}) {
  if (runs.length === 0) return <p className="text-sm text-ink-muted">Запусков пока не было.</p>;
  return (
    <ul className="flex flex-col gap-1.5">
      {runs.map((run) => (
        <li key={run.id}>
          <button
            type="button"
            onClick={() => onSelect(run)}
            className={cn(
              'flex w-full items-center justify-between gap-3 rounded-full px-4 py-2.5 text-left text-sm transition-colors',
              run.id === activeId ? 'bg-surface shadow-pill' : 'hover:bg-surface/70',
            )}
          >
            <span className="tabular-nums text-ink">{formatTime(run.createdAt)}</span>
            {renderStatus?.(run) ?? <RunStatusBadge status={run.status} />}
          </button>
        </li>
      ))}
    </ul>
  );
}
