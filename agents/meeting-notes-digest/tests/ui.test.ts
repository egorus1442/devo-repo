import { type RunView } from '@office/office-ui';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { InputForm } from '../ui/InputForm';
import { ResultPanel } from '../ui/ResultPanel';
import {
  buildRunValues,
  copyText,
  formatDuration,
  hasInput,
  initialState,
  isActive,
  isAllowedAudio,
  MAX_AUDIO_FILES,
  pickRecordingType,
  recordingExtension,
  recordingName,
  screenReducer,
  splitResult,
} from '../ui/state';
import manifest from '../agent.json';

const RESULT = 'Резюме\nОбсудили склад.\n\nЗадачи\n— Сделать прототип. Кто: разработчики\n\nИдеи и вопросы на анализ\nне упоминалось\n\nРиски и открытые вопросы\nне упоминалось';

function runView(patch: Partial<RunView> = {}): RunView {
  return {
    id: 'run-1',
    status: 'done',
    progress: { percent: 100, text: 'Готово' },
    logs: [],
    output: { result: RESULT, notice: 'Файл «a.m4a»: разборчивой речи не найдено.', transcript: 'Файл «b.wav»\nТекст расшифровки.' },
    error: null,
    createdAt: '2026-12-04T00:00:00Z',
    updatedAt: '2026-12-04T00:01:00Z',
    ...patch,
  };
}

const render = (run: RunView) => renderToStaticMarkup(createElement(ResultPanel, { run, onNewRun: () => undefined }));
const file = (name: string, type = '') => new File(['x'], name, { type });

describe('ResultPanel', () => {
  it('у готового результата есть «Скопировать» и «Новый запуск», кнопка раньше текста результата', () => {
    const html = render(runView());
    expect(html).toContain('Скопировать');
    expect(html).toContain('Новый запуск');
    expect(html.indexOf('Скопировать')).toBeLessThan(html.indexOf('Обсудили склад'));
  });

  it('показывает четыре блока, замечания и расшифровку', () => {
    const html = render(runView());
    for (const title of ['Резюме', 'Задачи', 'Идеи и вопросы на анализ', 'Риски и открытые вопросы', 'Замечания', 'Расшифровка аудио']) expect(html).toContain(title);
    expect(html).toContain('Кто: разработчики');
    expect(html).toContain('Текст расшифровки.');
  });

  it('пока прогон идёт, кнопок нет, виден прогресс', () => {
    const html = render(runView({ status: 'running', progress: { percent: 40, text: 'Распознаю речь' }, output: null }));
    expect(html).not.toContain('Скопировать');
    expect(html).not.toContain('Новый запуск');
    expect(html).toContain('Распознаю речь');
  });

  it('упавший прогон: причина ошибки, «Новый запуск», но не «Скопировать»', () => {
    const html = render(runView({ status: 'failed', output: null, error: 'Пустой ввод: напишите текст.' }));
    expect(html).toContain('Пустой ввод: напишите текст.');
    expect(html).toContain('Новый запуск');
    expect(html).not.toContain('Скопировать');
  });

  it('прогон без результата не предлагает копировать пустоту', () => {
    const html = render(runView({ output: {} }));
    expect(html).not.toContain('Скопировать');
    expect(html).toContain('Агент не вернул результата');
  });
});

describe('InputForm', () => {
  const html = renderToStaticMarkup(createElement(InputForm, { onSubmit: () => undefined }));

  it('содержит поле текста, выбор нескольких аудиофайлов с нужными форматами и запись с микрофона', () => {
    expect(html).toContain('<textarea');
    expect(html).toMatch(/<input[^>]*type="file"[^>]*multiple=""/);
    expect(html).toContain('accept=".m4a,.mp3,.wav,.ogg,audio/*"');
    expect(html).toContain('Выбрать файлы');
    expect(html).toContain('Записать');
  });

  it('кнопка запуска неактивна при пустом вводе', () => {
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*type="submit"[^>]*>Сделать сообщение/);
  });
});

describe('поля формы', () => {
  it('buildRunValues: text и audio1…audioN, по одному файлу на поле', () => {
    const a = file('a.m4a');
    const b = file('recording-1.webm');
    const values = buildRunValues('  заметка ', [a, b]);
    expect(values).toEqual({ text: '  заметка ', audio1: a, audio2: b });
    expect(Object.keys(manifest.input.properties)).toEqual(expect.arrayContaining(Object.keys(values)));
  });

  it('пустой текст не отправляется, только аудио — тоже валидный запуск', () => {
    const a = file('a.wav');
    expect(buildRunValues('   ', [a])).toEqual({ audio1: a });
    expect(buildRunValues('', [])).toEqual({});
  });

  it('число полей audioN в манифесте совпадает с лимитом UI', () => {
    expect(Object.keys(manifest.input.properties).filter((k) => k.startsWith('audio'))).toHaveLength(MAX_AUDIO_FILES);
  });

  it('hasInput: текст или файл', () => {
    expect(hasInput('', [])).toBe(false);
    expect(hasInput('  ', [])).toBe(false);
    expect(hasInput('т', [])).toBe(true);
    expect(hasInput('', [file('a.mp3')])).toBe(true);
  });

  it('isAllowedAudio: четыре формата из ТЗ и форматы микрофона, регистр не важен', () => {
    for (const name of ['a.m4a', 'a.MP3', 'a.wav', 'a.ogg', 'recording-1.webm', 'x.mp4']) expect(isAllowedAudio({ name })).toBe(true);
    for (const name of ['a.txt', 'a.flac', 'm4a', 'a.pdf']) expect(isAllowedAudio({ name })).toBe(false);
  });
});

describe('запись с микрофона', () => {
  it('формат по возможностям браузера: webm/opus, затем webm, mp4 (Safari)', () => {
    expect(pickRecordingType(() => true)).toBe('audio/webm;codecs=opus');
    expect(pickRecordingType((t) => t === 'audio/mp4')).toBe('audio/mp4');
    expect(pickRecordingType(() => false)).toBeUndefined();
  });

  it('имя файла: recording-N с расширением по MIME-типу', () => {
    expect(recordingExtension('audio/webm;codecs=opus')).toBe('webm');
    expect(recordingExtension('audio/mp4')).toBe('m4a');
    expect(recordingExtension('audio/ogg;codecs=opus')).toBe('ogg');
    expect(recordingName(2, 'audio/mp4')).toBe('recording-2.m4a');
  });

  it('таймер: минуты и секунды', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(65.9)).toBe('1:05');
    expect(formatDuration(-1)).toBe('0:00');
  });
});

describe('splitResult', () => {
  it('режет результат на блоки «заголовок + текст»', () => {
    expect(splitResult(RESULT)).toEqual([
      { title: 'Резюме', body: 'Обсудили склад.' },
      { title: 'Задачи', body: '— Сделать прототип. Кто: разработчики' },
      { title: 'Идеи и вопросы на анализ', body: 'не упоминалось' },
      { title: 'Риски и открытые вопросы', body: 'не упоминалось' },
    ]);
  });
});

describe('copyText', () => {
  it('кладёт в буфер ровно переданный текст', async () => {
    const written: string[] = [];
    expect(await copyText(RESULT, { writeText: async (t) => void written.push(t) })).toBe(true);
    expect(written).toEqual([RESULT]);
  });

  it('если нет права на буфер (iframe) — запасной путь', async () => {
    const legacy: string[] = [];
    const ok = await copyText('текст', {
      writeText: () => Promise.reject(new Error('NotAllowedError')),
      legacyCopy: (t) => {
        legacy.push(t);
        return true;
      },
    });
    expect(ok).toBe(true);
    expect(legacy).toEqual(['текст']);
  });

  it('не получилось нигде — false, без исключения', async () => {
    expect(await copyText('т', {})).toBe(false);
    expect(await copyText('т', { writeText: () => Promise.reject(new Error('x')), legacyCopy: () => false })).toBe(false);
    expect(
      await copyText('т', {
        legacyCopy: () => {
          throw new Error('x');
        },
      }),
    ).toBe(false);
  });
});

describe('экран и редьюсер', () => {
  it('isActive: в очереди и выполняется', () => {
    expect(isActive(runView({ status: 'queued' }))).toBe(true);
    expect(isActive(runView({ status: 'running' }))).toBe(true);
    expect(isActive(runView())).toBe(false);
    expect(isActive(null)).toBe(false);
  });

  it('новый запуск очищает прогон и ошибку и пересоздаёт форму', () => {
    const state = screenReducer(screenReducer(initialState, { type: 'polled', run: runView() }), { type: 'failed', message: 'сбой' });
    expect(state.run?.id).toBe('run-1');
    expect(state.error).toBe('сбой');
    expect(screenReducer(state, { type: 'reset' })).toEqual({ run: null, error: null, formKey: 1 });
  });

  it('выбор прогона из истории показывает его и снимает ошибку', () => {
    const state = screenReducer({ ...initialState, error: 'сбой' }, { type: 'selected', run: runView({ id: 'old' }) });
    expect(state).toMatchObject({ error: null, run: { id: 'old' } });
    expect(screenReducer(state, { type: 'started' }).error).toBeNull();
  });
});
