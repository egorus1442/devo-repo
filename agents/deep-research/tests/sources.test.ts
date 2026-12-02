import { describe, expect, it } from 'vitest';
import { cleanSnippet } from '../src/extract';
import { createRedactor } from '../src/redact';
import { cleanDomain, detectLanguage, domainsForGroup, isAllowedUrl, normalizeUrl, rateSource, SourceRegistry } from '../src/sources';

describe('URL и стоп-лист', () => {
  it('нормализует URL для дедупликации', () => {
    expect(normalizeUrl('http://www.Example.org/a/?utm_source=x&b=1#top')).toBe(normalizeUrl('https://example.org/a?b=1'));
    expect(normalizeUrl('https://example.org/a/')).toBe('example.org/a');
  });

  it('не пускает платные, логин-страницы и не-http', () => {
    for (const url of ['https://www.sciencedirect.com/x', 'https://link.springer.com/a', 'https://x.com/a', 'https://example.org/login', 'ftp://example.org/a', 'https://127.0.0.1/a']) {
      expect(isAllowedUrl(url), url).toBe(false);
    }
    expect(isAllowedUrl('https://arxiv.org/abs/1')).toBe(true);
    expect(isAllowedUrl('https://t.me/s/channel')).toBe(true);
  });

  it('домены группы без платных; домены модели проходят фильтр формата', () => {
    expect(domainsForGroup('science', ['brave1.gov.ua'])[0]).toBe('brave1.gov.ua');
    expect(cleanDomain('https://www.RUSI.org/x')).toBe('rusi.org');
    expect(cleanDomain('sciencedirect.com')).toBeNull();
    expect(cleanDomain('не домен')).toBeNull();
  });
});

describe('SourceRegistry', () => {
  const from = { group: 'web' as const, lang: 'en', question: 0 };

  it('сливает дубли по URL и по заголовку в одном домене, сохраняя связи', () => {
    const reg = new SourceRegistry();
    const a = reg.add({ url: 'https://example.org/a?utm_medium=x', title: 'Counter-drone nets in Ukraine', snippet: 'short' }, from)!;
    const b = reg.add({ url: 'http://www.example.org/a/', title: 'Other', snippet: 'a much longer snippet' }, { ...from, question: 1 })!;
    const c = reg.add({ url: 'https://example.org/copy', title: 'counter-drone nets in ukraine', snippet: '' }, { ...from, question: 2 })!;
    expect(b).toBe(a);
    expect(c).toBe(a);
    expect(a.foundBy).toEqual([0, 1, 2]);
    expect(a.snippet).toBe('a much longer snippet');
    expect(reg.all()).toHaveLength(1);
    expect(reg.add({ url: 'https://www.jstor.org/x', title: 'x', snippet: '' }, from)).toBeNull();
  });

  it('определяет язык источника по символам', () => {
    expect(detectLanguage('Захист від дронів і ґрунт', 'ru')).toBe('uk');
    expect(detectLanguage('Защита от дронов', 'en')).toBe('ru');
    expect(detectLanguage('Drone defence', 'uk')).toBe('en');
    expect(detectLanguage('Drohnenabwehr', 'de')).toBe('de');
  });
});

describe('rateSource', () => {
  it('ставит оценку по домену и группе', () => {
    expect(rateSource({ domain: 'mod.gov.ua', group: 'thinktank' }).level).toBe('высокая');
    expect(rateSource({ domain: 'patents.google.com', group: 'patents' }).level).toBe('высокая');
    expect(rateSource({ domain: 'arxiv.org', group: 'science' }).level).toBe('средняя');
    expect(rateSource({ domain: 't.me', group: 'telegram' }).level).toBe('низкая');
    expect(rateSource({ domain: 'someblog.example', group: 'web' }).level).toBe('низкая');
    expect(rateSource({ domain: 'unknown.example', group: 'procurement' }).level).toBe('средняя');
  });
});

describe('cleanSnippet и redact', () => {
  it('чистит разметку и обрезает по границе предложения', () => {
    const cleaned = cleanSnippet('Title: Заголовок\n# Тема\n[ссылка](https://x.org) текст. ' + 'Слово '.repeat(80));
    expect(cleaned).not.toContain('Title:');
    expect(cleaned).not.toContain('https://');
    expect(cleaned.length).toBeLessThanOrEqual(310);
  });

  it('маскирует значения секретов и шаблоны ключей', () => {
    const r = createRedactor(['supersecretvalue']);
    expect(r.text('ключ supersecretvalue и tvly-abcdefgh1234 и Bearer abcdefgh12345 и password: hunter22')).toBe('ключ [скрыто] и [скрыто] и [скрыто] и [скрыто]');
    expect(r.deep({ a: ['supersecretvalue'], n: 1 })).toEqual({ a: ['[скрыто]'], n: 1 });
  });
});
