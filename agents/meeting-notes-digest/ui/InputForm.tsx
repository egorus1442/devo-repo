import { Button, Field, type FormValues, Textarea } from '@office/office-ui';
import { useRef, useState } from 'react';
import { Recorder } from './Recorder';
import { buildRunValues, hasInput, isAllowedAudio, MAX_AUDIO_FILES } from './state';

const ACCEPT = '.m4a,.mp3,.wav,.ogg,audio/*';

function sizeLabel(file: File): string {
  const mb = file.size / 1024 / 1024;
  return mb >= 1 ? `${mb.toFixed(1)} МБ` : `${Math.max(1, Math.round(file.size / 1024))} КБ`;
}

/**
 * Один экран ввода: текст, загруженные аудиофайлы и запись с микрофона. Всё это можно сочетать:
 * по кнопке уходит один запуск (`text` + `audio1…audioN`) и приходит один общий результат.
 */
export function InputForm({ busy, onSubmit }: { busy?: boolean; onSubmit: (values: FormValues) => void }) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  /** Номер записи растёт всегда: после удаления «recording-1» новая запись не получит занятое имя. */
  const recordings = useRef(0);

  const add = (incoming: File[]) => {
    const accepted = incoming.filter(isAllowedAudio);
    const problems: string[] = [];
    const rejected = incoming.length - accepted.length;
    if (rejected > 0) problems.push(`Не подошли файлы (${rejected}): нужны m4a, mp3, wav или ogg.`);
    const room = MAX_AUDIO_FILES - files.length;
    if (accepted.length > room) problems.push(`За один запуск можно добавить не больше ${MAX_AUDIO_FILES} записей.`);
    setNotice(problems.length > 0 ? problems.join(' ') : null);
    if (accepted.length > 0) setFiles((prev) => [...prev, ...accepted.slice(0, Math.max(0, MAX_AUDIO_FILES - prev.length))]);
  };

  const remove = (index: number) => {
    setNotice(null);
    setFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (hasInput(text, files)) onSubmit(buildRunValues(text, files));
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-6">
      <Field label="Текст заметки" hint="Мысли после совещания: можно набрать текст, загрузить записи, записать голос — или всё вместе.">
        {(id) => (
          <Textarea
            id={id}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="О чём говорили, что решили, что нужно сделать…"
            className="min-h-[10rem]"
          />
        )}
      </Field>

      <div className="flex flex-col gap-3">
        <span className="text-sm font-medium tracking-tight text-ink">Аудио</span>
        <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
          <div>
            <input
              ref={picker}
              type="file"
              multiple
              accept={ACCEPT}
              className="sr-only"
              aria-label="Выбрать аудиофайлы"
              onChange={(e) => {
                add([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
            <Button type="button" variant="pill" size="sm" disabled={files.length >= MAX_AUDIO_FILES} onClick={() => picker.current?.click()}>
              Выбрать файлы
            </Button>
          </div>
          <Recorder disabled={files.length >= MAX_AUDIO_FILES} nextIndex={recordings.current + 1}
            onRecorded={(file) => {
              recordings.current += 1;
              add([file]);
            }}
          />
        </div>
        <p className="text-xs leading-relaxed text-ink-muted">Форматы m4a, mp3, wav, ogg; суммарно до 20 минут записи.</p>
        {notice && <p className="text-xs text-status-failed">{notice}</p>}
        {files.length > 0 && (
          <ul className="flex flex-col gap-1.5">
            {files.map((file, index) => (
              <li key={`${file.name}-${index}`} className="flex w-fit max-w-full items-center gap-2 rounded-full bg-office-panel py-1.5 pl-4 pr-2 text-sm text-ink">
                <span className="truncate">{file.name}</span>
                <span className="shrink-0 text-xs text-ink-muted">{sizeLabel(file)}</span>
                <button
                  type="button"
                  aria-label={`Убрать «${file.name}»`}
                  onClick={() => remove(index)}
                  className="shrink-0 rounded-full px-2 py-0.5 text-ink-muted hover:bg-surface-sunken hover:text-ink"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <Button type="submit" size="lg" loading={busy} disabled={!hasInput(text, files)}>
          Сделать сообщение
        </Button>
      </div>
    </form>
  );
}
