import { describe, expect, it } from 'vitest';
import type { AgentLlm } from '@office/agent-sdk';
import { createBudget } from '../src/budget';
import { createInitialState } from '../src/graph';
import { normalizeInput } from '../src/input';
import type { EvidencePrefix, ToolExecutionContext } from '../src/tools/types';
import { weatherTool } from '../src/tools/weather';
import type { TaskSpec } from '../src/types';
import { makeDeps, testContext } from './helpers';

const stubLlm: AgentLlm = {
  available: true,
  async chat() {
    return '{}';
  },
  async chatRaw() {
    throw new Error('unused');
  },
};

function buildWeatherCtx(handler: (url: string, opts?: { timeoutMs?: number }) => Promise<Response>): {
  tc: ToolExecutionContext;
  spec: TaskSpec;
} {
  const baseCtx = testContext();
  const ctx = {
    ...baseCtx,
    tools: {
      ...baseCtx.tools,
      fetch: handler as unknown as typeof baseCtx.tools.fetch,
    },
  };
  const settings = normalizeInput({ topic: 'Проверка метеоусловий по маршруту' });
  const spec: TaskSpec = {
    mode: 'investigation',
    originalTopic: settings.topic,
    objective: settings.topic,
    knownFacts: [],
    attachments: [],
    clarifications: [],
    skippedClarification: false,
    assumptions: [],
    notes: [],
  };
  const state = createInitialState(spec, settings);
  const counts: Record<EvidencePrefix, number> = { S: 0, C: 0, E: 0 };
  const tc: ToolExecutionContext = {
    ctx,
    deps: makeDeps({ providers: [], llm: stubLlm }),
    spec,
    settings,
    budget: createBudget(Date.now, ctx.signal),
    signal: ctx.signal,
    state,
    nextEvidenceId: (p) => `${p}${++counts[p]}`,
    progress: () => {},
    log: () => {},
  };
  return { tc, spec };
}

describe('weatherTool', () => {
  it('слепой фильтр отсекает секретный текст, лишние поля и hypothesisIds из URL и зажимает окно до 14 суток', async () => {
    const urls: string[] = [];
    const { tc, spec } = buildWeatherCtx(async (url) => {
      urls.push(url);
      return new Response(
        JSON.stringify({ hourly: { time: ['2024-02-01T00:00'], temperature_2m: [1], relative_humidity_2m: [70], wind_speed_10m: [4] } }),
        { status: 200 },
      );
    });
    const clean = weatherTool.blindInput(
      {
        lat: 50.450129, lon: 30.523489, dateFrom: '2024-02-01', dateTo: '2024-03-10',
        location: 'Секретный объект Альфа https://secret.internal/x', notes: 'Борт 42', hypothesisIds: ['H1', 'SECRET'],
      },
      spec,
      tc.state,
    );
    expect(clean).toEqual({ lat: 50.4501, lon: 30.5235, dateFrom: '2024-02-01', dateTo: '2024-02-15', hypothesisIds: ['H1'] });
    expect(() => weatherTool.blindInput({ lat: 95, lon: 30, dateFrom: '2024-02-01' }, spec, tc.state)).toThrow();

    const res = await weatherTool.run(clean, tc);
    expect(res.status).toBe('ok');
    expect(urls[0]).toContain('https://historical-forecast-api.open-meteo.com/v1/forecast?');
    expect(urls[0]).toContain('latitude=50.4501&longitude=30.5235&start_date=2024-02-01&end_date=2024-02-15');
    expect(urls[0]).not.toMatch(/Альфа|secret|Борт|H1/i);
  });

  it('рассчитывает высотный профиль 100–3000 м, срез hourUtc, риск обледенения high и создаёт улику E1', async () => {
    const { tc, spec } = buildWeatherCtx(async () =>
      new Response(
        JSON.stringify({
          hourly: {
            time: ['2024-11-10T06:00', '2024-11-10T12:00'],
            temperature_2m: [2, 4], relative_humidity_2m: [80, 70], cloud_cover: [90, 80], precipitation: [0.4, 0.8],
            visibility: [4500, 8000], freezing_level_height: [1100, 1300],
            wind_speed_10m: [5, 7], wind_direction_10m: [270, 280], wind_gusts_10m: [9, 12],
            wind_speed_120m: [9, 11], wind_direction_120m: [275, 285],
            temperature_850hPa: [-6, -4], relative_humidity_850hPa: [92, 88], wind_speed_850hPa: [16, 20], wind_direction_850hPa: [290, 300],
            temperature_700hPa: [-14, -12], relative_humidity_700hPa: [60, 55], wind_speed_700hPa: [24, 26], wind_direction_700hPa: [300, 310],
          },
        }),
        { status: 200 },
      ),
    );
    const clean = weatherTool.blindInput({ lat: 49.99, lon: 36.23, dateFrom: '2024-11-10', hourUtc: 6, hypothesisIds: ['H2'] }, spec, tc.state);
    const res = await weatherTool.run(clean, tc);
    expect(res.status).toBe('ok');
    expect(res.summary).toContain('[E1]');
    expect(res.evidence[0]?.id).toBe('E1');
    expect(res.evidence[0]?.kind).toBe('weather');
    expect(res.evidence[0]?.hypothesisIds).toEqual(['H2']);
    expect(res.evidence[0]?.data?.icingRisk).toBe('high');
    const profile = res.evidence[0]?.data?.altitudeProfile as Array<{ level: string; icingRisk: string; windMaxMs: number }>;
    expect(profile.find((p) => p.level === '850hPa')).toMatchObject({ icingRisk: 'high', windMaxMs: 20 });
    expect(profile.find((p) => p.level === '700hPa')).toMatchObject({ windMaxMs: 26 });
    expect(res.evidence[0]?.data?.hourSlice).toMatchObject({ hourUtc: 6, icingRisk: 'high' });
  });

  it('выполняет фолбэк на archive-api при не-200 ответе и возвращает status=error без падения при сбое API', async () => {
    const calledUrls: string[] = [];
    const { tc, spec } = buildWeatherCtx(async (url) => {
      calledUrls.push(url);
      if (url.includes('historical-forecast-api.open-meteo.com')) {
        return new Response('upstream unavailable', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          hourly: {
            time: ['2023-05-15T00:00', '2023-05-15T01:00'],
            temperature_2m: [10, 11], relative_humidity_2m: [65, 60],
            cloud_cover: [30, 25], precipitation: [0, 0],
            wind_speed_10m: [4, 5], wind_direction_10m: [180, 190], wind_gusts_10m: [7, 8],
            wind_speed_100m: [9, 10], wind_direction_100m: [185, 195],
          },
        }),
        { status: 200 },
      );
    });
    const clean = weatherTool.blindInput({ lat: 48.5, lon: 35.0, dateFrom: '2023-05-15' }, spec, tc.state);
    const okRes = await weatherTool.run(clean, tc);
    expect(okRes.status).toBe('ok');
    expect(calledUrls).toHaveLength(2);
    expect(calledUrls[1]).toContain('https://archive-api.open-meteo.com/v1/archive?');
    expect(okRes.evidence[0]?.data).toMatchObject({ endpoint: 'archive', usedFallback: true });

    const { tc: failTc } = buildWeatherCtx(async () => {
      throw new Error('network timeout');
    });
    const failRes = await weatherTool.run(clean, failTc);
    expect(failRes.status).toBe('error');
    expect(failRes.evidence).toEqual([]);
  });
});
