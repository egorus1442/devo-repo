import {
  AgentApi,
  type AgentManifest,
  Card,
  CardBody,
  cn,
  ErrorNote,
  Eyebrow,
  type FormValues,
  isEmbedded,
  Orb,
  RunHistory,
  type RunView,
  Skeleton,
} from '@office/office-ui';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { InputForm } from './InputForm';
import { ResultPanel } from './ResultPanel';
import { initialState, isActive, screenReducer } from './state';

const POLL_MS = 1000;

/**
 * Экран агента: та же логика, что у `AgentApp` из кита (манифест → форма → прогон → результат + история),
 * но со своей формой (текст + несколько аудио + запись с микрофона) и своим результатом с кнопкой «Скопировать».
 * История — встроенная история прогонов агента (`GET /runs`), отдельной базы нет.
 */
export function App() {
  const api = useMemo(() => new AgentApi(), []);
  const [manifest, setManifest] = useState<AgentManifest | null>(null);
  const [history, setHistory] = useState<RunView[]>([]);
  const [starting, setStarting] = useState(false);
  const [{ run, formKey, error }, dispatch] = useReducer(screenReducer, initialState);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  /** Растёт при сбросе и выборе другого прогона: запоздавший ответ опроса прежнего прогона игнорируется. */
  const generation = useRef(0);

  const refreshHistory = useCallback(() => api.runs().then(setHistory).catch(() => undefined), [api]);

  useEffect(() => {
    api.manifest().then(
      (m) => {
        document.title = m.name;
        setManifest(m);
      },
      (e: Error) => dispatch({ type: 'failed', message: e.message }),
    );
    void refreshHistory();
    return () => clearTimeout(timer.current);
  }, [api, refreshHistory]);

  const poll = useCallback(
    (id: string) => {
      clearTimeout(timer.current);
      const mine = generation.current;
      api.run(id).then(
        (next) => {
          if (mine !== generation.current) return;
          dispatch({ type: 'polled', run: next });
          if (isActive(next)) timer.current = setTimeout(() => poll(id), POLL_MS);
          else void refreshHistory();
        },
        (e: Error) => {
          if (mine === generation.current) dispatch({ type: 'failed', message: e.message });
        },
      );
    },
    [api, refreshHistory],
  );

  const start = async (values: FormValues) => {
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

  const select = (item: RunView) => {
    clearTimeout(timer.current);
    generation.current += 1;
    dispatch({ type: 'selected', run: item });
    if (isActive(item)) poll(item.id);
  };

  const newRun = () => {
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
          <ResultPanel run={run} onNewRun={newRun} />
        ) : (
          <Card>
            <CardBody className="p-8">
              <InputForm key={formKey} busy={starting} onSubmit={start} />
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
