import { cn, Eyebrow, type RunView } from '@office/office-ui';
import { CheckIcon } from './icons';
import { runTitle, sectionLabel, stageSteps } from './state';
import type { ChatFeed, SectionStatus } from './types';

const DOT: Record<SectionStatus, string> = {
  done: 'bg-status-passed',
  in_progress: 'bg-status-running',
  open: 'bg-status-attention',
  todo: 'bg-line-strong',
};

/** Этапы работы над ТЗ и разделы чек-листа. */
export function Progress({ feed, run }: { feed: ChatFeed | null; run: RunView }) {
  const steps = stageSteps(feed, run);
  const sections = feed?.sections ?? [];
  const oq = feed?.openQuestions;
  return (
    <section className="flex flex-col gap-5 rounded-panel bg-office-panel p-5">
      <ol className="flex flex-col">
        {steps.map((s, i) => (
          <li key={s.id} className="relative flex gap-3 pb-4 last:pb-0">
            {i < steps.length - 1 && <span className={cn('absolute left-[0.6875rem] top-6 h-[calc(100%-1.25rem)] w-px', s.state === 'done' ? 'bg-status-passed/40' : 'bg-line-strong')} aria-hidden />}
            <span
              className={cn(
                'relative z-10 flex h-[1.375rem] w-[1.375rem] shrink-0 items-center justify-center rounded-full text-[0.6875rem] font-semibold',
                s.state === 'done' && 'bg-status-passed text-white',
                s.state === 'current' && 'bg-office-ink text-white ring-4 ring-office-ink/10',
                s.state === 'todo' && 'bg-surface text-ink-subtle shadow-pill',
              )}
            >
              {s.state === 'done' ? <CheckIcon className="h-3 w-3" /> : i + 1}
            </span>
            <div className="min-w-0 pt-px">
              <p className={cn('text-sm leading-tight', s.state === 'todo' ? 'text-ink-subtle' : 'font-medium text-ink')}>{s.title}</p>
              {s.detail && <p className="mt-0.5 text-xs text-ink-muted">{s.detail}</p>}
            </div>
          </li>
        ))}
      </ol>

      {sections.length > 0 && (
        <div className="flex flex-col gap-2.5 border-t border-line pt-4">
          <div className="flex items-baseline justify-between">
            <Eyebrow>Разделы ТЗ</Eyebrow>
            <span className="text-xs tabular-nums text-ink-muted">{feed?.progress ?? 0}%</span>
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-valuenow={feed?.progress ?? 0} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-office-ink transition-[width] duration-500" style={{ width: `${feed?.progress ?? 0}%` }} />
          </div>
          <ul className="flex flex-col gap-0.5">
            {sections.map((s) => (
              <li
                key={s.id}
                title={sectionLabel(s.status)}
                className={cn('flex items-center gap-2.5 rounded-lg px-2 py-1 text-[0.8125rem]', feed?.currentSection === s.id && feed.stage === 'interview' ? 'bg-surface font-medium text-ink shadow-pill' : 'text-ink-muted')}
              >
                <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', DOT[s.status])} aria-hidden />
                <span className="truncate">{s.title}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {oq && oq.total > 0 && (
        <p className="rounded-control bg-surface px-3 py-2 text-xs leading-relaxed text-ink-muted shadow-pill">
          Открытых вопросов: <span className="font-semibold text-ink">{oq.total}</span>
          {oq.blockers > 0 && <span className="text-status-attention"> · блокеров {oq.blockers}</span>}
        </p>
      )}
    </section>
  );
}

const formatTime = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const STATUS: Record<RunView['status'], { text: string; dot: string }> = {
  queued: { text: 'в очереди', dot: 'bg-status-running' },
  running: { text: 'в работе', dot: 'bg-status-running' },
  needs_input: { text: 'ждёт ответа', dot: 'bg-status-attention' },
  done: { text: 'готово', dot: 'bg-status-passed' },
  failed: { text: 'ошибка', dot: 'bg-status-failed' },
};

/** История запусков с названием задачи. */
export function History({ runs, activeId, onSelect }: { runs: RunView[]; activeId?: string; onSelect: (run: RunView) => void }) {
  return (
    <section className="flex flex-col gap-2">
      <Eyebrow className="px-2">История</Eyebrow>
      {runs.length === 0 ? (
        <p className="px-2 text-sm text-ink-muted">Пока пусто.</p>
      ) : (
        <ul className="[scrollbar-width:thin] flex max-h-[24rem] flex-col gap-0.5 overflow-y-auto">
          {runs.map((run) => {
            const st = run.status === 'done' && run.output?.status === 'Черновик' ? { text: 'черновик', dot: 'bg-status-attention' } : STATUS[run.status];
            return (
              <li key={run.id}>
                <button
                  type="button"
                  onClick={() => onSelect(run)}
                  className={cn('flex w-full flex-col gap-0.5 rounded-control px-3 py-2 text-left transition-colors', run.id === activeId ? 'bg-surface shadow-pill' : 'hover:bg-surface/70')}
                >
                  <span className="line-clamp-2 text-[0.8125rem] leading-snug text-ink">{runTitle(run)}</span>
                  <span className="flex items-center gap-1.5 text-[0.6875rem] text-ink-subtle">
                    <span className={cn('h-1.5 w-1.5 rounded-full', st.dot)} aria-hidden />
                    {st.text} · {formatTime(run.createdAt)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
