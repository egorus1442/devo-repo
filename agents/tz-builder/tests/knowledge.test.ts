import { describe, expect, it } from 'vitest';
import {
  CHECKLIST,
  FORBIDDEN_PATTERNS,
  REQUIRED_ITEMS,
  SCENARIO_LIBRARY,
  TECH_TERMS,
  TZ_TEMPLATE,
  WORDING_RULES,
  checklistFor,
  checklistItem,
  findTechTerms,
  matchDomains,
} from '../src/knowledge/index.js';
import { SECTION_ORDER } from '../src/types.js';

const hits = (text: string): boolean =>
  FORBIDDEN_PATTERNS.some((entry) => new RegExp(entry.pattern, 'iu').test(text));

describe('шаблон ТЗ', () => {
  it('ровно 11 разделов с номерами 1..11', () => {
    expect(TZ_TEMPLATE.map((section) => section.num)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(new Set(TZ_TEMPLATE.map((section) => section.key)).size).toBe(11);
    expect(TZ_TEMPLATE.every((section) => section.title && section.description)).toBe(true);
  });
});

describe('чек-лист', () => {
  it('у каждого раздела интервью 2–5 пунктов и есть обязательный', () => {
    for (const id of SECTION_ORDER) {
      const items = checklistFor(id);
      expect(items.length, id).toBeGreaterThanOrEqual(2);
      expect(items.length, id).toBeLessThanOrEqual(5);
      expect(items.some((item) => item.required), id).toBe(true);
    }
  });

  it('ключи уникальны и начинаются с id раздела', () => {
    const keys = CHECKLIST.map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const item of CHECKLIST) {
      expect(item.key.startsWith(`${item.section}.`), item.key).toBe(true);
      expect(item.question.length).toBeGreaterThan(0);
      expect(item.doneWhen.length).toBeGreaterThan(0);
    }
  });

  it('в scenarios не меньше 3 обязательных пунктов, включая нештатный', () => {
    const required = checklistFor('scenarios').filter((item) => item.required);
    expect(required.length).toBeGreaterThanOrEqual(3);
    expect(required.some((item) => item.key === 'scenarios.exception')).toBe(true);
  });

  it('хелперы согласованы', () => {
    expect(checklistItem('scenarios.main')?.section).toBe('scenarios');
    expect(checklistItem('нет.такого')).toBeUndefined();
    expect(REQUIRED_ITEMS.every((item) => item.required)).toBe(true);
    expect(REQUIRED_ITEMS.length).toBe(CHECKLIST.filter((item) => item.required).length);
  });
});

describe('библиотека сценариев', () => {
  it('10 областей, в каждой не меньше 3 сценариев со стрелками', () => {
    expect(SCENARIO_LIBRARY).toHaveLength(10);
    for (const domain of SCENARIO_LIBRARY) {
      expect(domain.scenarios.length, domain.id).toBeGreaterThanOrEqual(3);
      expect(domain.keywords.length, domain.id).toBeGreaterThanOrEqual(5);
      for (const scenario of domain.scenarios) {
        expect(scenario.includes('→'), `${domain.id}: ${scenario}`).toBe(true);
        expect(scenario.startsWith('Когда'), `${domain.id}: ${scenario}`).toBe(true);
      }
    }
  });

  it('matchDomains узнаёт области', () => {
    expect(matchDomains('бот для поддержки клиентов интернет-магазина').map((d) => d.id)).toContain('support');
    expect(matchDomains('онбординг новых сотрудников').map((d) => d.id)).toContain('hr');
    expect(matchDomains('абвгд')).toEqual([]);
    expect(matchDomains('поддержка клиентов, заказ, доставка', 1)).toHaveLength(1);
  });
});

describe('правила формулировок и термины', () => {
  it('8–12 правил', () => {
    expect(WORDING_RULES.length).toBeGreaterThanOrEqual(8);
    expect(WORDING_RULES.length).toBeLessThanOrEqual(12);
  });

  it('findTechTerms находит термины', () => {
    const names = findTechTerms('нужен RAG и webhook в CRM').map((term) => term.term);
    expect(names).toContain('RAG');
    expect(names).toContain('webhook');
    expect(findTechTerms('клиент пишет, что драгоценности пришли')).toEqual([]);
    expect(TECH_TERMS.length).toBeGreaterThanOrEqual(15);
    expect(TECH_TERMS.length).toBeLessThanOrEqual(25);
    for (const term of TECH_TERMS) {
      for (const pattern of term.patterns) expect(() => new RegExp(pattern, 'i')).not.toThrow();
    }
  });
});

describe('запреты ТЗ', () => {
  it('все паттерны компилируются с флагами iu', () => {
    for (const entry of FORBIDDEN_PATTERNS) expect(() => new RegExp(entry.pattern, 'iu')).not.toThrow();
  });

  it.each([
    'разработка займёт 3 недели',
    'стоимость внедрения 500 000 руб',
    'рекомендуем использовать LangChain и PostgreSQL',
    'всё заработает с первого раза',
    'бюджет проекта составит 2 млн',
    'сделаем за 2 недели',
    'срок разработки — месяц',
    'гарантируем результат',
    'точность 100% точности',
  ])('срабатывает: %s', (text) => {
    expect(hits(text)).toBe(true);
  });

  it.each([
    'первый ответ клиенту не позже 30 секунд',
    'время ответа не более 30 секунд',
    'менеджер перезванивает в течение 3 рабочих дней',
    'компенсация 10% от стоимости заказа',
    'компенсация 500 руб при задержке доставки',
    'интеграция с CRM amoCRM и 1С',
    'интеграция с Bitrix24',
    'бот работает в Telegram',
    'доля обращений без человека не ниже 60%',
  ])('не срабатывает: %s', (text) => {
    expect(hits(text)).toBe(false);
  });
});
