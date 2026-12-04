import { describe, expect, it } from 'vitest';
import { asString, asStringArray, chatJson, extractJson } from '../src/llmJson';
import { fakeLlm } from './helpers';

const opts = { model: 'smart' as const, temperature: 0, maxTokens: 100, signal: new AbortController().signal };

describe('extractJson', () => {
  it('берёт объект из обёртки ```json и пояснений', () => {
    expect(extractJson('Вот ответ:\n```json\n{"a": 1}\n```')).toEqual({ a: 1 });
  });

  it('чинит ответ, оборванный по лимиту токенов', () => {
    expect(extractJson('{"summary": ["раз", "два"], "tasks": [{"what": "дело"')).toEqual({ summary: ['раз', 'два'], tasks: [{ what: 'дело' }] });
  });

  it('без объекта — null', () => {
    expect(extractJson('нет json')).toBeNull();
  });
});

describe('chatJson', () => {
  it('просит json, модель и температуру явно', async () => {
    const llm = fakeLlm([{ ok: true }]);
    expect(await chatJson(llm, [{ role: 'user', content: 'x' }], opts)).toEqual({ ok: true, value: { ok: true } });
    expect(llm.calls[0]).toMatchObject({ model: 'smart', json: true, temperature: 0, maxTokens: 100 });
  });

  it('повторяет вызов после неразобранного ответа', async () => {
    const llm = fakeLlm(['мусор', { ok: 1 }]);
    const result = await chatJson(llm, [], { ...opts, retries: 1 });
    expect(result.ok).toBe(true);
    expect(llm.calls).toHaveLength(2);
  });

  it('без повторов возвращает причину, а не бросает', async () => {
    expect(await chatJson(fakeLlm(['мусор']), [], opts)).toEqual({ ok: false, reason: 'ответ модели не удалось разобрать' });
    expect(await chatJson(fakeLlm([new Error('LLM-шлюз вернул 503: x')]), [], opts)).toEqual({ ok: false, reason: 'ошибка обращения к модели (HTTP 503)' });
  });

  it('недоступная модель — ok: false без вызова', async () => {
    const llm = fakeLlm([{}], false);
    expect(await chatJson(llm, [], opts)).toEqual({ ok: false, reason: 'языковая модель недоступна' });
    expect(llm.calls).toHaveLength(0);
  });
});

describe('asString / asStringArray', () => {
  it('сжимает пробелы, режет длину, игнорирует не строки', () => {
    expect(asString('  а \n  б ')).toBe('а б');
    expect(asString(5)).toBe('');
    expect(asString('абвгд', 3)).toBe('абв');
    expect(asStringArray(['а', '', 3, ' б '])).toEqual(['а', 'б']);
    expect(asStringArray('нет')).toEqual([]);
    expect(asStringArray(['а', 'б', 'в'], 2)).toEqual(['а', 'б']);
  });
});
