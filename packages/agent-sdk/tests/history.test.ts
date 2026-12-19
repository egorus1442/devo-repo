import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestContext } from '../src/testing.js';

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const env = { OFFICE_AGENT_TOKEN: 'internal-token', OFFICE_LLM_URL: 'http://example.test', TEST_KEY: 'hidden-value' };
  const ctx = createTestContext({ env, manifest: { secrets: [{ key: 'TEST_KEY', description: 'test' }] } });
  const calls: RequestInit[] = [];
  const script = { title: 'Итог', code: 'RESULT = {"total": 30}', formula: 'n * price' };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push(init);
    if (url.endsWith('metrics')) return Response.json({ ok: true });
    return Response.json({ choices: [{ message: { content: JSON.stringify(script) } }] });
  }));
  return { ctx, calls, script };
}

describe('Журнал расчётов', () => {
  it('привязывает модель и вычисление к запуску, передаёт формулу и код, скрывает секреты', async () => {
    const { ctx, calls, script } = setup();
    const data = { total: 30 };
    vi.spyOn(ctx.tools, 'runPython').mockResolvedValue({ ok: true, result: data, stdout: '', stderr: '', timedOut: false });
    const result = await ctx.compute.calculate({ task: 'Цена hidden-value', parameters: { n: 3, price: 10, password: 'abc' } });
    expect(result.data).toEqual(data);
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(new Headers(call.headers).get('x-office-run')).toBe(ctx.runId);
    expect(JSON.parse(String(calls[1]!.body))).toMatchObject({ id: 'compute', ok: true,
      calculation: { ...script, task: 'Цена [скрыто]', parameters: { n: 3, price: 10, password: '[скрыто]' }, data } });
  });
  it('регистрирует только один вызов при повторе и не включает stderr', async () => {
    const { ctx, calls, script } = setup();
    vi.spyOn(ctx.tools, 'runPython').mockResolvedValue({ ok: false, stdout: '', stderr: 'private error', timedOut: false });
    await expect(ctx.compute.calculate({ task: 'Ошибка' })).rejects.toThrow();
    expect(calls).toHaveLength(3);
    const body = String(calls.at(-1)!.body);
    expect(JSON.parse(body)).toMatchObject({ id: 'compute', ok: false, calculation: { ...script, task: 'Ошибка' } });
    expect(body).not.toContain('private error');
  });
  it('возвращает вычисленный результат даже при отказе журнала', async () => {
    const { ctx } = setup();
    vi.spyOn(ctx.tools, 'runPython').mockImplementation(async () => {
      vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
      return { ok: true, result: 30, stdout: '', stderr: '', timedOut: false };
    });
    expect((await ctx.compute.calculate({ task: 'Итог' })).data).toEqual({ result: 30 });
  });
});
