import { Download } from 'lucide-react';
import { Card, Eyebrow } from '../components/Card.js';
import { ErrorNote } from '../components/Feedback.js';
import type { AgentApi } from '../api.js';
import type { AgentManifest, RunView } from '../types.js';

function isRowArray(value: unknown): value is Array<Record<string, unknown>> {
  return Array.isArray(value) && value.length > 0 && value.every((r) => r && typeof r === 'object' && !Array.isArray(r));
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value);
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function Table({ rows }: { rows: Array<Record<string, unknown>> }) {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return (
    <div className="overflow-x-auto rounded-card bg-surface shadow-pill">
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} className="px-5 py-3 text-eyebrow uppercase text-ink-subtle">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-t border-line">
              {columns.map((c) => (
                <td key={c} className={typeof row[c] === 'number' ? 'px-5 py-3 text-right tabular-nums' : 'px-5 py-3'}>
                  {formatCell(row[c])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Результат прогона: текст, таблицы и файлы на скачивание. Порядок и заголовки — из `manifest.output`. */
export function ResultView({ run, manifest, api }: { run: RunView; manifest?: AgentManifest | null; api: AgentApi }) {
  if (run.status === 'failed') return <ErrorNote>{run.error ?? 'Прогон завершился ошибкой'}</ErrorNote>;
  const output = run.output ?? {};
  const schema = manifest?.output.properties ?? {};
  const keys = [...new Set([...Object.keys(schema), ...Object.keys(output)])].filter((k) => output[k] !== undefined);
  if (keys.length === 0) return <p className="text-sm text-ink-muted">Агент не вернул данных.</p>;

  return (
    <div className="flex flex-col gap-6">
      {keys.map((key) => {
        const value = output[key];
        const title = schema[key]?.title ?? key;
        const isFile = schema[key]?.format === 'file' && typeof value === 'string';
        return (
          <section key={key} className="flex flex-col gap-3">
            <Eyebrow>{title}</Eyebrow>
            {isFile ? (
              <a
                href={api.fileUrl(run.id, value)}
                download={value}
                className="inline-flex w-fit items-center gap-2.5 rounded-full bg-surface py-2.5 pl-5 pr-6 text-sm font-medium text-ink shadow-pill transition-colors hover:bg-office-panel"
              >
                <Download className="h-4 w-4" aria-hidden />
                {value}
              </a>
            ) : isRowArray(value) ? (
              <Table rows={value} />
            ) : typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? (
              <p className="whitespace-pre-wrap text-[0.9375rem] leading-relaxed text-ink">
                {typeof value === 'string' ? value : formatCell(value)}
              </p>
            ) : (
              <Card tone="white" className="px-5 py-4">
                <pre className="overflow-auto font-mono text-xs leading-relaxed text-ink-muted">{JSON.stringify(value, null, 2)}</pre>
              </Card>
            )}
          </section>
        );
      })}
    </div>
  );
}
