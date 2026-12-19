import type { RunView } from '@office/office-ui';
import { describe, expect, it } from 'vitest';
import { parseMarkdown } from '../ui/mdParse';
import {
  answerKey,
  answerText,
  draftFiles,
  fileLabel,
  initialState,
  isReplyReflected,
  parseChatFeed,
  pickOptions,
  resultHeadline,
  runTitle,
  screenReducer,
  sectionLabel,
  stageLabel,
  stageSteps,
  visibleFiles,
} from '../ui/state';

const run = (over: Partial<RunView> = {}): RunView => ({
  id: 'r1',
  status: 'needs_input',
  progress: { percent: 10, text: '' },
  logs: [],
  output: null,
  error: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});

describe('этапы и шапка', () => {
  const feed = (raw: Record<string, unknown>) => parseChatFeed({ messages: [], progress: 100, ...raw })!;

  it('лента без новых полей: этап из статуса, счётчиков нет', () => {
    const f = feed({ status: 'review' });
    expect(f.stage).toBe('review');
    expect(f.followup).toBeNull();
    expect(f.openQuestions).toEqual({ total: 0, blockers: 0 });
  });

  it('этап открытых вопросов: текущий шаг со счётчиком, интервью позади', () => {
    const f = feed({ stage: 'followup', followup: { total: 5, done: 1 }, openQuestions: { total: 6, blockers: 2 } });
    const steps = stageSteps(f, run());
    expect(steps.map((s) => s.state)).toEqual(['done', 'current', 'todo', 'todo']);
    expect(steps[1]!.detail).toBe('2 из 5');
    expect(stageLabel(f, run()).text).toBe('Открытые вопросы · 2 из 5');
  });

  it('этап не понадобился — так и подписан; готовый прогон — все шаги пройдены', () => {
    const f = feed({ stage: 'review', draftVersion: 2 });
    expect(stageSteps(f, run({ status: 'running' }))[1]!.detail).toBe('Не понадобились');
    const done = stageSteps(f, run({ status: 'done', output: { status: 'Подтверждено' } }));
    expect(done.every((s) => s.state === 'done')).toBe(true);
    expect(done[3]!.detail).toBe('Подтверждено');
  });

  it('заголовок хода агента доходит до UI', () => {
    const f = feed({ messages: [{ role: 'agent', title: ' Открытый вопрос 2 из 5 · Метрики ', text: '', question: 'Какой порог?' }] });
    expect(f.messages[0]!.title).toBe('Открытый вопрос 2 из 5 · Метрики');
  });

  it('заголовок прогона — задача из входа, файлы версии — PDF первым', () => {
    expect(runTitle(run({ input: { task: '  Бот  для\nподдержки ' } }))).toBe('Бот для поддержки');
    expect(runTitle(run({ input: { previous: 'ТЗ_v1.md' } }))).toBe('Продолжение ТЗ_v1.md');
    expect(draftFiles(['ТЗ_v2.md', 'ТЗ_v1.pdf', 'ТЗ_v2.pdf', 'ТЗ_v2.docx', 'chat.json'], 2)).toEqual(['ТЗ_v2.pdf', 'ТЗ_v2.docx', 'ТЗ_v2.md']);
  });
});

describe('parseChatFeed', () => {
  it('разбирает ленту и отбрасывает мусор', () => {
    const feed = parseChatFeed({
      messages: [
        { role: 'agent', text: 'Привет', question: 'Кто пользователи?', options: ['Все', '', 5] },
        { role: 'bogus', text: 'x' },
        { role: 'user', text: 'Менеджеры' },
      ],
      sections: [{ id: 'problem', title: 'Проблема', status: 'done' }, { id: 'users', title: 'Пользователи', status: 'wat' }, {}],
      progress: 140,
      draftMarkdown: '',
      status: 'review',
    });
    expect(feed?.messages).toHaveLength(2);
    expect(feed?.messages[0]?.options).toEqual(['Все']);
    expect(feed?.sections.map((s) => s.status)).toEqual(['done', 'todo']);
    expect(feed?.progress).toBe(100);
    expect(feed?.draftMarkdown).toBeNull();
    expect(feed?.status).toBe('review');
  });
  it('не объект — null', () => {
    expect(parseChatFeed(null)).toBeNull();
    expect(parseChatFeed('x')).toBeNull();
  });
});

describe('файлы и подписи', () => {
  it('скрывает chat.json и output.json', () => {
    expect(visibleFiles(['chat.json', 'output.json', 'tz_v1.md', 'tz_v1.pdf'])).toEqual(['tz_v1.md', 'tz_v1.pdf']);
    expect(visibleFiles(undefined)).toEqual([]);
  });
  it('подписи файлов', () => {
    expect(fileLabel('a.pdf')).toContain('PDF');
    expect(fileLabel('a.docx')).toContain('DOCX');
    expect(fileLabel('a.md')).toContain('Markdown');
    expect(fileLabel('changelog.md')).toContain('История');
  });
  it('подписи разделов', () => {
    expect(sectionLabel('done')).toBe('готово');
    expect(sectionLabel('in_progress')).toBe('в работе');
    expect(sectionLabel('open')).toBe('открытые вопросы');
    expect(sectionLabel('todo')).toBe('впереди');
  });
});

describe('варианты ответа', () => {
  const feed = parseChatFeed({ messages: [{ role: 'agent', text: '', question: 'q', options: ['Да', 'Нет'] }] });
  it('из вопроса прогона', () => {
    const r = run({ questions: [{ id: 'answer', question: 'q', options: ['Подтверждаю', 'Нужны правки', 'Подтверждаю'] }] });
    expect(pickOptions(r, feed)).toEqual(['Подтверждаю', 'Нужны правки']);
    expect(answerKey(r)).toBe('answer');
  });
  it('из последнего сообщения агента, если у вопроса нет вариантов', () => {
    expect(pickOptions(run({ questions: [{ id: 'q1', question: 'q' }] }), feed)).toEqual(['Да', 'Нет']);
    expect(answerKey(run({ questions: [{ id: 'q1', question: 'q' }] }))).toBe('q1');
  });
  it('вне needs_input вариантов нет', () => {
    expect(pickOptions(run({ status: 'running' }), feed)).toEqual([]);
  });
  it('текст ответа с файлами и отражение в ленте', () => {
    expect(answerText(' да ', [])).toBe('да');
    expect(answerText('', ['a.pdf'])).toBe('📎 a.pdf');
    expect(isReplyReflected(feed, 1)).toBe(false);
    expect(isReplyReflected(feed, 0)).toBe(true);
  });
});

describe('результат и редьюсер', () => {
  it('статус и версия', () => {
    expect(resultHeadline({ status: 'Подтверждено', version: '2' })).toBe('Подтверждено, версия 2');
    expect(resultHeadline(null)).toBe('');
  });
  it('редьюсер', () => {
    const polled = screenReducer(initialState, { type: 'polled', run: run() });
    expect(polled.run?.id).toBe('r1');
    expect(screenReducer(polled, { type: 'reset' })).toEqual({ run: null, error: null, formKey: 1 });
  });
});

describe('parseMarkdown', () => {
  it('заголовки, списки, таблицы', () => {
    const blocks = parseMarkdown('# ТЗ\n\nТекст **жирный**\n\n- a\n- b\n\n| A | B |\n|---|---|\n| 1 | 2 |\n');
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'list', 'table']);
    const table = blocks[3];
    expect(table?.type === 'table' && table.rows).toHaveLength(1);
  });
});
