import type { AgentManifest, AgentQuestion, ManifestField } from '../types.js';
import type { RunView } from './agentClient.js';
import type { InlineKeyboard } from './api.js';
import { escapeHtml, formatDate, formatDuration, markdownToTelegram, MAX_TEXT, progressBar, truncate } from './format.js';
import type { Draft, QuestionSession } from './state.js';

export interface View {
  html: string;
  keyboard?: InlineKeyboard;
}

export interface FormField {
  key: string;
  field: ManifestField;
  label: string;
}

/**
 * Форма агента для чата: главное текстовое поле заполняется сообщениями, файловое — вложениями,
 * остальные поля настраиваются кнопками на карточке черновика.
 */
export interface FormModel {
  text: FormField;
  files?: FormField;
  extras: FormField[];
  required: Set<string>;
}

const OPTIONAL_SUFFIX = /\s*\((?:необязательно|опционально)[^)]*\)\s*$/i;

/** Подпись кнопки: заголовок поля без пояснений в скобках и двоеточий. */
export function fieldLabel(key: string, field: ManifestField): string {
  const title = (field.title ?? key).replace(OPTIONAL_SUFFIX, '').replace(/\s*\([^)]*\)\s*$/, '');
  return title.split(':')[0]!.trim() || key;
}

function isFile(field: ManifestField): boolean {
  return field.format === 'file' || (field.type === 'array' && field.items?.format === 'file');
}

export function buildForm(manifest: AgentManifest): FormModel {
  const entries = Object.entries(manifest.input.properties).map(([key, field]) => ({
    key,
    field,
    label: fieldLabel(key, field),
  }));
  const required = new Set(manifest.input.required ?? []);
  const strings = entries.filter((e) => e.field.type === 'string' && !e.field.enum && !isFile(e.field));
  const text =
    strings.find((e) => required.has(e.key) && e.field.format === 'textarea') ??
    strings.find((e) => required.has(e.key)) ??
    strings[0];
  if (!text) throw new Error('В манифесте нет текстового поля для чата');
  const files = entries.find((e) => isFile(e.field));
  const extras = entries.filter((e) => e !== text && e !== files);
  return { text, files, extras, required };
}

export function fieldValue(form: FormModel, draft: Draft, f: FormField): string {
  const value = draft.values[f.key];
  if (value !== undefined && value !== '') return value;
  if (f.field.default !== undefined) return String(f.field.default);
  return '';
}

export function startView(manifest: AgentManifest, form: FormModel): View {
  const prompt = manifest.telegram?.prompt ?? form.text.label.toLowerCase();
  // Название и описание Telegram уже показывает в «What can this bot do?» (setMyDescription).
  const lines = [
    '<b>Как пользоваться</b>',
    `1. Напишите ${escapeHtml(prompt)} одним сообщением${form.files ? ' — можно приложить фото и документы' : ''}.`,
    '2. Проверьте настройки и нажмите «Начать».',
    '3. Если понадобятся уточнения — спрошу здесь же.',
    '4. Готовый результат придёт в этот чат.',
  ];
  return { html: lines.join('\n'), keyboard: [[{ text: '📂 История', callback_data: 'h:0' }]] };
}

export function deniedView(userId: number, username?: string): View {
  return {
    html: [
      '🔒 <b>Нет доступа</b>',
      'Попросите администратора добавить вас в список пользователей бота.',
      '',
      `Ваш ID: <code>${userId}</code>${username ? ` (@${escapeHtml(username)})` : ''}`,
    ].join('\n'),
  };
}

export function draftView(form: FormModel, draft: Draft): View {
  const text = draft.values[form.text.key] ?? '';
  const lines = ['📝 <b>Новый запуск</b>', '', `<b>${escapeHtml(form.text.label)}</b>`];
  lines.push(text ? `<i>${escapeHtml(truncate(text, 900))}</i>` : '<i>не указано — напишите сообщением</i>');
  lines.push('');
  if (form.files) {
    lines.push(
      draft.files.length > 0
        ? `📎 ${escapeHtml(form.files.label)}: ${draft.files.length} — ${escapeHtml(truncate(draft.files.map((f) => f.name).join(', '), 200))}`
        : `📎 ${escapeHtml(form.files.label)}: нет`,
    );
  }
  for (const f of form.extras) {
    const value = fieldValue(form, draft, f);
    const shown = f.field.type === 'boolean' ? (value === 'true' ? 'да' : 'нет') : value || 'на усмотрение агента';
    lines.push(`⚙️ ${escapeHtml(f.label)}: ${escapeHtml(truncate(shown, 120))}`);
  }
  lines.push('', `<i>Дописать задачу можно следующим сообщением${form.files ? ', приложить файлы — просто отправив их' : ''}.</i>`);

  const keyboard: InlineKeyboard = [[{ text: '▶️ Начать', callback_data: 'go' }]];
  const settings = form.extras.map((f, i) => ({ text: `⚙️ ${f.label}`, callback_data: `f:${i}` }));
  for (let i = 0; i < settings.length; i += 2) keyboard.push(settings.slice(i, i + 2));
  keyboard.push([{ text: '✖️ Отменить', callback_data: 'cx' }]);
  return { html: lines.join('\n'), keyboard };
}

/** Выбор значения поля-перечисления прямо на карточке черновика. */
export function optionsView(form: FormModel, draft: Draft, index: number): View {
  const f = form.extras[index]!;
  const current = fieldValue(form, draft, f);
  const html = [`⚙️ <b>${escapeHtml(f.label)}</b>`, f.field.description ? `<i>${escapeHtml(f.field.description)}</i>` : '']
    .filter(Boolean)
    .join('\n');
  const keyboard: InlineKeyboard = (f.field.enum ?? []).map((opt, i) => [
    { text: `${opt === current ? '✓ ' : ''}${opt}`, callback_data: `o:${index}:${i}` },
  ]);
  keyboard.push([{ text: '← Назад', callback_data: 'back' }]);
  return { html, keyboard };
}

export function fieldPromptView(f: FormField, current: string): View {
  const lines = [`✏️ <b>${escapeHtml(f.label)}</b>`];
  if (f.field.description) lines.push(`<i>${escapeHtml(f.field.description)}</i>`);
  if (current) lines.push('', `Сейчас: ${escapeHtml(truncate(current, 300))}`);
  lines.push('', 'Напишите значение одним сообщением.');
  const row = [{ text: '← Назад', callback_data: 'back' }];
  if (current) row.unshift({ text: 'Очистить', callback_data: 'clr' });
  return { html: lines.join('\n'), keyboard: [row] };
}

export function startedView(form: FormModel, draft: Draft): View {
  const text = draft.values[form.text.key] ?? '';
  return { html: `🚀 <b>Запущено</b>\n<i>${escapeHtml(truncate(text, 300))}</i>` };
}

export function progressView(run: RunView): View {
  const text = run.progress.text?.trim();
  return {
    html: [`⏳ <b>Работаю</b>`, `<code>${progressBar(run.progress.percent)}</code>`, text ? `<i>${escapeHtml(truncate(text, 300))}</i>` : '']
      .filter(Boolean)
      .join('\n'),
  };
}

export function finishedView(run: RunView): View {
  if (run.status === 'failed') return { html: '❌ <b>Не получилось</b>' };
  return { html: `✅ <b>Готово</b> за ${formatDuration(run.createdAt, run.updatedAt)}` };
}

export function failedView(run: RunView): View {
  return {
    html: `❌ <b>Прогон завершился ошибкой</b>\n${escapeHtml(truncate(run.error ?? 'Причина неизвестна', 1500))}`,
    keyboard: [[{ text: '🆕 Новый запуск', callback_data: 'new' }]],
  };
}

/** Длиннее — вариант не влезает в кнопку: варианты нумеруются в тексте, на кнопках номер и начало. */
const LONG_OPTION = 30;

/** Файлы, которые стоит открыть в Mini App: служебные JSON (лента чата, output.json) не в счёт. */
export function hasVisibleFiles(run: RunView): boolean {
  return run.files.some((f) => !f.toLowerCase().endsWith('.json'));
}

/**
 * Карточка вопроса. Один вопрос — заголовком служит текущий шаг прогона (`progress.text`),
 * несколько — «Вопрос i из n». `appUrl` — Mini App: файлы, выложенные до паузы, можно открыть до ответа.
 */
export function questionView(run: RunView, session: QuestionSession, appUrl?: string): View {
  const questions = run.questions ?? [];
  const q = questions[session.index]!;
  const single = questions.length === 1;
  const step = run.progress.text?.trim() ?? '';
  // Шаг — короткая подпись; длинный текст или повтор реплики заголовком не годятся.
  const usable = step.length > 0 && step.length <= 80 && !run.questionPrompt?.includes(step);
  const header = single ? (usable ? escapeHtml(step) : 'Вопрос') : `Вопрос ${session.index + 1} из ${questions.length}`;
  const lines = [`💬 <b>${header}</b>`];
  if (session.index === 0 && run.questionPrompt) lines.push('', escapeHtml(truncate(run.questionPrompt, 900)));
  lines.push('', `<b>${escapeHtml(q.question)}</b>`);
  if (q.hint) lines.push(`<i>${escapeHtml(q.hint)}</i>`);
  const options = q.options ?? [];
  const numbered = options.some((o) => o.length > LONG_OPTION);
  if (numbered) lines.push('', ...options.map((o, i) => `${i + 1}. ${escapeHtml(o)}`));
  lines.push('', `<i>${options.length ? 'Нажмите вариант или напишите свой ответ.' : 'Напишите ответ сообщением.'}</i>`);

  const keyboard: InlineKeyboard = [];
  const buttons = options.map((opt, i) => ({ text: numbered ? `${i + 1}. ${truncate(opt, 34)}` : opt, callback_data: `qa:${i}` }));
  const perRow = !numbered && options.every((o) => o.length <= 18) ? 2 : 1;
  for (let i = 0; i < buttons.length; i += perRow) keyboard.push(buttons.slice(i, i + perRow));
  // У одиночного вопроса с вариантами пропуск дублирует варианты агента («Не знаю» и т. п.).
  if (!single && !q.required) keyboard.push([{ text: 'Пропустить вопрос', callback_data: 'qs' }]);
  if (!single && !questions.some((x) => x.required)) keyboard.push([{ text: '⏭ Продолжить с тем, что есть', callback_data: 'qk' }]);
  if (single && !q.required && options.length === 0) keyboard.push([{ text: '⏭ Пропустить', callback_data: 'qs' }]);
  if (appUrl && hasVisibleFiles(run)) keyboard.push([{ text: '📖 Открыть полностью', web_app: { url: `${appUrl}ui/?run=${run.id}` } }]);
  return { html: lines.join('\n'), keyboard };
}

/** Отвеченная карточка сворачивается до вопроса и ответа: история диалога без кнопок. */
export function answeredView(question: AgentQuestion, answer: string | undefined): View {
  return {
    html: `💬 ${escapeHtml(truncate(question.question, 400))}\n${answer ? `<b>✓ ${escapeHtml(truncate(answer, 500))}</b>` : '<i>— пропущено</i>'}`,
  };
}

/** Выход агента для чата: заголовок, текстовая часть (короткий ответ) и файлы. */
export function resultParts(manifest: AgentManifest, run: RunView): { title?: string; text: string; files: string[] } {
  const output = run.output ?? {};
  const props = manifest.output.properties;
  const title = typeof output.title === 'string' && output.title.trim() ? output.title.trim() : undefined;
  const strings = Object.keys(props).filter(
    (k) => props[k]!.type === 'string' && props[k]!.format !== 'file' && k !== 'title' && typeof output[k] === 'string' && (output[k] as string).trim(),
  );
  const textKey = strings.includes('summary') ? 'summary' : strings[0];
  const text = textKey ? String(output[textKey]) : '';

  const declared = Object.keys(props)
    .filter((k) => props[k]!.format === 'file' && typeof output[k] === 'string')
    .map((k) => output[k] as string)
    .filter((name) => run.files.includes(name));
  return { title, text, files: sortDocuments(declared) };
}

/** PDF первым: его Telegram показывает с превью. Остальные расширения — в порядке манифеста. */
const FILE_ORDER = ['pdf', 'docx', 'md'];
export const DOC_EXTS = FILE_ORDER.map((e) => `.${e}`);

export function sortDocuments(files: string[]): string[] {
  const order = (f: string) => {
    const i = FILE_ORDER.indexOf(f.toLowerCase().split('.').pop() ?? '');
    return i < 0 ? FILE_ORDER.length : i;
  };
  return [...files].sort((a, b) => order(a) - order(b));
}

export function resultView(manifest: AgentManifest, run: RunView, appUrl?: string): View {
  const { title, text } = resultParts(manifest, run);
  const lines: string[] = [];
  if (title) lines.push(`📄 <b>${escapeHtml(title)}</b>`, '');
  if (text) lines.push(markdownToTelegram(truncate(text, MAX_TEXT - 400)));
  else lines.push('Результат готов.');
  const keyboard: InlineKeyboard = [];
  if (appUrl) keyboard.push([{ text: '📖 Открыть полностью', web_app: { url: `${appUrl}ui/?run=${run.id}` } }]);
  return { html: lines.join('\n'), keyboard: keyboard.length ? keyboard : undefined };
}

export const AFTER_RESULT: InlineKeyboard = [
  [
    { text: '🆕 Новый запуск', callback_data: 'new' },
    { text: '📂 История', callback_data: 'h:0' },
  ],
];

const STATUS_ICON: Record<string, string> = { done: '✅', failed: '❌', running: '⏳', queued: '⏳', needs_input: '❓' };
export const HISTORY_PAGE = 8;

export function historyView(form: FormModel, runs: RunView[], page: number): View {
  if (runs.length === 0) return { html: '📂 История пока пуста.', keyboard: [[{ text: '🆕 Новый запуск', callback_data: 'new' }]] };
  const pages = Math.ceil(runs.length / HISTORY_PAGE);
  const p = Math.min(Math.max(0, page), pages - 1);
  const slice = runs.slice(p * HISTORY_PAGE, (p + 1) * HISTORY_PAGE);
  const keyboard: InlineKeyboard = slice.map((run) => {
    const topic = String(run.input[form.text.key] ?? '').replace(/\s+/g, ' ').trim();
    return [{ text: `${STATUS_ICON[run.status] ?? '•'} ${formatDate(run.createdAt)} · ${truncate(topic, 38) || 'без темы'}`, callback_data: `r:${run.id}` }];
  });
  const nav = [];
  if (p > 0) nav.push({ text: '← Новее', callback_data: `hp:${p - 1}` });
  if (p < pages - 1) nav.push({ text: 'Старее →', callback_data: `hp:${p + 1}` });
  if (nav.length) keyboard.push(nav);
  return { html: `📂 <b>История</b>${pages > 1 ? ` · ${p + 1}/${pages}` : ''}\nВыберите запуск, чтобы открыть результат.`, keyboard };
}
