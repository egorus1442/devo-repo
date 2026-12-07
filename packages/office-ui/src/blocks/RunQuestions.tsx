import { useRef, useState } from 'react';
import { FileUp, X } from 'lucide-react';
import { Button } from '../components/Button.js';
import { Eyebrow } from '../components/Card.js';
import { Field, Input, Textarea } from '../components/Field.js';
import { cn } from '../lib/cn.js';
import type { RunQuestion } from '../types.js';

export interface RunQuestionsProps {
  questions: RunQuestion[];
  prompt?: string | null;
  busy?: boolean;
  allowFiles?: boolean;
  submitLabel?: string;
  skipLabel?: string;
  onSubmit: (answers: Record<string, string>, files?: File[]) => void;
  onSkip?: () => void;
}

/** Карточка уточняющих вопросов агента при статусе `needs_input`. */
export function RunQuestions({
  questions,
  prompt,
  busy,
  allowFiles,
  submitLabel = 'Отправить ответы',
  skipLabel = 'Продолжить с тем, что есть',
  onSubmit,
  onSkip,
}: RunQuestionsProps) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<File[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const fileInput = useRef<HTMLInputElement>(null);
  const hasRequired = questions.some((q) => q.required);

  const setAnswer = (id: string, value: string) => {
    setAnswers((prev) => ({ ...prev, [id]: value }));
    if (errors[id]) {
      setErrors((prev) => {
        const copy = { ...prev };
        delete copy[id];
        return copy;
      });
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const nextErrors: Record<string, string> = {};
    for (const q of questions) {
      if (q.required && !(answers[q.id]?.trim())) {
        nextErrors[q.id] = 'Обязательный вопрос';
      }
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(answers)) {
      const trimmed = v.trim();
      if (trimmed !== '') cleaned[k] = trimmed;
    }
    onSubmit(cleaned, files.length > 0 ? files : undefined);
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-6 rounded-panel bg-office-panel p-6">
      <div className="flex flex-col gap-1.5">
        <Eyebrow>Уточнение задачи</Eyebrow>
        {prompt && <p className="text-sm leading-relaxed text-ink-muted">{prompt}</p>}
      </div>

      {questions.map((q) => {
        const value = answers[q.id] ?? '';
        return (
          <Field key={q.id} label={q.question} hint={q.hint} required={q.required} error={errors[q.id]}>
            {(id) =>
              q.options && q.options.length > 0 ? (
                <div className="flex flex-col gap-2.5">
                  <div className="flex flex-wrap gap-2">
                    {q.options.map((opt) => {
                      const selected = value === opt;
                      return (
                        <button
                          key={opt}
                          type="button"
                          disabled={busy}
                          onClick={() => setAnswer(q.id, selected ? '' : opt)}
                          className={cn(
                            'rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors',
                            selected
                              ? 'bg-office-ink text-white'
                              : 'bg-surface text-ink shadow-pill hover:bg-surface-sunken',
                          )}
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                  <Input
                    id={id}
                    disabled={busy}
                    value={value}
                    onChange={(e) => setAnswer(q.id, e.target.value)}
                    placeholder={q.placeholder ?? 'Или введите свой вариант…'}
                  />
                </div>
              ) : (
                <Textarea
                  id={id}
                  rows={2}
                  disabled={busy}
                  className="min-h-[4.5rem]"
                  value={value}
                  onChange={(e) => setAnswer(q.id, e.target.value)}
                  placeholder={q.placeholder ?? (q.required ? 'Введите ответ…' : 'Ответ (необязательно)…')}
                />
              )
            }
          </Field>
        );
      })}

      {allowFiles && (
        <div className="flex flex-col gap-2">
          <input
            ref={fileInput}
            type="file"
            multiple
            className="sr-only"
            onChange={(e) => {
              const incoming = e.target.files;
              if (incoming && incoming.length > 0) {
                setFiles((prev) => [...prev, ...Array.from(incoming)]);
              }
              if (fileInput.current) fileInput.current.value = '';
            }}
          />
          {files.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {files.map((f, idx) => (
                <span key={`${f.name}-${idx}`} className="inline-flex items-center gap-1.5 rounded-full bg-surface py-1 pl-3.5 pr-1.5 text-xs text-ink shadow-pill">
                  <span className="max-w-[14rem] truncate">{f.name}</span>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`Убрать файл ${f.name}`}
                    onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                    className="rounded-full p-0.5 text-ink-muted hover:bg-surface-sunken hover:text-ink"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div>
            <Button type="button" variant="pill" size="sm" disabled={busy} onClick={() => fileInput.current?.click()}>
              <FileUp className="mr-1.5 h-3.5 w-3.5" aria-hidden />
              Приложить файлы к ответу
            </Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="lg" loading={busy}>
          {submitLabel}
        </Button>
        {onSkip && !hasRequired && (
          <Button type="button" variant="pill" size="lg" disabled={busy} onClick={onSkip}>
            {skipLabel}
          </Button>
        )}
      </div>
    </form>
  );
}
