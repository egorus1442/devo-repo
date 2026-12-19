import { AgentApi, type AgentManifest, type RunView } from '@office/office-ui';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import manifest from '../agent.json';
import { ResultPanel } from '../ui/ResultPanel';
import { initialState, isNeedsInput, screenReducer } from '../ui/state';

const api = new AgentApi('http://localhost:4000/');

const REPORT_MD = [
  '# Блок телеметрии: что это за узел',
  '',
  '> Наиболее вероятен **бортовой модем** с термостабилизацией.',
  '',
  '## Конструктивные признаки',
  '',
  'Обогрев кварца описан в [техническом обзоре](https://example.org/1).',
  '',
  '| Версия | Вероятность |',
  '|---|---|',
  '| Бортовой модем | высокая |',
  '',
  '```flow',
  '{"nodes":[{"id":"a","label":"Датчик"},{"id":"b","label":"Модем"}],"edges":[{"from":"a","to":"b"}]}',
  '```',
  '',
  '## Источники',
  '',
  '1. [Пример](https://example.org/1) — example.org',
].join('\n');

function runView(patch: Partial<RunView> = {}): RunView {
  return {
    id: 'run-1',
    status: 'done',
    progress: { percent: 100, text: 'Готово' },
    logs: [],
    output: {
      reportPdf: 'report.pdf',
      reportMd: 'report.md',
      title: 'Блок телеметрии: что это за узел',
      summary: 'Наиболее вероятен бортовой модем с термостабилизацией.',
      markdown: REPORT_MD,
    },
    error: null,
    files: ['report.md', 'report.pdf'],
    createdAt: '2026-12-03T00:00:00Z',
    updatedAt: '2026-12-03T00:01:00Z',
    ...patch,
  };
}

const render = (run: RunView) =>
  renderToStaticMarkup(
    createElement(ResultPanel, {
      run,
      manifest: manifest as unknown as AgentManifest,
      api,
      onNewRun: () => undefined,
    }),
  );

describe('экран результата и уточняющих вопросов', () => {
  it('показывает статус частичного отчёта, сохраняя заголовок и скачивание', () => {
    const html = render(runView({ output: { ...runView().output, reportStatus: 'partial' } }));
    expect(html).toContain('Частично');
    expect(html).toContain('Скачать PDF');
    expect(html).toContain('Блок телеметрии');
  });

  it('для старого пустого отчёта показывает полную тему как текст', () => {
    const html = render(runView({ input: { topic: 'Тема <книги> и библиотеки' },
      output: { title: 'Тема…', markdown: '# Тема…\n\nТекст', summary: 'Поиск не выполнялся: поисковый сервис не подключён.' } }));
    expect(html).toContain('Нет данных');
    expect(html).toContain('Тема &lt;книги&gt; и библиотеки');
    expect(html).not.toContain('Тема…');
  });

  it('«Новый запуск» стоит первым элементом, раньше заголовка отчёта и ссылок на скачивание', () => {
    const html = render(runView());
    const button = html.indexOf('Новый запуск');
    expect(button).toBeGreaterThan(-1);
    expect(button).toBeLessThan(html.indexOf('download='));
    expect(button).toBeLessThan(html.indexOf('<h1'));
    expect(html.indexOf('<button')).toBeLessThan(html.indexOf('<a '));
  });

  it('ссылки на PDF и .md доступны, вкладок и закреплённых элементов нет', () => {
    const html = render(runView());
    expect(html).toMatch(/href="http:\/\/localhost:4000\/runs\/run-1\/files\/report\.pdf"[^>]*download="report\.pdf"/);
    expect(html).toMatch(/href="http:\/\/localhost:4000\/runs\/run-1\/files\/report\.md"[^>]*download="report\.md"/);
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain('docx');
    expect(html).not.toMatch(/class="[^"]*\b(fixed|sticky|absolute)\b/);
  });

  it('рисует отчёт из Markdown: заголовок, выделенный ответ, разделы, таблицу, схему и ссылки', () => {
    const html = render(runView());
    expect(html).toContain('class="office-prose');
    expect(html).toMatch(/<h1>Блок телеметрии: что это за узел<\/h1>/);
    expect(html).toMatch(/<aside class="office-prose-lead"><p>Наиболее вероятен <strong>бортовой модем<\/strong>/);
    expect(html).toContain('<h2>Конструктивные признаки</h2>');
    expect(html).toMatch(/<td[^>]*>высокая<\/td>/);
    expect(html).toContain('<svg');
    expect(html).toMatch(/<a href="https:\/\/example\.org\/1" target="_blank" rel="noreferrer">техническом обзоре<\/a>/);
    expect(html).toContain('class="office-prose-appendix"');
    for (const clutter of ['Краткая сводка', 'Где искали', 'Вопросов: 20', 'Надёжность']) expect(html).not.toContain(clutter);
  });

  it('старый прогон без Markdown показывает краткую сводку', () => {
    const html = render(runView({ output: { reportPdf: 'report.pdf', summary: 'Старая сводка.' } }));
    expect(html).toContain('Старая сводка.');
  });

  it('при статусе needs_input показывает карточку вопросов Секретаря и кнопку «Продолжить с тем, что есть»', () => {
    const paused = runView({
      status: 'needs_input',
      output: null,
      progress: { percent: 8, text: 'Ожидает уточнений от пользователя' },
      questionPrompt: 'Уточните 2 детали находки',
      questions: [
        { id: 'voltage', question: 'Какое напряжение питания?', options: ['12 В', '27 В'] },
        { id: 'date', question: 'Когда обнаружен образец?' },
      ],
    });
    expect(isNeedsInput(paused)).toBe(true);
    const html = render(paused);
    expect(html).toContain('ждёт ответа');
    expect(html).toContain('Уточните 2 детали находки');
    expect(html).toContain('Какое напряжение питания?');
    expect(html).toContain('27 В');
    expect(html).toContain('Отправить ответы');
    expect(html).toContain('Продолжить с тем, что есть');
    expect(html).toContain('Новый запуск');
  });

  it('у упавшего прогона кнопка тоже есть и стоит раньше ошибки', () => {
    const html = render(runView({ status: 'failed', output: null, error: 'Сбой', progress: { percent: 40, text: 'Остановлено' } }));
    expect(html.indexOf('Новый запуск')).toBeGreaterThan(-1);
    expect(html.indexOf('Новый запуск')).toBeLessThan(html.indexOf('Сбой'));
  });

  it('пока прогон активно выполняется, кнопки «Новый запуск» нет', () => {
    for (const status of ['queued', 'running'] as const) expect(render(runView({ status, output: null }))).not.toContain('Новый запуск');
  });
});

describe('состояние экрана', () => {
  it('«reset» убирает прогон и ошибку и перемонтирует форму', () => {
    const opened = screenReducer({ ...initialState, error: 'старая ошибка' }, { type: 'polled', run: runView() });
    expect(opened.run?.id).toBe('run-1');
    const reset = screenReducer(opened, { type: 'reset' });
    expect(reset.run).toBeNull();
    expect(reset.error).toBeNull();
    expect(reset.formKey).toBe(opened.formKey + 1);
  });

  it('запуск, выбор из истории и сбой меняют только своё', () => {
    const failed = screenReducer(initialState, { type: 'failed', message: 'нет связи' });
    expect(failed.error).toBe('нет связи');
    expect(screenReducer(failed, { type: 'started' }).error).toBeNull();
    const selected = screenReducer(failed, { type: 'selected', run: runView({ id: 'run-2' }) });
    expect(selected.run?.id).toBe('run-2');
    expect(selected.error).toBeNull();
    expect(selected.formKey).toBe(failed.formKey);
  });
});
