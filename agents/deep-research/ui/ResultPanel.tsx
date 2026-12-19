import {
  type AgentApi,
  type AgentManifest,
  Badge,
  Button,
  Card,
  CardBody,
  ErrorNote,
  RunProgress,
  RunQuestions,
  type RunReplyPayload,
  RunStatusBadge,
  type RunView,
} from '@office/office-ui';
import { Markdown } from './Markdown';
import { createRedactor } from '../src/redact';
import { isActive, isNeedsInput, reportWarning } from './state';

function DownloadLink({ href, filename, label }: { href: string; filename: string; label: string }) {
  return (
    <a
      href={href}
      download={filename}
      className="inline-flex items-center gap-2 rounded-full bg-surface px-4 py-2 text-sm font-medium text-ink shadow-pill transition-colors hover:bg-office-panel"
    >
      {label}
    </a>
  );
}

/**
 * Карточка прогона:
 * - «Новый запуск» стоит первой строкой в обычном потоке документа (ничего не перекрывает);
 * - при `needs_input` выводит карточку вопросов Секретаря (`RunQuestions`) и кнопку «Продолжить с тем, что есть»;
 * - при `done` выводит отчёт из Markdown (заголовок, короткий ответ, разделы, диаграммы) и ссылки на PDF и .md.
 */
export function ResultPanel({
  run,
  api,
  replying,
  onReply,
  onNewRun,
}: {
  run: RunView;
  manifest?: AgentManifest;
  api: AgentApi;
  replying?: boolean;
  onReply?: (payload: RunReplyPayload) => void;
  onNewRun?: () => void;
}) {
  const active = isActive(run);
  const needsInput = isNeedsInput(run);
  const output = run.output ?? {};
  const pdfFile = typeof output.reportPdf === 'string' ? output.reportPdf : null;
  const mdFile = typeof output.reportMd === 'string' ? output.reportMd : null;
  const markdown = typeof output.markdown === 'string' ? output.markdown : '';
  const warning = reportWarning(run);
  const topic = run.input?.topic;
  const legacyTitle = warning && !output.reportStatus && typeof output.title === 'string' &&
    output.title.endsWith('…') && typeof topic === 'string' && topic.trim()
    ? createRedactor([]).text(topic.trim())
    : undefined;
  const summary = typeof output.summary === 'string' ? output.summary : '';

  return (
    <Card className="animate-rise-in">
      <CardBody className="flex flex-col gap-8 p-8">
        {!active && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              {onNewRun && (
                <Button variant="pill" onClick={onNewRun}>
                  Новый запуск
                </Button>
              )}
              {warning && <Badge tone="attention">{warning}</Badge>}
              {needsInput && <RunStatusBadge status={run.status} />}
            </div>
            {run.status === 'done' && (pdfFile || mdFile) && (
              <div className="flex flex-wrap items-center gap-2.5">
                {pdfFile && <DownloadLink href={api.fileUrl(run.id, pdfFile)} filename={pdfFile} label="Скачать PDF" />}
                {mdFile && <DownloadLink href={api.fileUrl(run.id, mdFile)} filename={mdFile} label="Скачать .md" />}
              </div>
            )}
          </div>
        )}

        {active || needsInput || run.status === 'failed' ? <RunProgress run={run} /> : null}

        {needsInput && (
          <RunQuestions
            key={run.updatedAt}
            questions={run.questions ?? []}
            prompt={run.questionPrompt}
            busy={replying}
            allowFiles
            onSubmit={(answers, files) => onReply?.({ answers, ...(files ? { files } : {}) })}
            onSkip={() => onReply?.({ answers: {}, skipped: true })}
          />
        )}

        {run.status === 'failed' && <ErrorNote>{run.error ?? 'Прогон завершился ошибкой'}</ErrorNote>}

        {run.status === 'done' &&
          (markdown ? (
            <Markdown source={markdown} titleOverride={legacyTitle} />
          ) : (
            <p className="whitespace-pre-wrap text-[0.9375rem] leading-relaxed text-ink">
              {summary || 'Отчёт сформирован и доступен для скачивания.'}
            </p>
          ))}
      </CardBody>
    </Card>
  );
}
