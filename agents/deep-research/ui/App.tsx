import {
  AgentApi,
  AgentForm,
  type AgentManifest,
  Card,
  CardBody,
  cn,
  ErrorNote,
  Eyebrow,
  type FormValues,
  initialRunId,
  isEmbedded,
  isTelegramApp,
  Orb,
  Badge,
  RunHistory,
  type RunReplyPayload,
  type RunView,
  Skeleton,
} from '@office/office-ui';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { ResultPanel } from './ResultPanel';
import { initialState, isActive, isNeedsInput, reportWarning, screenReducer } from './state';

const POLL_MS = 1000;
const HISTORY_POLL_MS = 3000;

/**
 * Экран агента: манифест → форма с поддержкой вложений → прогон →
 * карточка уточнений Секретаря (`needs_input`) → чистый структурированный отчёт и просмотрщик PDF.
 */
export function App() {
  const api = useMemo(() => new AgentApi(), []);
  const [manifest, setManifest] = useState<AgentManifest | null>(null);
  const [history, setHistory] = useState<RunView[]>([]);
  const [starting, setStarting] = useState(false);
  const [replying, setReplying] = useState(false);
  const [{ run, formKey, error }, dispatch] = useReducer(screenReducer, initialState);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const autoAttached = useRef(false);
  const currentRunRef = useRef<RunView | null>(null);
  currentRunRef.current = run;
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
              return;
            }
            const live = items.find((r) => isActive(r) || isNeedsInput(r));
            if (live) poll(live.id);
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

  const reply = async (payload: RunReplyPayload) => {
    if (!run) return;
    setReplying(true);
    try {
      await api.replyRun(run.id, payload);
      poll(run.id);
    } catch (e) {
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
    // Вне фрейма офиса страница могла быть прокручена вниз — возвращаем к пустой форме.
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

  // В Telegram запуск и история живут в чате бота, а Mini App только показывает отчёт.
  if (isTelegramApp()) {
    return (
      <main className="px-3 pb-6 pt-3">
        <ErrorNote>{error}</ErrorNote>
        {run ? (
          <ResultPanel run={run} manifest={manifest} api={api} replying={replying} onReply={reply} />
        ) : autoAttached.current ? (
          <p className="px-2 py-10 text-center text-[0.9375rem] text-ink-muted">Отчёт не найден. Откройте его кнопкой из чата с ботом.</p>
        ) : (
          <Skeleton className="h-40 w-full" />
        )}
      </main>
    );
  }

  return (
    <main className={cn('grid gap-10 lg:grid-cols-[1fr_16rem]', embedded ? 'pb-2 pt-1' : 'mx-auto max-w-5xl px-6 py-14')}>
      <div className="flex min-w-0 flex-col gap-8">
        {/* Во фрейме офиса шарик, название и описание уже показаны над окном. */}
        {!embedded && (
          <header className="flex flex-col gap-5">
            <Orb seed={manifest.slug} busy={isActive(run)} className="h-12 w-12" />
            <h1 className="text-display text-ink">{manifest.name}</h1>
            {manifest.description && <p className="max-w-xl text-base leading-relaxed text-ink-muted">{manifest.description}</p>}
          </header>
        )}

        <ErrorNote>{error}</ErrorNote>

        {run ? (
          <ResultPanel
            run={run}
            manifest={manifest}
            api={api}
            replying={replying}
            onReply={reply}
            onNewRun={newRun}
          />
        ) : (
          <Card>
            <CardBody className="p-8">
              <AgentForm key={formKey} manifest={manifest} busy={starting} onSubmit={start} />
            </CardBody>
          </Card>
        )}
      </div>

      <aside className="flex flex-col gap-3">
        <Eyebrow className="px-4">История</Eyebrow>
        <RunHistory
          runs={history}
          activeId={run?.id}
          onSelect={select}
          renderStatus={(item) => {
            const warning = reportWarning(item);
            return warning ? <Badge tone="attention">{warning}</Badge> : null;
          }}
        />
      </aside>
    </main>
  );
}
