import { describe, expect, it } from 'vitest';
import { EMPTY_BLOCK, HEADINGS, isDigestEmpty, renderDigest } from '../src/render';
import type { Digest } from '../src/types';

const empty: Digest = { empty: false, summary: [], tasks: [], ideas: [], risks: [], unclear: [], questions: [] };

describe('renderDigest', () => {
  it('всегда выдаёт ровно четыре блока в заданном порядке', () => {
    const text = renderDigest({ ...empty, summary: ['Раз.'] });
    const blocks = text.split('\n\n');
    expect(blocks).toHaveLength(4);
    expect(blocks.map((b) => b.split('\n')[0])).toEqual([HEADINGS.summary, HEADINGS.tasks, HEADINGS.ideas, HEADINGS.risks]);
    expect(Object.values(HEADINGS)).toEqual(['Резюме', 'Задачи', 'Идеи и вопросы на анализ', 'Риски и открытые вопросы']);
  });

  it('пустые блоки помечены «не упоминалось»', () => {
    const text = renderDigest({ ...empty, summary: ['Раз.'] });
    expect(text).toBe(`Резюме\nРаз.\n\nЗадачи\n${EMPTY_BLOCK}\n\nИдеи и вопросы на анализ\n${EMPTY_BLOCK}\n\nРиски и открытые вопросы\n${EMPTY_BLOCK}`);
    expect(EMPTY_BLOCK).toBe('не упоминалось');
  });

  it('резюме — предложения в один абзац', () => {
    expect(renderDigest({ ...empty, summary: ['Первое.', 'Второе.', 'Третье.'] })).toContain('Резюме\nПервое. Второе. Третье.');
  });

  it('задача: кто и срок только если названы', () => {
    const text = renderDigest({
      ...empty,
      tasks: [
        { what: 'Сделать прототип.', who: 'разработчики', due: 'до конца месяца' },
        { what: 'Проверить сроки', who: 'закупка', due: null },
        { what: 'Позвонить', who: null, due: 'в пятницу' },
        { what: 'Проверить интеграцию', who: null, due: null },
      ],
    });
    expect(text).toContain('— Сделать прототип. Кто: разработчики. Срок: до конца месяца\n');
    expect(text).toContain('— Проверить сроки. Кто: закупка\n');
    expect(text).toContain('— Позвонить. Срок: в пятницу\n');
    expect(text).toMatch(/— Проверить интеграцию$/m);
    expect(text).not.toMatch(/Проверить интеграцию\. (Кто|Срок)/);
  });

  it('неясные места и вопросы стоят в конце четвёртого блока', () => {
    const text = renderDigest({ ...empty, risks: ['Сдвиг пилота.'], unclear: ['Начало оборвано'], questions: ['Какой срок?'] });
    const last = text.split('\n\n')[3];
    expect(last).toBe('Риски и открытые вопросы\n— Сдвиг пилота\n— Неясно: Начало оборвано\n— Уточнить: Какой срок?');
  });

  it('вопросы без рисков не дают пометку «не упоминалось» в четвёртом блоке', () => {
    expect(renderDigest({ ...empty, questions: ['Что с бюджетом?'] }).split('\n\n')[3]).toBe('Риски и открытые вопросы\n— Уточнить: Что с бюджетом?');
  });

  it('не делит результат по адресатам', () => {
    const text = renderDigest({ ...empty, summary: ['Раз.'], tasks: [{ what: 'Дело', who: 'закупка', due: null }] });
    expect(text).not.toMatch(/Для |Сообщение для|Коллегам/);
  });
});

describe('isDigestEmpty', () => {
  it('пуст, если empty=true или все блоки пусты', () => {
    expect(isDigestEmpty({ ...empty, empty: true, summary: ['Раз.'] })).toBe(true);
    expect(isDigestEmpty(empty)).toBe(true);
  });

  it('не пуст, если есть хотя бы вопрос или неясное место', () => {
    expect(isDigestEmpty({ ...empty, questions: ['Что?'] })).toBe(false);
    expect(isDigestEmpty({ ...empty, unclear: ['Обрыв'] })).toBe(false);
  });
});
