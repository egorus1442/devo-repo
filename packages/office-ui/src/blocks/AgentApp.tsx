import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentApi } from '../api.js';
import { Button } from '../components/Button.js';
import { Card, CardBody, Eyebrow } from '../components/Card.js';
import { ErrorNote, Skeleton } from '../components/Feedback.js';
import { Orb } from '../components/Orb.js';
import { cn } from '../lib/cn.js';
import { isEmbedded } from '../lib/embed.js';
import type { AgentManifest, FormValues, RunReplyPayload, RunView } from '../types.js';
import { AgentForm } from './AgentForm.js';
import { ResultView } from './ResultView.js';
import { RunHistory } from './RunHistory.js';
import { RunProgress } from './RunProgress.js';
import { RunQuestions } from './RunQuestions.js';

const POLL_MS = 1000;
const HISTORY_POLL_MS = 3000;

/** Всё вместе: манифест → форма → запуск → прогресс / уточняющие вопросы → результат + история прогонов. */
export function AgentApp({ apiBase }: { apiBase?: string }) {
  const api = useMemo(() => new AgentApi(apiBase), [apiBase]);
  const [manifest, setManifest] = useState<AgentManifest | null>(null);
  const [run, setRun] = useState<RunView | null>(null);
  const [history, setHistory] = useState<RunView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [replying, setReplying] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const autoAttached = useRef(false);
  const currentRunRef = useRef<RunView | null>(null);
  currentRunRef.current = run;

  const poll = useCallback(
    (id: string) => {
      clearTimeout(timer.current);
      api.run(id).then(
        (next) => {
          setRun(next);
          if (next.status === 'queued' || next.status === 'running') {
            timer.current = setTimeout(() => poll(id), POLL_MS);
          } else {
            void api.runs().then(setHistory).catch(() => undefined);
          }
        },
        (e: Error) => setError(e.message),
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
            const activeItem = items.find(
              (r) => r.status === 'queued' || r.status === 'running' || r.status === 'needs_input',
            );
            if (activeItem) poll(activeItem.id);
            return;
          }
          const current = currentRunRef.current;
          if (current?.status === 'needs_input') {
            const updated = items.find((r) => r.id === current.id);
            if (updated && updated.status !== 'needs_input') poll(current.id);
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
      (e: Error) => setError(e.message),
    );
    void refreshHistory();
    const historyInterval = setInterval(() => void refreshHistory(), HISTORY_POLL_MS);
    return () => {
      clearTimeout(timer.current);
      clearInterval(historyInterval);
    };
  }, [api, refreshHistory]);

  const start = async (values: FormValues) => {
    autoAttached.current = true;
    setError(null);
    setStarting(true);
    try {
      const id = await api.createRun(values);
      poll(id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  };

  const reply = async (payload: RunReplyPayload) => {
    if (!run) return;
    setError(null);
    setReplying(true);
    try {
      await api.replyRun(run.id, payload);
      poll(run.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReplying(false);
    }
  };

  const select = (item: RunView) => {
    autoAttached.current = true;
    setError(null);
    clearTimeout(timer.current);
    setRun(item);
    if (item.status === 'queued' || item.status === 'running' || item.status === 'needs_input') {
      poll(item.id);
    }
  };

  const reset = () => {
    autoAttached.current = true;
    clearTimeout(timer.current);
    setRun(null);
  };

  if (!manifest) {
    return (
      <main className="mx-auto max-w-3xl px-6 py-16">
        {error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-40 w-full" />}
      </main>
    );
  }

  const active = run?.status === 'queued' || run?.status === 'running';
  const needsInput = run?.status === 'needs_input';
  const embedded = isEmbedded();

  return (
    <main className={cn('grid gap-10 lg:grid-cols-[1fr_16rem]', embedded ? 'pb-2 pt-1' : 'mx-auto max-w-5xl px-6 py-14')}>
      <div className="flex min-w-0 flex-col gap-8">
        {/* Во фрейме офиса шарик, название и описание уже показаны над окном. */}
        {!embedded && (
          <header className="flex flex-col gap-5">
            <Orb seed={manifest.slug} busy={active} className="h-12 w-12" />
            <h1 className="text-display text-ink">{manifest.name}</h1>
            {manifest.description && <p className="max-w-xl text-base leading-relaxed text-ink-muted">{manifest.description}</p>}
          </header>
        )}

        <ErrorNote>{error}</ErrorNote>

        {run ? (
          <Card className="animate-rise-in">
            <CardBody className="flex flex-col gap-8 p-8">
              {active || needsInput || run.status === 'failed' ? <RunProgress run={run} /> : null}
              {needsInput && (
                <RunQuestions
                  key={run.updatedAt}
                  questions={run.questions ?? []}
                  prompt={run.questionPrompt}
                  busy={replying}
                  onSubmit={(answers) => void reply({ answers })}
                  onSkip={() => void reply({ answers: {}, skipped: true })}
                />
              )}
              {!active && !needsInput && <ResultView run={run} manifest={manifest} api={api} />}
              {!active && (
                <div>
                  <Button variant="pill" onClick={reset}>
                    Новый запуск
                  </Button>
                </div>
              )}
            </CardBody>
          </Card>
        ) : (
          <Card>
            <CardBody className="p-8">
              <AgentForm manifest={manifest} busy={starting} onSubmit={start} />
            </CardBody>
          </Card>
        )}
      </div>

      <aside className="flex flex-col gap-3">
        <Eyebrow className="px-4">История</Eyebrow>
        <RunHistory runs={history} activeId={run?.id} onSelect={select} />
      </aside>
    </main>
  );
}
