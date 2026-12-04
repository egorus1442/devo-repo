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
  });

  it('«один/одна/одно» — число во входе, но в результате одиночное не проверяется (местоимение)', () => {
    expect([...numbersIn('один ноутбук')]).toEqual([1]);
    expect(numbersIn('одно из решений', false).size).toBe(0);
    expect([...numbersIn('двадцать один', false)]).toEqual([21]);
  });

  it('разбирает числительные 13–19 и десятки 40–90', () => {
    const cases: Array<[string, number]> = [
      ['тринадцать', 13], ['четырнадцати', 14], ['шестнадцать', 16], ['семнадцать', 17], ['восемнадцать', 18], ['девятнадцати', 19],
      ['сорок', 40], ['сорока', 40], ['пятьдесят', 50], ['шестьдесят', 60], ['семьдесят', 70], ['восемьдесят', 80], ['девяносто', 90],
      ['двести', 200], ['триста', 300], ['пятьсот', 500], ['девятьсот', 900],
    ];
    for (const [word, value] of cases) expect([...numbersIn(word)], word).toEqual([value]);
  });

  it('склеивает составные и порядковые числительные', () => {
    expect([...numbersIn('двадцать пять')]).toEqual([25]);
    expect([...numbersIn('до двадцать пятого')]).toEqual([25]);
    expect([...numbersIn('до двадцатого')]).toEqual([20]);
    expect([...numbersIn('сто двадцать три')]).toEqual([123]);
    expect([...numbersIn('триста сорок пятый')]).toEqual([345]);
    expect([...numbersIn('тридцать первого мая')]).toEqual([31]);
    expect([...numbersIn('пять тысяч')]).toEqual([5000]);
    expect([...numbersIn('две тысячи двести')]).toEqual([2200]);
  });

  it('понимает «миллион», «млн» и тысячи цифрами', () => {
    expect([...numbersIn('бюджет миллион')]).toEqual([1_000_000]);
    expect([...numbersIn('1 млн')]).toEqual([1_000_000]);
    expect([...numbersIn('500 тыс.')]).toEqual([500_000]);
    expect([...numbersIn('пятьсот тысяч')]).toEqual([500_000]);
  });

  it('не склеивает соседние числа и числа через границу предложения', () => {
    expect([...numbersIn('два три')].sort()).toEqual([2, 3]);
    expect([...numbersIn('двадцать. Пять человек')].sort((a, b) => a - b)).toEqual([5, 20]);
  });
});

describe('guardDigest: исполнитель и срок', () => {
  const task = (who: string | null, due: string | null, what = 'Сделать прототип учёта остатков') => ({ what, who, due });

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

  it('обнуляет короткие выдуманные имя и срок («Ян», «в мае»)', () => {
    const { digest, dropped } = guard({ tasks: [task('Ян', 'в мае')] });
    expect(digest.tasks[0]).toMatchObject({ who: null, due: null });
    expect(dropped.map((d) => d.field)).toEqual(['tasks.who', 'tasks.due']);
    for (const who of ['ИТ', 'АХО', 'Ира', 'Ся']) expect(guard({ tasks: [task(who, null)] }).digest.tasks[0]?.who, who).toBeNull();
    for (const due of ['мая', 'в мае', 'до мая']) expect(guard({ tasks: [task(null, due)] }).digest.tasks[0]?.due, due).toBeNull();
  });

  it('оставляет короткие имя и срок, названные во входе', () => {
    const source = 'Ян проверит сметы до мая. Ира и ИТ готовят доступы.';
    const { digest, dropped } = guard({ tasks: [task('Ян', 'до мая'), task('Ира', null, 'Проверить сметы'), task('ИТ', null, 'Подготовить доступы')] }, source);
    expect(digest.tasks[0]).toMatchObject({ who: 'Ян', due: 'до мая' });
    expect(digest.tasks[1]?.who).toBe('Ира');
    expect(digest.tasks[2]?.who).toBe('ИТ');
    expect(dropped).toEqual([]);
    // падежная форма: «Яна», «в мае» по слову «мая»
    expect(guard({ tasks: [task('Ян', 'в мае')] }, 'Яна просили закончить к концу мая').digest.tasks[0]).toMatchObject({ who: 'Ян', due: 'в мае' });
  });

  it('не принимает «олег» за «оле» (префикс короткого слова входа)', () => {
    expect(guard({ tasks: [task('Олег', null)] }, 'Оле нужно подготовить прототип.').digest.tasks[0]?.who).toBeNull();
    expect(guard({ tasks: [task('Олег', null)] }, 'Олегу нужно подготовить прототип.').digest.tasks[0]?.who).toBe('Олег');
  });

  it('предлоги в сроке не проверяются, остальные слова — все', () => {
    expect(guard({ tasks: [task(null, 'до конца месяца')] }).digest.tasks[0]?.due).toBe('до конца месяца');
    expect(guard({ tasks: [task(null, 'до конца года')] }).digest.tasks[0]?.due).toBeNull();
  });

  it('срок и исполнитель с числом: «25-го» подтверждается словесным «двадцать пятого»', () => {
    const source = 'Нужно успеть до двадцать пятого, отделу закупок.';
    expect(guard({ tasks: [task('отделу закупок', 'до 25-го')] }, source).digest.tasks[0]).toMatchObject({ who: 'отделу закупок', due: 'до 25-го' });
    expect(guard({ tasks: [task(null, 'до 26-го')] }, source).digest.tasks[0]?.due).toBeNull();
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
    // В задаче вырезается только число: она сама остаётся.
    expect(digest.tasks).toEqual([{ what: 'Закупить сканеров', who: null, due: null }]);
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

describe('guardDigest: числа словами во входе', () => {
  const SPOKEN = 'до двадцатого согласовать смету, сорок ноутбуков купить. Бюджет миллион. Один из рисков — тринадцать человек в отпуске.';

  it('не теряет названные сроки, задачи и риски, которые модель записала цифрами', () => {
    const { digest, dropped } = guard(
      {
        tasks: [{ what: 'Купить 40 ноутбуков', who: null, due: 'до 20 числа' }],
        risks: ['Бюджет 1 млн', '13 человек в отпуске'],
      },
      SPOKEN,
    );
    expect(digest.tasks).toEqual([{ what: 'Купить 40 ноутбуков', who: null, due: 'до 20 числа' }]);
    expect(digest.risks).toEqual(['Бюджет 1 млн', '13 человек в отпуске']);
    expect(dropped).toEqual([]);
  });

  it('вход «один»: цифра 1 в результате подтверждена', () => {
    expect(guard({ ideas: ['Взять 1 ноутбук'] }, 'Взять один ноутбук на пробу.').digest.ideas).toHaveLength(1);
  });

  it('одиночное «один» в результате не считается числом', () => {
    expect(guard({ ideas: ['Одно из решений — аутсорс'] }, 'Обсудили аутсорс.').digest.ideas).toHaveLength(1);
  });

  it('слово, похожее на числительное, но не разобранное, не делает пункт выдумкой', () => {
    expect(guard({ risks: ['Заказ на двадцатипятитысячный тираж'] }, 'Заказ большой.').digest.risks).toHaveLength(1);
  });
});

describe('guardDigest: неподтверждённое число в задаче', () => {
  it('вырезает только число, задача остаётся, и об этом сообщается в dropped', () => {
    const { digest, dropped } = guard({ tasks: [{ what: 'Купить 40 сканеров к 25-му числу', who: null, due: null }] });
    expect(digest.tasks).toEqual([{ what: 'Купить сканеров к числу', who: null, due: null }]);
    expect(dropped).toEqual([{ field: 'tasks', value: 'Купить 40 сканеров к 25-му числу' }]);
  });

  it('оставляет подтверждённые числа в той же задаче', () => {
    const { digest } = guard({ tasks: [{ what: 'Закупить 3 сканера и 40 стеллажей', who: null, due: null }] });
    expect(digest.tasks[0]?.what).toBe('Закупить 3 сканера и стеллажей');
  });

  it('если от задачи ничего не осталось, она убирается', () => {
    const { digest, dropped } = guard({ tasks: [{ what: '40', who: null, due: null }] });
    expect(digest.tasks).toEqual([]);
    expect(dropped).toHaveLength(1);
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
