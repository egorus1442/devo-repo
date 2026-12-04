import { createTestContext } from '@office/agent-sdk/testing';
import { describe, expect, it } from 'vitest';
import { handler } from '../src/handler';
import { parseDigest, runDigest } from '../src/digest';
import { type Deps, DigestError, type Transcriber } from '../src/types';
import { digestJson, exampleText, fakeLlm, type FakeLlm, noTranscriber, transcript, wav } from './helpers';

const NOTE = 'Разработчики до конца месяца делают прототип учёта остатков. Закупка проверяет сроки поставки сканеров.';

function deps(llm: FakeLlm, transcriber: Transcriber = noTranscriber): Deps & { transcriberCreated: () => number } {
  let created = 0;
  return {
    llm,
    transcriber: () => {
      created += 1;
      return transcriber;
    },
    transcriberCreated: () => created,
  };
}

const typical = digestJson({
  summary: ['Обсуждали прототип учёта остатков и поставку сканеров.'],
  tasks: [{ what: 'Сделать прототип учёта остатков', who: 'разработчики', due: 'до конца месяца' }],
});

describe('текстовый вход', () => {
  it('один вызов smart с json и temperature 0; результат из четырёх блоков', async () => {
    const llm = fakeLlm([typical]);
    const ctx = createTestContext();
    const out = await runDigest({ text: NOTE }, ctx, deps(llm));
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]).toMatchObject({ model: 'smart', json: true, temperature: 0 });
    expect(llm.calls[0]!.user).toContain(`<<<ИСТОЧНИК\n[Текст]\n${NOTE}\nИСТОЧНИК>>>`);
    expect(out.result.split('\n\n').map((b) => b.split('\n')[0])).toEqual(['Резюме', 'Задачи', 'Идеи и вопросы на анализ', 'Риски и открытые вопросы']);
    expect(out.result).toContain('— Сделать прототип учёта остатков. Кто: разработчики. Срок: до конца месяца');
    expect(out.result).toContain('Идеи и вопросы на анализ\nне упоминалось');
    expect(out.result).toContain('Риски и открытые вопросы\nне упоминалось');
  });

  it('текст без аудио: нет расшифровки и замечаний, распознаватель не создаётся', async () => {
    const d = deps(fakeLlm([typical]));
    const out = await runDigest({ text: NOTE }, createTestContext(), d);
    expect(out).not.toHaveProperty('transcript');
    expect(out).not.toHaveProperty('notice');
    expect(d.transcriberCreated()).toBe(0);
  });

  it('прогресс доходит до 100', async () => {
    const ctx = createTestContext();
    await runDigest({ text: NOTE }, ctx, deps(fakeLlm([typical])));
    expect(ctx.progressLog.at(-1)?.percent).toBe(100);
  });

  it('текст из примеров приёмки обрабатывается без ошибок', async () => {
    for (const id of ['01-typical-text', '02-messy-fragments', '03-long-text']) {
      const llm = fakeLlm([digestJson({ summary: ['Кратко.'], questions: ['Что именно?'] })]);
      const out = await runDigest({ text: exampleText(id) }, createTestContext(), deps(llm));
      expect(out.result).toContain('Резюме\nКратко.');
      expect(llm.calls[0]!.user).toContain(exampleText(id));
    }
  });
});

describe('защита от выдумок', () => {
  it('исполнитель, срок и числа, которых нет во входе, в результат не попадают', async () => {
    const llm = fakeLlm([
      digestJson({
        summary: ['Обсуждали прототип.', 'Бюджет составит 500 тысяч.'],
        tasks: [{ what: 'Проверить сроки поставки сканеров', who: 'Иван Петров', due: '15 марта' }],
      }),
    ]);
    const ctx = createTestContext();
    const out = await runDigest({ text: NOTE }, ctx, deps(llm));
    expect(out.result).toContain('— Проверить сроки поставки сканеров\n');
    expect(out.result).not.toMatch(/Иван|Петров|15|500|марта/);
    expect(ctx.logs.join('\n')).toContain('Убрано как не подтверждённое входом');
    // Пользователь видит, что часть пунктов исключена: Иван Петров, 15 марта, «500 тысяч».
    expect(out.notice).toContain('Часть пунктов исключена как не подтверждённая записью или текстом (3)');
  });

  it('числа словами во входе подтверждают цифры в результате, замечания об исключённом нет', async () => {
    const note = 'До двадцатого согласовать смету. Сорок ноутбуков купить. Бюджет миллион.';
    const llm = fakeLlm([
      digestJson({
        summary: ['Бюджет 1 млн.'],
        tasks: [
          { what: 'Согласовать смету', who: null, due: 'до 20 числа' },
          { what: 'Купить 40 ноутбуков', who: null, due: null },
        ],
      }),
    ]);
    const out = await runDigest({ text: note }, createTestContext(), deps(llm));
    expect(out.result).toContain('Срок: до 20 числа');
    expect(out.result).toContain('Купить 40 ноутбуков');
    expect(out.result).toContain('Бюджет 1 млн');
    expect(out).not.toHaveProperty('notice');
  });

  it('исполнитель и срок из входа остаются', async () => {
    const out = await runDigest({ text: NOTE }, createTestContext(), deps(fakeLlm([typical])));
    expect(out.result).toContain('Кто: разработчики. Срок: до конца месяца');
  });
});

describe('обрывочный вход', () => {
  it('неясные места и вопросы попадают в четвёртый блок', async () => {
    const llm = fakeLlm([digestJson({ summary: ['Речь о сроке.'], unclear: ['Начало про Иванова оборвано'], questions: ['Какой срок?'] })]);
    const out = await runDigest({ text: 'так, по Иванову... нет, по договору, короче срок.' }, createTestContext(), deps(llm));
    const last = out.result.split('\n\n')[3];
    expect(last).toContain('— Неясно: Начало про Иванова оборвано');
    expect(last).toContain('— Уточнить: Какой срок?');
  });

  it('количество неясных мест и вопросов ограничено', async () => {
    const many = Array.from({ length: 9 }, (_, i) => `Вопрос ${'абвгдежзи'[i]}`);
    const llm = fakeLlm([digestJson({ summary: ['Кратко.'], questions: many, unclear: many })]);
    const out = await runDigest({ text: NOTE }, createTestContext(), deps(llm));
    expect(out.result.match(/Уточнить:/g)).toHaveLength(4);
    expect(out.result.match(/Неясно:/g)).toHaveLength(4);
  });
});

describe('ошибки', () => {
  it('пустой ввод — ошибка без обращения к модели', async () => {
    const llm = fakeLlm([typical]);
    await expect(runDigest({ text: '  ' }, createTestContext(), deps(llm))).rejects.toThrow('Пустой ввод');
    expect(llm.calls).toHaveLength(0);
  });

  it('модель сообщила, что содержания нет — ошибка, результат не выдумывается', async () => {
    const run = runDigest({ text: 'э-э, ну вот' }, createTestContext(), deps(fakeLlm([digestJson({ empty: true, summary: ['Выдумка.'] })])));
    await expect(run).rejects.toThrow('Во входе не нашлось содержания');
  });

  it('все блоки пусты после проверки — ошибка', async () => {
    const run = runDigest({ text: NOTE }, createTestContext(), deps(fakeLlm([digestJson({ summary: ['Бюджет 500 тысяч.'] })])));
    await expect(run).rejects.toBeInstanceOf(DigestError);
  });

  it('LLM недоступна — понятная ошибка', async () => {
    await expect(runDigest({ text: NOTE }, createTestContext(), deps(fakeLlm([typical], false)))).rejects.toThrow('Языковая модель офиса недоступна');
  });

  it('сбой модели — ошибка с причиной, один повтор перед отказом', async () => {
    const llm = fakeLlm([new Error('LLM-шлюз вернул 503: x')]);
    await expect(runDigest({ text: NOTE }, createTestContext(), deps(llm))).rejects.toThrow('Не удалось собрать сообщение: ошибка обращения к модели (HTTP 503)');
    expect(llm.calls).toHaveLength(2);
  });

  it('неразбираемый ответ после повтора — ошибка', async () => {
    await expect(runDigest({ text: NOTE }, createTestContext(), deps(fakeLlm(['не json'])))).rejects.toThrow('ответ модели не удалось разобрать');
  });

  it('публичный handler без LLM-шлюза возвращает ошибку, а не эхо', async () => {
    await expect(handler({ text: NOTE }, createTestContext())).rejects.toThrow('Языковая модель офиса недоступна');
  });
});

describe('сжатие результата', () => {
  const longNote = `${NOTE} `.repeat(8);
  const verbose = digestJson({
    summary: ['Длинное предложение о прототипе учёта остатков и сканерах.', 'Второе.', 'Третье.'],
    tasks: [{ what: 'Сделать прототип учёта остатков', who: 'разработчики', due: null }],
    // Три пункта по ~300 символов: длина одного пункта ограничена 400, а результат должен выйти заметно длиннее лимита.
    risks: ['а', 'б', 'в'].map((x) => `${x}: ${'Задержка поставки сканеров может сдвинуть сроки по прототипу. '.repeat(4)}`),
  });

  it('длинный результат: вызывается проход fast, принимается более короткий', async () => {
    const shorter = { ...verbose, risks: ['Задержка сканеров', 'Сдвиг сроков', 'Срыв прототипа'] };
    const llm = fakeLlm([verbose, shorter]);
    const ctx = createTestContext();
    const out = await runDigest({ text: longNote }, ctx, deps(llm));
    expect(llm.calls.map((c) => c.model)).toEqual(['smart', 'fast']);
    expect(out.result).toContain('Задержка сканеров');
    expect(out.result.length).toBeLessThan(longNote.length);
    expect(ctx.logs.join('\n')).toMatch(/Сокращение 1: \d+ → \d+ символов, принято/);
  });

  it('сжатие отклоняется, если пропала задача, резюме или стало не короче', async () => {
    for (const bad of [{ ...verbose, tasks: [], risks: ['Мало'] }, { ...verbose, summary: ['Кратко.'], risks: ['Мало'] }, { ...verbose }]) {
      const llm = fakeLlm([verbose, bad]);
      const ctx = createTestContext();
      const out = await runDigest({ text: longNote }, ctx, deps(llm));
      expect(out.result).toContain('Сделать прототип учёта остатков');
      expect(out.result).toContain('Длинное предложение');
      expect(ctx.logs.join('\n')).toContain('отклонено');
    }
  });

  it('сбой сжатия не ломает прогон: остаётся исходный результат', async () => {
    const llm = fakeLlm([verbose, new Error('LLM-шлюз вернул 500: x')]);
    const out = await runDigest({ text: longNote }, createTestContext(), deps(llm));
    expect(out.result).toContain('Длинное предложение');
  });

  it('короткий результат не сжимается', async () => {
    const llm = fakeLlm([typical]);
    await runDigest({ text: longNote }, createTestContext(), deps(llm));
    expect(llm.calls).toHaveLength(1);
  });
});

describe('аудио', () => {
  const clip = wav({ seconds: 2 });

  it('текст и два аудио дают один вызов модели и один общий результат', async () => {
    const seen: Array<{ samples: number; queuedSec?: number }> = [];
    const transcriber: Transcriber = {
      transcribe: async (audio, opts) => {
        seen.push({ samples: audio.samples.length, queuedSec: opts.queuedSec });
        return transcript({ text: `Расшифровка ${seen.length}.` });
      },
    };
    const llm = fakeLlm([digestJson({ summary: ['Кратко.'] })]);
    const ctx = createTestContext({ inputFiles: { 'a.wav': clip, 'recording-1.webm': clip } });
    // webm-запись подменяем wav-содержимым: формат определяется по байтам, не по расширению.
    const out = await runDigest({ text: NOTE, audio1: 'a.wav', audio2: 'recording-1.webm' }, ctx, deps(llm, transcriber));
    expect(llm.calls).toHaveLength(1);
    const prompt = llm.calls[0]!.user;
    expect(prompt).toContain('[Текст]');
    expect(prompt).toContain('[Файл «a.wav»]\nРасшифровка 1.');
    expect(prompt).toContain('[Запись с микрофона 1]\nРасшифровка 2.');
    expect(out.transcript).toBe('Файл «a.wav»\nРасшифровка 1.\n\nЗапись с микрофона 1\nРасшифровка 2.');
    expect(seen.map((s) => s.samples)).toEqual([32000, 32000]);
    expect(seen[0]!.queuedSec).toBeCloseTo(2, 2);
    expect(seen[1]!.queuedSec).toBe(0);
  });

  it('только аудио, без текста', async () => {
    const llm = fakeLlm([digestJson({ summary: ['Кратко.'] })]);
    const ctx = createTestContext({ inputFiles: { 'a.wav': clip } });
    const out = await runDigest({ audio1: 'a.wav' }, ctx, deps(llm, { transcribe: async () => transcript() }));
    expect(out.result).toContain('Резюме\nКратко.');
    expect(llm.calls[0]!.user).not.toContain('[Текст]');
  });

  it('неразборчивые места попадают в замечания', async () => {
    const llm = fakeLlm([digestJson({ summary: ['Кратко.'], unclear: ['Обрыв [неразборчиво 00:01–00:02]'] })]);
    const ctx = createTestContext({ inputFiles: { 'a.wav': clip } });
    const t = transcript({ text: 'Начало. [неразборчиво 00:01–00:02]', unclearCount: 2 });
    const out = await runDigest({ audio1: 'a.wav' }, ctx, deps(llm, { transcribe: async () => t }));
    expect(out.notice).toContain('неразборчивые места (2)');
    expect(out.result).toContain('Неясно: Обрыв [неразборчиво 00:01–00:02]');
  });

  it('запись без речи — ошибка, модель не вызывается', async () => {
    const llm = fakeLlm([typical]);
    const ctx = createTestContext({ inputFiles: { 'a.wav': clip } });
    const run = runDigest({ audio1: 'a.wav' }, ctx, deps(llm, { transcribe: async () => transcript({ text: '', noSpeech: true }) }));
    await expect(run).rejects.toThrow('В записи не найдено разборчивой речи');
    expect(llm.calls).toHaveLength(0);
  });

  it('несколько записей без речи — ошибка во множественном числе', async () => {
    const ctx = createTestContext({ inputFiles: { 'a.wav': clip, 'b.wav': clip } });
    const run = runDigest({ audio1: 'a.wav', audio2: 'b.wav' }, ctx, deps(fakeLlm([typical]), { transcribe: async () => transcript({ text: '', noSpeech: true }) }));
    await expect(run).rejects.toThrow('Ни в одной из записей');
  });

  it('речи нет только в одном файле: результат есть, замечание называет файл', async () => {
    let n = 0;
    const transcriber: Transcriber = {
      transcribe: async () => (n++ === 0 ? transcript({ text: '', noSpeech: true }) : transcript({ text: 'Есть речь.' })),
    };
    const ctx = createTestContext({ inputFiles: { 'a.wav': clip, 'b.wav': clip } });
    const out = await runDigest({ audio1: 'a.wav', audio2: 'b.wav' }, ctx, deps(fakeLlm([digestJson({ summary: ['Кратко.'] })]), transcriber));
    expect(out.notice).toBe('Файл «a.wav»: разборчивой речи не найдено.');
    expect(out.transcript).toBe('Файл «b.wav»\nЕсть речь.');
  });

  it('текст остаётся источником, даже если в записи нет речи', async () => {
    const ctx = createTestContext({ inputFiles: { 'a.wav': clip } });
    const out = await runDigest({ text: NOTE, audio1: 'a.wav' }, ctx, deps(fakeLlm([typical]), { transcribe: async () => transcript({ text: '', noSpeech: true }) }));
    expect(out.result).toContain('Резюме');
    expect(out.notice).toContain('разборчивой речи не найдено');
    expect(out).not.toHaveProperty('transcript');
  });

  it('суммарно длиннее 20 минут — честная ошибка до распознавания и без вызова модели', async () => {
    const long = wav({ seconds: 700, rate: 8000 });
    const llm = fakeLlm([typical]);
    const d = deps(llm);
    const ctx = createTestContext({ inputFiles: { 'a.wav': long, 'b.wav': long } });
    const run = runDigest({ audio1: 'a.wav', audio2: 'b.wav' }, ctx, d);
    await expect(run).rejects.toThrow(/больше 20 минут.*разделите/s);
    expect(llm.calls).toHaveLength(0);
    expect(d.transcriberCreated()).toBe(0);
  });

  it('одна запись длиннее 20 минут — тоже ошибка', async () => {
    const ctx = createTestContext({ inputFiles: { 'long.wav': wav({ seconds: 1210, rate: 8000 }) } });
    await expect(runDigest({ audio1: 'long.wav' }, ctx, deps(fakeLlm([typical])))).rejects.toThrow('больше 20 минут');
  });

  it('неподдерживаемый формат отвергается до чтения файла', async () => {
    const ctx = createTestContext({ inputFiles: { 'song.flac': clip } });
    await expect(runDigest({ audio1: 'song.flac' }, ctx, deps(fakeLlm([typical])))).rejects.toThrow('«song.flac» не поддерживается');
  });

  it('файл, не найденный среди загруженных, и не-аудио содержимое дают понятные ошибки', async () => {
    await expect(runDigest({ audio1: 'нет.m4a' }, createTestContext(), deps(fakeLlm([typical])))).rejects.toThrow('файл не найден среди загруженных');
    const ctx = createTestContext({ inputFiles: { 'x.wav': 'просто текст' } });
    await expect(runDigest({ audio1: 'x.wav' }, ctx, deps(fakeLlm([typical])))).rejects.toThrow('файл не удалось прочитать как аудио');
  });

  it('ошибка распознавателя (нет модели) доходит до пользователя как есть', async () => {
    const ctx = createTestContext({ inputFiles: { 'a.wav': clip } });
    const failing: Transcriber = { transcribe: () => Promise.reject(new DigestError('Распознавание речи недоступно: модель не установлена. Текстовый ввод работает.')) };
    await expect(runDigest({ audio1: 'a.wav' }, ctx, deps(fakeLlm([typical]), failing))).rejects.toThrow('модель не установлена');
  });

  it('отменённый прогон не доходит до распознавания', async () => {
    const controller = new AbortController();
    controller.abort();
    const ctx = { ...createTestContext({ inputFiles: { 'a.wav': clip } }), signal: controller.signal };
    await expect(runDigest({ audio1: 'a.wav' }, ctx, deps(fakeLlm([typical]), { transcribe: async () => transcript() }))).rejects.toThrow();
  });
});

describe('parseDigest', () => {
  it('приводит ответ модели к форме Digest и обнуляет «пустые» значения who/due', () => {
    const parsed = parseDigest({
      empty: 'да',
      summary: ['А.', 5, ''],
      tasks: [{ what: 'Дело', who: 'не указан', due: null }, { what: '' }, 'Строкой', 7, { what: 'Ещё', who: 'null', due: ' в пятницу ' }],
      ideas: 'не массив',
      risks: ['Р'],
    });
    expect(parsed).toEqual({
      empty: false,
      summary: ['А.'],
      tasks: [
        { what: 'Дело', who: null, due: null },
        { what: 'Строкой', who: null, due: null },
        { what: 'Ещё', who: null, due: 'в пятницу' },
      ],
      ideas: [],
      risks: ['Р'],
      unclear: [],
      questions: [],
    });
  });

  it('empty считается true только для булева true', () => {
    expect(parseDigest({ empty: true }).empty).toBe(true);
  });
});
