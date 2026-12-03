import { type AgentApi, type AgentManifest, Button, Card, CardBody, ResultView, RunProgress, type RunView } from '@office/office-ui';
import { isActive } from './state';

/**
 * Карточка прогона. Кнопка «Новый запуск» стоит первой строкой, в обычном потоке документа:
 * она ничего не перекрывает, а ссылки на docx и pdf остаются ниже без изменений.
 * Пока прогон идёт, кнопки нет: сброс посреди прогона только прервал бы наблюдение за ним.
 */
export function ResultPanel({ run, manifest, api, onNewRun }: { run: RunView; manifest: AgentManifest; api: AgentApi; onNewRun: () => void }) {
  const active = isActive(run);
  return (
    <Card className="animate-rise-in">
      <CardBody className="flex flex-col gap-8 p-8">
        {!active && (
          <div>
            <Button variant="pill" onClick={onNewRun}>
              Новый запуск
            </Button>
          </div>
        )}
        {active || run.status === 'failed' ? <RunProgress run={run} /> : null}
        {!active && <ResultView run={run} manifest={manifest} api={api} />}
      </CardBody>
    </Card>
  );
}
