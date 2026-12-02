import { AgentApi, type AgentManifest, type RunView } from '@office/office-ui';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import manifest from '../agent.json';
import { ResultPanel } from '../ui/ResultPanel';
import { initialState, screenReducer } from '../ui/state';

const api = new AgentApi('http://localhost:4000/');

function runView(patch: Partial<RunView> = {}): RunView {
  return {
    id: 'run-1',
    status: 'done',
    progress: { percent: 100, text: 'Готово' },
    logs: [],
    output: {
      report: 'report.docx',
      reportPdf: 'report.pdf',
      summary: 'Краткая сводка итогов.',
      stats: 'Вопросов: 20',
      sources: [{ '№': 1, Источник: 'Пример', Надёжность: 'средняя' }],
    },
    error: null,
    files: ['report.docx', 'report.pdf'],
    createdAt: '2026-12-03T00:00:00Z',
    updatedAt: '2026-12-03T00:01:00Z',
    ...patch,
  };
}

const render = (run: RunView) => renderToStaticMarkup(createElement(ResultPanel, { run, manifest: manifest as unknown as AgentManifest, api, onNewRun: () => undefined }));

describe('экран результата', () => {
  it('«Новый запуск» стоит первым элементом, раньше сводки и ссылок на скачивание', () => {
    const html = render(runView());
    const button = html.indexOf('Новый запуск');
    expect(button).toBeGreaterThan(-1);
    expect(button).toBeLessThan(html.indexOf('download='));
    expect(button).toBeLessThan(html.indexOf('Краткая сводка'));
    expect(html.indexOf('<button')).toBeLessThan(html.indexOf('<a '));
  });

  it('ссылки на docx и pdf остаются доступными, кнопка не закреплена поверх отчёта', () => {
    const html = render(runView());
    expect(html).toMatch(/href="http:\/\/localhost:4000\/runs\/run-1\/files\/report\.docx"[^>]*download="report\.docx"/);
    expect(html).toMatch(/href="http:\/\/localhost:4000\/runs\/run-1\/files\/report\.pdf"[^>]*download="report\.pdf"/);
    expect(html).not.toMatch(/class="[^"]*\b(fixed|sticky|absolute)\b/);
  });

  it('на экране нет удалённых разделов', () => {
    const html = render(runView());
    for (const removed of ['Что не удалось найти', 'Журнал поисковых вопросов', 'Журнал поиска']) expect(html).not.toContain(removed);
  });

  it('у упавшего прогона кнопка тоже есть и стоит раньше ошибки', () => {
    const html = render(runView({ status: 'failed', output: null, error: 'Сбой', progress: { percent: 40, text: 'Остановлено' } }));
    expect(html.indexOf('Новый запуск')).toBeGreaterThan(-1);
    expect(html.indexOf('Новый запуск')).toBeLessThan(html.indexOf('Сбой'));
  });

  it('пока прогон идёт, кнопки нет', () => {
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
