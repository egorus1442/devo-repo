import { describe, expect, it } from 'vitest';
import { extractJson } from '../src/llmJson';
import { assignProviders, computePause, createPrivacyChecker, shuffleDifferent } from '../src/privacy';
import { DRONES_TOPIC } from './helpers';

const concepts = [
  ['дрон', 'беспилот', 'drone', 'uav'],
  ['оборон', 'defense', 'захист'],
  ['украин', 'ukraine', 'україн'],
  ['европ', 'europe', 'європ'],
];

describe('createPrivacyChecker', () => {
  const checker = createPrivacyChecker(DRONES_TOPIC, concepts);

  it('отклоняет вопрос с темой целиком и вопрос с большинством концептов', () => {
    expect(checker.check(DRONES_TOPIC).ok).toBe(false);
    expect(checker.check('оборона от дронов в Украине и Европе').ok).toBe(false);
  });

  it('пропускает узкий вопрос', () => {
    expect(checker.check('jammer systems small UAS').ok).toBe(true);
    expect(checker.check('Prozorro закупівля засобів РЕБ').ok).toBe(true);
  });

  it('для темы из одного слова требует аспект', () => {
    const single = createPrivacyChecker('Дроны', [['дрон', 'drone']]);
    expect(single.check('дроны').ok).toBe(false);
    expect(single.check('дроны военное применение').ok).toBe(true);
  });
});

describe('shuffleDifferent и assignProviders', () => {
  it('порядок всегда отличается от исходного', () => {
    const items = [1, 2, 3, 4, 5];
    for (const seed of [0, 0.5, 0.999]) expect(shuffleDifferent(items, () => seed)).not.toEqual(items);
  });

  it('два сервиса получают поровну', () => {
    const assigned = assignProviders(21, 2);
    expect(assigned.filter((p) => p === 0)).toHaveLength(11);
    expect(assigned.filter((p) => p === 1)).toHaveLength(10);
  });
});

describe('computePause', () => {
  it('сжимает паузу, когда времени мало', () => {
    expect(computePause(() => 1, 10, 100_000, 2_000)).toBeGreaterThan(1_000);
    expect(computePause(() => 1, 10, 25_000, 2_000)).toBe(500);
    expect(computePause(() => 1, 10, 1_000, 2_000)).toBe(300);
  });
});

describe('extractJson', () => {
  it('достаёт объект из обёртки и закрывает оборванный ответ', () => {
    expect(extractJson('```json\n{"a":[1,2],"b":"x}"}\n```')).toEqual({ a: [1, 2], b: 'x}' });
    expect(extractJson('{"facts":[{"text":"один","sources":[1]},{"te')).toEqual({ facts: [{ text: 'один', sources: [1] }] });
    expect(extractJson('нет json')).toBeNull();
  });
});
