import { useRef, useState } from 'react';
import { FileUp, X } from 'lucide-react';
import { Button } from '../components/Button.js';
import { Checkbox, Field, Input, Select, Textarea } from '../components/Field.js';
import { cn } from '../lib/cn.js';
import type { AgentManifest, FormValues, ManifestField } from '../types.js';

function FileDrop({
  id,
  value,
  onChange,
}: {
  id: string;
  value: File | null | undefined;
  onChange: (file: File | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        onChange(e.dataTransfer.files[0] ?? null);
      }}
      className={cn(
        'flex flex-col items-center justify-center gap-2 rounded-panel bg-surface px-6 py-9 text-center shadow-pill transition-colors',
        over && 'bg-office-panel',
      )}
    >
      <input id={id} ref={input} type="file" className="sr-only" onChange={(e) => onChange(e.target.files?.[0] ?? null)} />
      {value ? (
        <div className="flex items-center gap-2 rounded-full bg-office-panel py-1.5 pl-4 pr-2 text-sm text-ink">
          <span className="max-w-[18rem] truncate">{value.name}</span>
          <button type="button" aria-label="Убрать файл" onClick={() => onChange(null)} className="rounded-full p-1 text-ink-muted hover:bg-surface-sunken hover:text-ink">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <>
          <FileUp className="h-5 w-5 text-ink-subtle" aria-hidden />
          <p className="text-sm text-ink-muted">Перетащите файл сюда или</p>
          <Button type="button" variant="pill" size="sm" onClick={() => input.current?.click()}>
            Выбрать файл
          </Button>
        </>
      )}
    </div>
  );
}

function MultiFileDrop({
  id,
  value,
  onChange,
}: {
  id: string;
  value: File[];
  onChange: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  const appendFiles = (incoming: FileList | null | undefined) => {
    if (!incoming || incoming.length === 0) return;
    const existingKeys = new Set(value.map((f) => `${f.name}:${f.size}`));
    const additions = Array.from(incoming).filter((f) => !existingKeys.has(`${f.name}:${f.size}`));
    if (additions.length > 0) onChange([...value, ...additions]);
  };

  const removeAt = (index: number) => {
    onChange(value.filter((_, i) => i !== index));
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        appendFiles(e.dataTransfer.files);
      }}
      className={cn(
        'flex flex-col items-center justify-center gap-3 rounded-panel bg-surface px-6 py-7 text-center shadow-pill transition-colors',
        over && 'bg-office-panel',
      )}
    >
      <input
        id={id}
        ref={input}
        type="file"
        multiple
        className="sr-only"
        onChange={(e) => {
          appendFiles(e.target.files);
          if (input.current) input.current.value = '';
        }}
      />
      {value.length > 0 ? (
        <div className="flex w-full flex-col items-center gap-3">
          <div className="flex flex-wrap justify-center gap-2">
            {value.map((file, idx) => (
              <div key={`${file.name}-${idx}`} className="flex items-center gap-2 rounded-full bg-office-panel py-1.5 pl-4 pr-2 text-sm text-ink">
                <span className="max-w-[16rem] truncate">{file.name}</span>
                <button
                  type="button"
                  aria-label={`Убрать файл ${file.name}`}
                  onClick={() => removeAt(idx)}
                  className="rounded-full p-1 text-ink-muted hover:bg-surface-sunken hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
          <Button type="button" variant="pill" size="sm" onClick={() => input.current?.click()}>
            Добавить файлы
          </Button>
        </div>
      ) : (
        <>
          <FileUp className="h-5 w-5 text-ink-subtle" aria-hidden />
          <p className="text-sm text-ink-muted">Перетащите фотографии, PDF, Word или таблицы сюда или</p>
          <Button type="button" variant="pill" size="sm" onClick={() => input.current?.click()}>
            Выбрать файлы
          </Button>
        </>
      )}
    </div>
  );
}

function renderControl(
  id: string,
  field: ManifestField,
  value: FormValues[string],
  set: (v: FormValues[string]) => void,
) {
  if (field.format === 'file') return <FileDrop id={id} value={value instanceof File ? value : null} onChange={set} />;
  if (field.type === 'array' && field.items?.format === 'file') {
    const files = Array.isArray(value) ? value.filter((item): item is File => item instanceof File) : [];
    return <MultiFileDrop id={id} value={files} onChange={set} />;
  }
  if (field.enum) {
    return (
      <Select id={id} value={String(value ?? '')} onChange={(e) => set(e.target.value)}>
        <option value="">Выберите…</option>
        {field.enum.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </Select>
    );
  }
  if (field.type === 'number' || field.type === 'integer') {
    return (
      <Input id={id} type="number" step={field.type === 'integer' ? 1 : 'any'} value={String(value ?? '')} onChange={(e) => set(e.target.value)} />
    );
  }
  if (field.type === 'array' || field.type === 'object' || field.format === 'textarea') {
    return <Textarea id={id} value={String(value ?? '')} onChange={(e) => set(e.target.value)} placeholder={field.type === 'string' ? '' : 'JSON'} />;
  }
  return <Input id={id} value={String(value ?? '')} onChange={(e) => set(e.target.value)} />;
}

/** Форма по `manifest.input`; поля `format: file` рисуются как зона загрузки. */
export function AgentForm({
  manifest,
  busy,
  submitLabel = 'Запустить',
  onSubmit,
}: {
  manifest: AgentManifest;
  busy?: boolean;
  submitLabel?: string;
  onSubmit: (values: FormValues) => void;
}) {
  const [values, setValues] = useState<FormValues>(() =>
    Object.fromEntries(
      Object.entries(manifest.input.properties)
        .filter(([, f]) => f.default !== undefined)
        .map(([k, f]) => [k, f.default as FormValues[string]]),
    ),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const required = new Set(manifest.input.required ?? []);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const next: Record<string, string> = {};
    for (const key of required) {
      const v = values[key];
      if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) {
        next[key] = 'Обязательное поле';
      }
    }
    setErrors(next);
    if (Object.keys(next).length === 0) onSubmit(values);
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-6">
      {Object.entries(manifest.input.properties).map(([key, field]) => {
        const label = field.title ?? key;
        if (field.type === 'boolean') {
          return (
            <Checkbox
              key={key}
              label={label}
              hint={field.description}
              checked={values[key] === true}
              onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.checked }))}
            />
          );
        }
        return (
          <Field key={key} label={label} hint={field.description} required={required.has(key)} error={errors[key]}>
            {(id) => renderControl(id, field, values[key], (v) => setValues((prev) => ({ ...prev, [key]: v })))}
          </Field>
        );
      })}
      <div>
        <Button type="submit" size="lg" loading={busy}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
