import {
  AgentApi,
  AgentForm,
  type AgentManifest,
  Badge,
  Button,
  Card,
  cn,
  ErrorNote,
  type FormValues,
  initialRunId,
  isEmbedded,
  isTelegramApp,
  Orb,
  type RunReplyPayload,
  type RunView,
  Skeleton,
} from '@office/office-ui';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Chat, type PendingReply } from './Chat';
import { Composer } from './Composer';
import { ChatIcon, DocIcon, PlusIcon } from './icons';
import { DocView } from './ResultPanel';
import { History, Progress } from './Sections';
import {
  answerKey,
  currentQuestion,
  draftFiles,
  initialState,
  isActive,
  isNeedsInput,
  parseChatFeed,
  pickOptions,
  resultFiles,
  runTitle,
  screenReducer,
  stageLabel,
} from './state';
import type { ChatFeed } from './types';

const POLL_MS = 1000;
const HISTORY_POLL_MS = 3000;

/**
 * Экран «Составителя ТЗ»: старт (форма из манифеста) → чат-интервью по `output/chat.json`
 * (опрос GET /runs/:id раз в секунду, ответ POST /runs/:id/reply) → итоговое ТЗ.
 */
export function App() {
  const api = useMemo(() => new AgentApi(), []);
  const [manifest, setManifest] = useState<AgentManifest | null>(null);
  const [history, setHistory] = useState<RunView[]>([]);
  const [loaded, setLoaded] = useState<{ runId: string; feed: ChatFeed } | null>(null);
  const [pending, setPending] = useState<PendingReply | null>(null);
  const [starting, setStarting] = useState(false);
  const [replying, setReplying] = useState(false);
  const [{ run, formKey, error }, dispatch] = useReducer(screenReducer, initialState);
  // Лента привязана к прогону: после переключения прежняя не мелькает, пока грузится новая.
  const feed = loaded && loaded.runId === run?.id ? loaded.feed : null;
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const autoAttached = useRef(false);
  const currentRunRef = useRef<RunView | null>(null);
  currentRunRef.current = run;
  const feedRef = useRef<ChatFeed | null>(null);
  feedRef.current = feed;
  /** Растёт при сбросе и выборе другого прогона: запоздавший ответ опроса прежнего прогона игнорируется. */
  const generation = useRef(0);

  const poll = useCallback(
    (id: string) => {
      clearTimeout(timer.current);
      const mine = generation.current;
      api.run(id).then(
        (next) => {
          if (mine !== generation.current) return;
          dispatch({ type: 'polled', run: next });
          if (isActive(next)) timer.current = setTimeout(() => poll(id), POLL_MS);
          else void api.runs().then(setHistory).catch(() => undefined);
        },
        (e: Error) => {
          if (mine === generation.current) dispatch({ type: 'failed', message: e.message });
        },
      );
    },
    [api],
  );

  // chat.json перечитывается при каждом изменении прогона (статус, прогресс, новые вопросы).
  const runId = run?.id;
  const runStamp = run?.updatedAt;
  const runStatus = run?.status;
  useEffect(() => {
    if (!runId) return;
    let cancelled = false;
    const url = new URL(api.fileUrl(runId, 'chat.json'));
    url.searchParams.set('_', String(runStamp ?? Date.now()));
    fetch(url.toString()).then(
      async (res) => {
        if (!res.ok) return;
        const parsed = parseChatFeed(await res.json().catch(() => null));
        if (!cancelled && parsed) setLoaded({ runId, feed: parsed });
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [api, runId, runStamp, runStatus]);

  // Смена прогона: «висящий» ответ прежнего прогона не нужен.
  useEffect(() => {
    setPending(null);
  }, [runId]);

  const refreshHistory = useCallback(
    () =>
      api
        .runs()
        .then((items) => {
          setHistory(items);
          if (!autoAttached.current) {
            autoAttached.current = true;
            const requested = initialRunId();
            const linked = requested ? items.find((r) => r.id === requested) : undefined;
            if (linked) {
              dispatch({ type: 'selected', run: linked });
              if (isActive(linked) || isNeedsInput(linked)) poll(linked.id);
            }
            return;
          }
          const current = currentRunRef.current;
          if (current && isNeedsInput(current)) {
            const updated = items.find((r) => r.id === current.id);
            if (updated && !isNeedsInput(updated)) poll(current.id);
          }
        })
        .catch(() => undefined),
    [api, poll],
  );

  useEffect(() => {
    api.manifest().then(
      (m) => {
        document.title = m.name;
        setManifest(m);
      },
      (e: Error) => dispatch({ type: 'failed', message: e.message }),
    );
    void refreshHistory();
    const historyTimer = setInterval(() => void refreshHistory(), HISTORY_POLL_MS);
    return () => {
      clearTimeout(timer.current);
      clearInterval(historyTimer);
    };
  }, [api, refreshHistory]);

  const start = async (values: FormValues) => {
    autoAttached.current = true;
    dispatch({ type: 'started' });
    setStarting(true);
    try {
      poll(await api.createRun(values));
    } catch (e) {
      dispatch({ type: 'failed', message: (e as Error).message });
    } finally {
      setStarting(false);
    }
  };

  const reply = async (payload: RunReplyPayload, shown: string) => {
    if (!run) return;
    setReplying(true);
    setPending({ text: shown, baseCount: feedRef.current?.messages.length ?? 0 });
    try {
      await api.replyRun(run.id, payload);
      poll(run.id);
    } catch (e) {
      setPending(null);
      dispatch({ type: 'failed', message: (e as Error).message });
    } finally {
      setReplying(false);
    }
  };

  const select = (item: RunView) => {
    autoAttached.current = true;
    clearTimeout(timer.current);
    generation.current += 1;
    dispatch({ type: 'selected', run: item });
    if (isActive(item) || isNeedsInput(item)) poll(item.id);
  };

  const newRun = () => {
    autoAttached.current = true;
    clearTimeout(timer.current);
    generation.current += 1;
    dispatch({ type: 'reset' });
    if (!isEmbedded()) window.scrollTo({ top: 0 });
  };

  if (!manifest) {
    return (
      <main className="mx-auto max-w-3xl px-6 py-16">
        {error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-40 w-full" />}
      </main>
    );
  }

  const embedded = isEmbedded();
  const telegram = isTelegramApp();

  const workspace = run ? (
    <Workspace
      key={run.id}
      run={run}
      feed={feed}
      api={api}
      slug={manifest.slug}
      pending={pending}
      replying={replying}
      onReply={(p, s) => void reply(p, s)}
      heightClass={telegram ? 'h-[calc(100dvh-1.5rem)]' : embedded ? 'h-[44rem]' : 'h-[min(48rem,calc(100vh-9rem))] min-h-[32rem]'}
    />
  ) : (
    <StartCard manifest={manifest} formKey={formKey} busy={starting} onSubmit={start} />
  );

  // В Telegram запуск и история живут в чате бота, Mini App показывает прогон.
  if (telegram) {
    return (
      <main className="p-3">
        <ErrorNote>{error}</ErrorNote>
        {run ? (
          workspace
        ) : autoAttached.current ? (
          <p className="px-2 py-10 text-center text-[0.9375rem] text-ink-muted">Прогон не найден. Откройте его кнопкой из чата с ботом.</p>
        ) : (
          <Skeleton className="h-40 w-full" />
        )}
      </main>
    );
  }

  return (
    <main className={cn('flex flex-col gap-6', embedded ? 'pb-2 pt-1' : 'mx-auto max-w-6xl px-6 py-10')}>
      {!embedded && (
        <header className="flex items-center gap-4">
          <Orb seed={manifest.slug} busy={isActive(run)} className="h-10 w-10" />
          <div className="min-w-0">
            <h1 className="text-title text-ink">{manifest.name}</h1>
            <p className="truncate text-sm text-ink-muted">Интервью → открытые вопросы → черновик → итоговое ТЗ</p>
          </div>
        </header>
      )}
      <ErrorNote>{error}</ErrorNote>
      <div className="grid items-start gap-5 md:grid-cols-[minmax(0,1fr)_15rem] xl:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="min-w-0">{workspace}</div>
        <aside className="flex flex-col gap-4">
          {run && (
            <Button className="w-full" onClick={newRun}>
              <PlusIcon /> Новое ТЗ
            </Button>
          )}
          {run && <Progress feed={feed} run={run} />}
          <History runs={history} activeId={run?.id} onSelect={select} />
        </aside>
      </div>
    </main>
  );
}

const START_STEPS = [
  ['Интервью', 'Вопросы по одному: проблема, сценарии, границы, данные, метрики и приёмка.'],
  ['Открытые вопросы', 'Возвращаемся к тому, что осталось неясным, прежде чем писать ТЗ.'],
  ['Черновик и правки', 'Черновик в PDF, DOCX и Markdown; правки словами или файлом.'],
] as const;

function StartCard({ manifest, formKey, busy, onSubmit }: { manifest: AgentManifest; formKey: number; busy: boolean; onSubmit: (v: FormValues) => void }) {
  return (
    <Card tone="white" className="overflow-hidden">
      <div className="flex flex-col gap-2 border-b border-line bg-surface-muted/60 px-6 py-6 sm:px-8">
        <h2 className="text-title text-ink">Новое техническое задание</h2>
        <p className="max-w-2xl text-sm leading-relaxed text-ink-muted">{manifest.description}</p>
        <ol className="mt-3 grid gap-3 sm:grid-cols-3">
          {START_STEPS.map(([title, text], i) => (
            <li key={title} className="flex gap-3 rounded-control bg-surface p-3 shadow-pill">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-office-ink text-xs font-semibold text-white">{i + 1}</span>
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-medium text-ink">{title}</span>
                <span className="text-xs leading-snug text-ink-muted">{text}</span>
              </span>
            </li>
          ))}
        </ol>
      </div>
      <div className="px-6 py-6 sm:px-8">
        <AgentForm key={formKey} manifest={manifest} busy={busy} submitLabel="Начать интервью" onSubmit={onSubmit} />
      </div>
    </Card>
  );
}

function Workspace({
  run,
  feed,
  api,
  slug,
  pending,
  replying,
  onReply,
  heightClass,
}: {
  run: RunView;
  feed: ChatFeed | null;
  api: AgentApi;
  slug: string;
  pending: PendingReply | null;
  replying: boolean;
  onReply: (payload: RunReplyPayload, shown: string) => void;
  heightClass: string;
}) {
  const finished = run.status === 'done' || run.status === 'failed';
  const output = run.output ?? {};
  const finalMarkdown = typeof output.markdown === 'string' ? output.markdown : '';
  const markdown = (finished && finalMarkdown) || feed?.draftMarkdown || '';
  const [tab, setTab] = useState<'chat' | 'doc'>(finished && markdown ? 'doc' : 'chat');
  const label = stageLabel(feed, run);
  const waiting = isNeedsInput(run);
  const review = feed?.stage === 'review';

  useEffect(() => {
    if (run.status === 'done' && markdown) setTab('doc');
  }, [run.status, markdown]);

  const confirmed = output.status === 'Подтверждено';
  const finalVersion = typeof output.version === 'string' || typeof output.version === 'number' ? String(output.version) : '';
  const docTitle = finished && finalMarkdown ? `${confirmed ? 'Итоговое ТЗ' : 'Черновик'}${finalVersion ? ` · версия ${finalVersion}` : ''}` : `Черновик · версия v${feed?.draftVersion ?? ''}`;
  const docFiles = finished ? resultFiles(run) : draftFiles(run.files, feed?.draftVersion ?? 0);
  const docNote = finished
    ? confirmed
      ? 'Документ подтверждён и готов для разработчика.'
      : 'Документ не подтверждён: отправьте его заказчику или начните новый запуск с этим файлом.'
    : 'Пока черновик: правки можно написать в диалоге.';

  return (
    <Card tone="white" className={cn('flex flex-col overflow-hidden', heightClass)}>
      <div className="flex items-center gap-3 border-b border-line px-4 py-3 sm:px-6">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="truncate text-sm font-semibold text-ink" title={runTitle(run)}>
            {runTitle(run)}
          </p>
          <Badge tone={label.tone} className="self-start">
            {label.text}
          </Badge>
        </div>
        <div className="flex shrink-0 rounded-full bg-surface-muted p-1" role="tablist">
          {(
            [
              ['chat', 'Диалог', <ChatIcon key="i" className="h-3.5 w-3.5" />],
              ['doc', 'Документ', <DocIcon key="i" className="h-3.5 w-3.5" />],
            ] as const
          ).map(([id, text, icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              disabled={id === 'doc' && !markdown}
              onClick={() => setTab(id)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[0.8125rem] font-medium transition disabled:opacity-40',
                tab === id ? 'bg-surface text-ink shadow-pill' : 'text-ink-muted hover:text-ink',
              )}
            >
              {icon}
              <span className="hidden sm:inline">{text}</span>
            </button>
          ))}
        </div>
      </div>

      {tab === 'doc' && markdown ? (
        <DocView run={run} api={api} markdown={markdown} title={docTitle} tone={finished && confirmed ? 'passed' : 'attention'} files={docFiles} note={docNote} />
      ) : (
        <>
          {run.status === 'failed' && (
            <div className="px-4 pt-4 sm:px-6">
              <ErrorNote>{run.error ?? 'Прогон завершился ошибкой. Начните новый запуск.'}</ErrorNote>
            </div>
          )}
          <Chat run={run} feed={feed} pending={pending} replying={replying} api={api} slug={slug} onOpenDraft={() => setTab('doc')} />
          {!finished && (
            <Composer
              options={pickOptions(run, feed)}
              placeholder={currentQuestion(run)?.placeholder}
              answerKey={answerKey(run)}
              waiting={waiting}
              busy={replying}
              skipLabel={review ? 'Завершить, оставив черновик' : undefined}
              onReply={onReply}
            />
          )}
        </>
      )}
    </Card>
  );
}
