import { describe, expect, it } from 'vitest';
import { guessLanguages, normalizeInput, parseLanguages } from '../src/input';
import { finalizePlan, MANDATORY_GROUPS, parseRawPlan, type RawPlan } from '../src/plan';
import { createPrivacyChecker } from '../src/privacy';
import { DRONES_TOPIC, fakeLlm } from './helpers';

const concepts = [
  ['дрон', 'беспилот', 'drone', 'uav', 'uas'],
  ['оборон', 'defense', 'защита'],
  ['украин', 'ukraine', 'україн'],
  ['европ', 'europe', 'європ'],
];

async function modelPlan(): Promise<RawPlan> {
  const text = await fakeLlm().chat([{ role: 'system', content: 'Ты — планировщик' }, { role: 'user', content: DRONES_TOPIC }]);
  return parseRawPlan(JSON.parse(text) as Record<string, unknown>);
}

function expectValid(plan: ReturnType<typeof finalizePlan>, topic: string, concept = concepts) {
  const checker = createPrivacyChecker(topic, concept);
  for (const q of plan.questions) expect(checker.check(q.text), q.text).toEqual({ ok: true });
  expect(new Set(plan.questions.map((q) => q.text.toLowerCase())).size).toBe(plan.questions.length);
  for (const lang of plan.languages) expect(plan.questions.filter((q) => q.lang === lang).length).toBeGreaterThanOrEqual(2);
  for (const group of MANDATORY_GROUPS) expect(plan.questions.some((q) => q.group === group), group).toBe(true);
}

describe('normalizeInput и языки', () => {
  it('подставляет глубину по умолчанию и число вопросов', () => {
    expect(normalizeInput({ topic: '  тема  ' })).toMatchObject({ topic: 'тема', depth: 'Краткая сводка и подробный отчёт', questionCount: 20 });
    expect(normalizeInput({ topic: 'x', depth: 'Краткая сводка' }).questionCount).toBe(15);
    expect(normalizeInput({ topic: 'x', depth: 'Максимально подробно' }).questionCount).toBe(25);
    expect(normalizeInput({ topic: 'x', depth: 'что-то левое' }).questionCount).toBe(20);
    expect(() => normalizeInput({ topic: '   ' })).toThrow('Тема');
  });

  it('разбирает языки словами и кодами, неизвестные запоминает', () => {
    expect(parseLanguages('Украинский, английский и русский').codes).toEqual(['uk', 'en', 'ru']);
    expect(parseLanguages('uk, EN').codes).toEqual(['uk', 'en']);
    expect(parseLanguages('English; клингонский')).toEqual({ codes: ['en'], unknown: ['клингонский'] });
    expect(parseLanguages('').codes).toEqual([]);
  });

  it('эвристика языков: Украина → uk и en, всегда не меньше двух', () => {
    const langs = guessLanguages(DRONES_TOPIC, 20);
    expect(langs).toEqual(expect.arrayContaining(['uk', 'en']));
    expect(guessLanguages('quantum dots', 20).length).toBeGreaterThanOrEqual(1);
  });
});

describe('finalizePlan', () => {
  it('план модели: 15–25 нейтральных вопросов, языки и группы покрыты', async () => {
    const settings = normalizeInput({ topic: DRONES_TOPIC });
    const plan = finalizePlan(await modelPlan(), settings);
    expect(plan.questions).toHaveLength(20);
    expect(plan.languages.length).toBeGreaterThanOrEqual(2);
    expect(plan.languages).toEqual(expect.arrayContaining(['uk', 'en']));
    expect(plan.extraDomains.thinktank).toContain('brave1.gov.ua');
    expectValid(plan, DRONES_TOPIC);
  });

  it('глубина задаёт число вопросов 15 / 20 / 25', async () => {
    const raw = await modelPlan();
    for (const [depth, n] of [['Краткая сводка', 15], ['Краткая сводка и подробный отчёт', 20], ['Максимально подробно', 25]] as const) {
      const plan = finalizePlan(raw, normalizeInput({ topic: DRONES_TOPIC, depth }));
      expect(plan.questions).toHaveLength(n);
    }
  });

  it('плохие вопросы (тема целиком, много концептов, дубли) заменяются', async () => {
    const raw = await modelPlan();
    raw.questions = [
      { text: DRONES_TOPIC, lang: 'ru', group: 'web' },
      { text: 'оборона от дронов в Украине и Европе', lang: 'ru', group: 'web' },
      { text: 'jammer systems small UAS', lang: 'en', group: 'web' },
      { text: 'Jammer systems small UAS', lang: 'en', group: 'web' },
    ];
    raw.reserve = [];
    const plan = finalizePlan(raw, normalizeInput({ topic: DRONES_TOPIC }));
    expect(plan.questions.length).toBeGreaterThanOrEqual(15);
    expect(plan.questions.map((q) => q.text)).not.toContain(DRONES_TOPIC);
    expectValid(plan, DRONES_TOPIC);
  });

  it('без модели строит план по шаблонам и честно об этом пишет', () => {
    const plan = finalizePlan(null, normalizeInput({ topic: DRONES_TOPIC }), 'языковая модель недоступна');
    expect(plan.questions.length).toBeGreaterThanOrEqual(15);
    expect(plan.notes.join(' ')).toContain('упрощённо');
    expectValid(plan, DRONES_TOPIC, []);
  });

  it('явные языки используются как есть и покрыты вопросами', async () => {
    const plan = finalizePlan(await modelPlan(), normalizeInput({ topic: DRONES_TOPIC, languages: 'украинский, польский' }));
    expect(plan.languages).toEqual(['uk', 'pl']);
    expect(plan.questions.every((q) => plan.languages.includes(q.lang))).toBe(true);
    expectValid(plan, DRONES_TOPIC);
  });

  it('тема из одного слова: допущение, широкие вопросы, ни одного «голого» слова', () => {
    const plan = finalizePlan(null, normalizeInput({ topic: 'Дроны', languages: 'русский, английский' }), 'языковая модель недоступна');
    expect(plan.assumptions.join(' ')).toContain('Дроны');
    expect(plan.questions.length).toBeGreaterThanOrEqual(15);
    expect(plan.questions.every((q) => q.text.trim().toLowerCase() !== 'дроны')).toBe(true);
    expectValid(plan, 'Дроны', [['дрон', 'drone']]);
  });
});
