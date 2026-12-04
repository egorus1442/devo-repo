import { describe, expect, it } from 'vitest';
import { guardDigest, normalize, numbersIn } from '../src/guard';
import type { Digest } from '../src/types';

const base: Digest = { empty: false, summary: [], tasks: [], ideas: [], risks: [], unclear: [], questions: [] };
const SOURCE = 'Разработчикам до конца месяца сделать прототип учёта остатков. Закупщики проверяют сроки поставки сканеров. Хватит ли бюджета на второй квартал? Три сканера уже есть.';

const guard = (patch: Partial<Digest>, source = SOURCE) => guardDigest({ ...base, ...patch }, source);

describe('normalize', () => {
  it('приводит регистр, ё и пунктуацию', () => {
    expect(normalize('  Учёт, ОСТАТКОВ!  ')).toBe('учет остатков');
  });
});

describe('numbersIn', () => {
  it('понимает цифры, римские цифры и числительные словами', () => {
    expect([...numbersIn('2 квартал')]).toEqual([2]);
    expect([...numbersIn('II квартал')]).toEqual([2]);
    expect([...numbersIn('второй квартал')]).toEqual([2]);
    expect([...numbersIn('три сканера')]).toEqual([3]);
    expect([...numbersIn('до 15 марта, пятнадцать человек')].sort()).toEqual([15]);
  });

  it('не принимает обычные слова за числа', () => {
    expect(numbersIn('требуя вторник пятница столы им ми').size).toBe(0);
    // «один/одно» — ещё и местоимение («одно из решений»): не считаем числом.
    expect(numbersIn('одно из решений, один из вариантов').size).toBe(0);
  });
});

describe('guardDigest: исполнитель и срок', () => {
  const task = (who: string | null, due: string | null) => ({ what: 'Сделать прототип учёта остатков', who, due });

  it('оставляет названных во входе (по основе слова)', () => {
    const { digest, dropped } = guard({ tasks: [task('разработчики', 'до конца месяца')] });
    expect(digest.tasks[0]).toMatchObject({ who: 'разработчики', due: 'до конца месяца' });
    expect(dropped).toEqual([]);
  });

  it('обнуляет исполнителя, которого нет во входе', () => {
    const { digest, dropped } = guard({ tasks: [task('Иван Петров', null)] });
    expect(digest.tasks[0]).toMatchObject({ who: null });
    expect(dropped).toEqual([{ field: 'tasks.who', value: 'Иван Петров' }]);
  });

  it('обнуляет срок, которого нет во входе, даже если слова обычные', () => {
    expect(guard({ tasks: [task(null, 'в пятницу')] }).digest.tasks[0]?.due).toBeNull();
    expect(guard({ tasks: [task(null, 'через 2 недели')] }).digest.tasks[0]?.due).toBeNull();
  });

  it('частично совпавшую формулировку считает выдумкой', () => {
    expect(guard({ tasks: [task('отдел закупок', null)] }).digest.tasks[0]?.who).toBeNull();
  });

  it('сама задача остаётся, если выдумано только who/due', () => {
    expect(guard({ tasks: [task('Иван', '1 января')] }).digest.tasks).toHaveLength(1);
  });
});

describe('guardDigest: числа', () => {
  it('выбрасывает пункты с числом, которого нет во входе', () => {
    const { digest, dropped } = guard({
      summary: ['Обсудили прототип.', 'Бюджет составит 500 тысяч.'],
      ideas: ['Нанять 7 человек'],
      risks: ['Сдвиг на 3 месяца'],
      questions: ['Хватит ли 90 дней?'],
      tasks: [{ what: 'Закупить 40 сканеров', who: null, due: null }],
    });
    expect(digest.summary).toEqual(['Обсудили прототип.']);
    expect(digest.ideas).toEqual([]);
    expect(digest.risks).toEqual(['Сдвиг на 3 месяца']); // «три» во входе словами
    expect(digest.questions).toEqual([]);
    expect(digest.tasks).toEqual([]);
    expect(dropped.map((d) => d.field)).toEqual(expect.arrayContaining(['summary', 'ideas', 'questions', 'tasks']));
  });

  it('число из слов и цифр во входе считает совпавшим («второй» = 2 = II)', () => {
    const { digest } = guard({ risks: ['Хватит ли бюджета на 2 квартал', 'Бюджет на II кв.'], ideas: ['Купить три сканера'] });
    expect(digest.risks).toHaveLength(2);
    expect(digest.ideas).toHaveLength(1);
  });

  it('цифры, написанные во входе, остаются', () => {
    const { digest } = guard({ summary: ['Релиз 15 марта.'] }, 'Релиз назначен на 15 марта.');
    expect(digest.summary).toEqual(['Релиз 15 марта.']);
  });
});

describe('guardDigest: чистка', () => {
  it('убирает пустые строки и дубли, не трогая порядок', () => {
    const { digest } = guard({ ideas: ['Продавать модуль', '  ', 'продавать модуль!', 'Другая идея'] });
    expect(digest.ideas).toEqual(['Продавать модуль', 'Другая идея']);
  });

  it('не мутирует вход и сохраняет флаг empty', () => {
    const input: Digest = { ...base, empty: true, ideas: ['Идея'] };
    const copy = structuredClone(input);
    expect(guardDigest(input, SOURCE).digest.empty).toBe(true);
    expect(input).toEqual(copy);
  });
});
