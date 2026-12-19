import { type AgentApi, Badge, type RunView } from '@office/office-ui';
import { DownloadIcon } from './icons';
import { Markdown } from './Markdown';
import { fileKind } from './state';

export function DownloadLinks({ run, api, files }: { run: RunView; api: AgentApi; files: string[] }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {files.map((f, i) => (
        <a
          key={f}
          href={api.fileUrl(run.id, f)}
          download={f}
          title={f}
          className={
            i === 0
              ? 'inline-flex items-center gap-1.5 rounded-full bg-office-ink px-3.5 py-1.5 text-[0.8125rem] font-medium text-white hover:bg-office-ink/85'
              : 'inline-flex items-center gap-1.5 rounded-full bg-surface px-3.5 py-1.5 text-[0.8125rem] font-medium text-ink shadow-pill hover:bg-office-panel'
          }
        >
          <DownloadIcon className="h-3.5 w-3.5" />
          {fileKind(f)}
        </a>
      ))}
    </div>
  );
}

/** Документ: шапка с версией и скачиванием, ниже текст ТЗ с собственной прокруткой. */
export function DocView({
  run,
  api,
  markdown,
  title,
  tone,
  files,
  note,
}: {
  run: RunView;
  api: AgentApi;
  markdown: string;
  title: string;
  tone: 'passed' | 'attention';
  files: string[];
  note?: string;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-surface-muted/60 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Badge tone={tone} className="self-start">
            {title}
          </Badge>
          {note && <p className="text-xs text-ink-muted">{note}</p>}
        </div>
        {files.length > 0 && <DownloadLinks run={run} api={api} files={files} />}
      </div>
      <div className="[scrollbar-width:thin] min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-10">
        {markdown ? <Markdown source={markdown} /> : <p className="text-sm text-ink-muted">Текст документа появится после первого черновика.</p>}
      </div>
    </div>
  );
}
