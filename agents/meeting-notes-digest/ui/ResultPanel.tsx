import { Button, Card, CardBody, ErrorNote, Eyebrow, RunProgress, type RunView } from '@office/office-ui';
import { useEffect, useRef, useState } from 'react';
import { browserClipboard, copyText, isActive, splitResult } from './state';

type CopyState = 'idle' | 'copied' | 'failed';

function text(run: RunView, key: string): string {
  const value = run.output?.[key];
  return typeof value === 'string' ? value : '';
}

/** Кнопка «Скопировать» кладёт в буфер ровно тот текст, который показан в результате. */
function CopyButton({ value }: { value: string }) {
  const [state, setState] = useState<CopyState>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    setState((await copyText(value, browserClipboard())) ? 'copied' : 'failed');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 2500);
  };

  return (
    <div className="flex items-center gap-3">
      <Button type="button" variant="ink" onClick={() => void copy()}>
        Скопировать
      </Button>
      <span role="status" className="text-sm text-ink-muted">
        {state === 'copied' && 'Скопировано'}
        {state === 'failed' && 'Не удалось скопировать: выделите текст и скопируйте вручную'}
      </span>
    </div>
  );
}

/**
 * Карточка прогона. Пока он идёт — прогресс; если упал — прогресс и текст ошибки (понятная причина, а не пустой результат);
 * когда готов — четыре блока результата, рядом «Скопировать» и «Новый запуск», ниже замечания и расшифровка аудио.
 */
export function ResultPanel({ run, onNewRun }: { run: RunView; onNewRun: () => void }) {
  const active = isActive(run);
  const result = run.status === 'done' ? text(run, 'result') : '';
  const notice = run.status === 'done' ? text(run, 'notice') : '';
  const transcript = run.status === 'done' ? text(run, 'transcript') : '';

  return (
    <Card className="animate-rise-in">
      <CardBody className="flex flex-col gap-8 p-8">
        {!active && (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            {result && <CopyButton value={result} />}
            <Button variant="pill" onClick={onNewRun}>
              Новый запуск
            </Button>
          </div>
        )}
        {(active || run.status === 'failed') && <RunProgress run={run} />}
        {run.status === 'failed' && <ErrorNote>{run.error ?? 'Прогон завершился ошибкой'}</ErrorNote>}
        {result && (
          <div className="flex flex-col gap-6" data-testid="result">
            {splitResult(result).map((block) => (
              <section key={block.title} className="flex flex-col gap-2">
                <Eyebrow>{block.title}</Eyebrow>
                <p className="whitespace-pre-wrap text-[0.9375rem] leading-relaxed text-ink">{block.body}</p>
              </section>
            ))}
          </div>
        )}
        {notice && (
          <section className="flex flex-col gap-2">
            <Eyebrow>Замечания</Eyebrow>
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink-muted">{notice}</p>
          </section>
        )}
        {transcript && (
          <details className="flex flex-col gap-2">
            <summary className="cursor-pointer text-sm text-ink-muted hover:text-ink">Расшифровка аудио</summary>
            <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-ink-muted">{transcript}</p>
          </details>
        )}
        {run.status === 'done' && !result && <p className="text-sm text-ink-muted">Агент не вернул результата.</p>}
      </CardBody>
    </Card>
  );
}
