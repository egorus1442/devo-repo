import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentApi } from '../api.js';
import { Button } from '../components/Button.js';
import { Card, CardBody, Eyebrow } from '../components/Card.js';
import { ErrorNote, Skeleton } from '../components/Feedback.js';
import { Orb } from '../components/Orb.js';
import { cn } from '../lib/cn.js';
import { isEmbedded } from '../lib/embed.js';
import type { AgentManifest, FormValues, RunView } from '../types.js';
import { AgentForm } from './AgentForm.js';
import { ResultView } from './ResultView.js';
import { RunHistory } from './RunHistory.js';
import { RunProgress } from './RunProgress.js';

const POLL_MS = 1000;

/** Всё вместе: манифест → форма → запуск → прогресс → результат + история прогонов. */
export function AgentApp({ apiBase }: { apiBase?: string }) {
  const api = useMemo(() => new AgentApi(apiBase), [apiBase]);
  const [manifest, setManifest] = useState<AgentManifest | null>(null);
  const [run, setRun] = useState<RunView | null>(null);
  const [history, setHistory] = useState<RunView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const refreshHistory = useCallback(() => api.runs().then(setHistory).catch(() => undefined), [api]);

  useEffect(() => {
    api.manifest().then(
      (m) => {
        document.title = m.name;
        setManifest(m);
      },
      (e: Error) => setError(e.message),
    );
    void refreshHistory();
    return () => clearTimeout(timer.current);
  }, [api, refreshHistory]);

  const poll = useCallback(
    (id: string) => {
      clearTimeout(timer.current);
      api.run(id).then(
        (next) => {
          setRun(next);
          if (next.status === 'queued' || next.status === 'running') timer.current = setTimeout(() => poll(id), POLL_MS);
          else void refreshHistory();
        },
        (e: Error) => setError(e.message),
      );
    },
    [api, refreshHistory],
  );

  const start = async (values: FormValues) => {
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

  const select = (item: RunView) => {
    setError(null);
    clearTimeout(timer.current);
    setRun(item);
    if (item.status === 'queued' || item.status === 'running') poll(item.id);
  };

  const reset = () => {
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
              {active || run.status === 'failed' ? <RunProgress run={run} /> : null}
              {!active && <ResultView run={run} manifest={manifest} api={api} />}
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
