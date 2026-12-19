import { cn, type RunReplyPayload } from '@office/office-ui';
import { useEffect, useRef, useState } from 'react';
import { PaperclipIcon, SendIcon } from './icons';
import { answerText, SECONDARY_OPTIONS } from './state';

const LONG_OPTION = 42;

function Options({ options, disabled, onPick }: { options: string[]; disabled: boolean; onPick: (o: string) => void }) {
  const main = options.filter((o) => !SECONDARY_OPTIONS.has(o));
  const extra = options.filter((o) => SECONDARY_OPTIONS.has(o));
  const long = main.some((o) => o.length > LONG_OPTION);
  if (options.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {main.length > 0 && (
        <div className={cn(long ? 'flex flex-col gap-1.5' : 'flex flex-wrap gap-2')}>
          {main.map((opt, i) => (
            <button
              key={opt}
              type="button"
              disabled={disabled}
              onClick={() => onPick(opt)}
              className={cn(
                'bg-surface text-left text-sm text-ink shadow-pill transition hover:-translate-y-px hover:shadow-lift disabled:pointer-events-none disabled:opacity-50',
                long ? 'flex items-start gap-3 rounded-control px-4 py-2.5' : 'rounded-full px-4 py-2 font-medium',
              )}
            >
              {long && <span className="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-sunken text-xs font-semibold tabular-nums text-ink-muted">{i + 1}</span>}
              <span>{opt}</span>
            </button>
          ))}
        </div>
      )}
      {extra.length > 0 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {extra.map((opt) => (
            <button key={opt} type="button" disabled={disabled} onClick={() => onPick(opt)} className="text-[0.8125rem] text-ink-muted underline-offset-4 hover:text-ink hover:underline disabled:opacity-50">
              {opt}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Ввод ответа: варианты, растущее поле, файлы. Enter — отправить, Shift+Enter — новая строка. */
export function Composer({
  options,
  placeholder,
  answerKey,
  waiting,
  busy,
  skipLabel,
  onReply,
}: {
  options: string[];
  placeholder?: string;
  answerKey: string;
  /** Агент ждёт ответа. Иначе поле видно, но заблокировано. */
  waiting: boolean;
  busy: boolean;
  /** Подпись тихой кнопки пропуска; без неё пропуска нет. */
  skipLabel?: string;
  onReply: (payload: RunReplyPayload, shown: string) => void;
}) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const area = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const disabled = !waiting || busy;

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  useEffect(() => {
    if (waiting && !busy) area.current?.focus({ preventScroll: true });
  }, [waiting, busy]);

  const send = (answer: string) => {
    const value = answer.trim();
    if (disabled || (!value && files.length === 0)) return;
    onReply({ answers: { [answerKey]: value }, ...(files.length ? { files } : {}) }, answerText(value, files.map((f) => f.name)));
    setText('');
    setFiles([]);
  };

  return (
    <div className="flex flex-col gap-3 border-t border-line bg-surface-muted/60 px-4 pb-4 pt-3 sm:px-6">
      {waiting && <Options options={options} disabled={busy} onPick={send} />}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {files.map((f, idx) => (
            <span key={`${f.name}-${idx}`} className="inline-flex items-center gap-1 rounded-full bg-surface py-1 pl-3 pr-1 text-xs text-ink shadow-pill">
              <PaperclipIcon className="h-3 w-3 text-ink-muted" />
              <span className="max-w-[14rem] truncate">{f.name}</span>
              <button type="button" aria-label={`Убрать файл ${f.name}`} onClick={() => setFiles((prev) => prev.filter((_, j) => j !== idx))} className="rounded-full px-1.5 text-ink-muted hover:bg-surface-sunken hover:text-ink">
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <form
        className={cn('flex items-end gap-2 rounded-[1.25rem] bg-surface p-1.5 shadow-pill transition focus-within:shadow-lift', disabled && 'opacity-60')}
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
      >
        <button
          type="button"
          disabled={disabled}
          title="Приложить файлы"
          aria-label="Приложить файлы"
          onClick={() => fileInput.current?.click()}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink-muted transition hover:bg-surface-muted hover:text-ink disabled:pointer-events-none"
        >
          <PaperclipIcon className="h-[1.1rem] w-[1.1rem]" />
        </button>
        <textarea
          ref={area}
          rows={1}
          disabled={disabled}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send(text);
            }
          }}
          placeholder={waiting ? (placeholder ?? 'Ваш ответ…') : 'Агент готовит следующий шаг…'}
          className="[scrollbar-width:thin] min-h-9 flex-1 resize-none bg-transparent px-1 py-2 text-[0.9375rem] leading-snug text-ink outline-none placeholder:text-ink-subtle"
        />
        <button
          type="submit"
          disabled={disabled || (!text.trim() && files.length === 0)}
          aria-label="Отправить"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-office-ink text-white transition hover:bg-office-ink/85 disabled:bg-surface-sunken disabled:text-ink-subtle"
        >
          <SendIcon className="h-4 w-4" />
        </button>
        <input
          ref={fileInput}
          type="file"
          multiple
          className="sr-only"
          onChange={(e) => {
            const incoming = e.target.files;
            if (incoming?.length) setFiles((prev) => [...prev, ...Array.from(incoming)]);
            e.target.value = '';
          }}
        />
      </form>
      <div className="flex items-center justify-between gap-3 px-1 text-xs text-ink-subtle">
        <span className="hidden sm:inline">Enter — отправить · Shift+Enter — новая строка</span>
        {waiting && skipLabel && (
          <button type="button" disabled={busy} onClick={() => onReply({ answers: {}, skipped: true }, skipLabel)} className="ml-auto hover:text-ink disabled:opacity-50">
            {skipLabel}
          </button>
        )}
      </div>
    </div>
  );
}
