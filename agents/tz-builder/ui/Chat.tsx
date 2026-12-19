import { type AgentApi, cn, Orb, type RunView } from '@office/office-ui';
import { useEffect, useRef } from 'react';
import { DocIcon, DownloadIcon } from './icons';
import { draftFiles, fileKind, isActive, isNeedsInput, sortFiles, visibleFiles } from './state';
import type { ChatFeed, ChatMessage } from './types';

export interface PendingReply {
  text: string;
  /** Сколько сообщений было в ленте на момент отправки. */
  baseCount: number;
}

function AgentBubble({ msg, slug, avatar, children }: { msg: ChatMessage; slug: string; avatar: boolean; children?: React.ReactNode }) {
  const followup = msg.title?.startsWith('Открытый вопрос');
  return (
    <div className="flex max-w-[92%] items-start gap-2.5 self-start sm:max-w-[85%]">
      <div className="w-7 shrink-0">{avatar && <Orb seed={slug} className="h-7 w-7" />}</div>
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-col gap-2 rounded-[1.25rem] rounded-tl-md bg-surface px-4 py-3 text-[0.9375rem] leading-relaxed text-ink shadow-pill">
          {msg.title && (
            <span className={cn('self-start rounded-full px-2.5 py-0.5 text-xs font-medium', followup ? 'bg-status-attention-soft text-status-attention' : 'bg-surface-sunken text-ink-muted')}>
              {msg.title}
            </span>
          )}
          {msg.text && <p className={cn('whitespace-pre-wrap', msg.question && 'text-ink-muted')}>{msg.text}</p>}
          {msg.question && <p className="whitespace-pre-wrap font-medium">{msg.question}</p>}
        </div>
        {children}
      </div>
    </div>
  );
}

function UserBubble({ text, files, pending }: { text: string; files?: string[]; pending?: boolean }) {
  return (
    <div className={cn('flex max-w-[85%] flex-col gap-1 self-end rounded-[1.25rem] rounded-tr-md bg-office-ink px-4 py-2.5 text-[0.9375rem] leading-relaxed text-white', pending && 'opacity-70')}>
      {text && <p className="whitespace-pre-wrap">{text}</p>}
      {files && files.length > 0 && <p className="text-xs text-white/70">📎 {files.join(', ')}</p>}
    </div>
  );
}

function DraftCard({ run, api, msg, latest, onOpen }: { run: RunView; api: AgentApi; msg: ChatMessage; latest: boolean; onOpen: () => void }) {
  const version = msg.draftVersion ?? 0;
  const final = /подтвержд/i.test(msg.text);
  const own = visibleFiles(run.files);
  const files = msg.files?.length ? sortFiles(msg.files.filter((f) => own.includes(f))) : draftFiles(run.files, version);
  return (
    <div className="flex w-full max-w-lg flex-col gap-3 self-center rounded-card bg-surface p-3.5 shadow-pill">
      <div className="flex items-center gap-3">
        <div className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-control', final ? 'bg-status-passed-soft text-status-passed' : 'bg-surface-sunken text-ink')}>
          <DocIcon className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink">
            {final ? 'Итоговое ТЗ' : 'Черновик ТЗ'} · версия {version}
          </p>
          <p className="text-xs text-ink-muted">{latest ? 'Актуальная версия' : 'Предыдущая версия'}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {latest && (
          <button type="button" onClick={onOpen} className="rounded-full bg-office-ink px-3.5 py-1.5 text-[0.8125rem] font-medium text-white hover:bg-office-ink/85">
            Открыть
          </button>
        )}
        {files.map((f) => (
          <a key={f} href={api.fileUrl(run.id, f)} download={f} title={f} className="inline-flex items-center gap-1 rounded-full bg-surface px-3 py-1.5 text-[0.8125rem] font-medium text-ink shadow-pill hover:bg-office-panel">
            <DownloadIcon className="h-3.5 w-3.5" />
            {fileKind(f)}
          </a>
        ))}
      </div>
    </div>
  );
}

/** Лента диалога с собственной прокруткой; новые сообщения прокручиваются вниз. */
export function Chat({
  run,
  feed,
  pending,
  replying,
  api,
  slug,
  onOpenDraft,
}: {
  run: RunView;
  feed: ChatFeed | null;
  pending: PendingReply | null;
  replying: boolean;
  api: AgentApi;
  slug: string;
  onOpenDraft: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const messages = feed?.messages ?? [];
  const showPending = pending !== null && messages.length <= pending.baseCount;
  const thinking = isActive(run) || (replying && !isNeedsInput(run));
  const latestDraft = feed?.draftVersion ?? 0;

  useEffect(() => {
    const el = box.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [messages.length, showPending, thinking]);

  return (
    <div ref={box} className="[scrollbar-width:thin] flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-5 sm:px-6" aria-live="polite">
      {messages.length === 0 && !thinking && <p className="m-auto text-sm text-ink-muted">Диалог появится здесь.</p>}
      {messages.map((m, i) => {
        if (m.role === 'system' && m.draftVersion) {
          const latest = m.draftVersion === latestDraft && !messages.slice(i + 1).some((x) => x.draftVersion === m.draftVersion);
          return <DraftCard key={i} run={run} api={api} msg={m} latest={latest} onOpen={onOpenDraft} />;
        }
        if (m.role === 'system') {
          return (
            <p key={i} className="self-center rounded-full bg-surface-sunken px-3 py-1 text-center text-xs text-ink-muted">
              {m.text}
            </p>
          );
        }
        if (m.role === 'user') return <UserBubble key={i} text={m.text} files={m.files} />;
        return <AgentBubble key={i} msg={m} slug={slug} avatar={messages[i - 1]?.role !== 'agent'} />;
      })}
      {showPending && pending && <UserBubble text={pending.text} pending />}
      {thinking && (
        <div className="flex items-center gap-2.5 self-start">
          <Orb seed={slug} busy className="h-7 w-7" />
          <span className="inline-flex items-center gap-2 rounded-full bg-surface px-4 py-2 text-sm text-ink-muted shadow-pill">
            <span className="flex gap-1" aria-hidden>
              {[0, 1, 2].map((d) => (
                <span key={d} className="h-1.5 w-1.5 animate-pulse rounded-full bg-ink-subtle" style={{ animationDelay: `${d * 180}ms` }} />
              ))}
            </span>
            {run.progress.text || 'Думаю…'}
          </span>
        </div>
      )}
    </div>
  );
}
