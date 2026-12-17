import type { TaskSpec } from '../types';
import type { EvidenceItem, InvestigationState, ToolCallResult, ToolExecutionContext, ToolModule } from './types';

export type IcingRisk = 'low' | 'moderate' | 'high';

export type CleanWeatherArgs = {
  lat: number;
  lon: number;
  dateFrom: string;
  dateTo: string;
  hourUtc?: number;
  hypothesisIds: string[];
};

export interface AltitudeLevelSummary {
  level: string;
  altitudeM: number;
  tempMeanC: number | null;
  tempMinC: number | null;
  humidityMeanPct: number | null;
  humidityMaxPct: number | null;
  windMeanMs: number | null;
  windMaxMs: number | null;
  windDirectionDeg: number | null;
  icingRisk: IcingRisk;
}

interface LevelSpec {
  key: string;
  altitudeM: number;
  tempKey?: string;
  rhKey?: string;
  windKey: string;
  dirKey: string;
}

const DAY_MS = 86_400_000;
const MAX_WINDOW_DAYS = 14;
const HISTORICAL_FORECAST_CUTOFF = '2021-04-01';
const ICING_RANK: Record<IcingRisk, number> = { low: 0, moderate: 1, high: 2 };

const PRESSURE_LEVELS = [
  { key: '1000hPa', altitudeM: 110 },
  { key: '975hPa', altitudeM: 320 },
  { key: '925hPa', altitudeM: 760 },
  { key: '850hPa', altitudeM: 1500 },
  { key: '700hPa', altitudeM: 3000 },
] as const;

const FORECAST_HOURLY_VARS = [
  'temperature_2m', 'relative_humidity_2m', 'cloud_cover', 'precipitation',
  'visibility', 'freezing_level_height', 'wind_speed_10m', 'wind_direction_10m',
  'wind_gusts_10m', 'wind_speed_120m', 'wind_direction_120m',
  ...PRESSURE_LEVELS.flatMap(({ key }) => [
    `temperature_${key}`, `relative_humidity_${key}`, `wind_speed_${key}`, `wind_direction_${key}`,
  ]),
].join(',');

const ARCHIVE_HOURLY_VARS = [
  'temperature_2m', 'relative_humidity_2m', 'cloud_cover', 'precipitation',
  'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'wind_speed_100m', 'wind_direction_100m',
].join(',');

const LEVEL_SPECS: LevelSpec[] = [
  { key: '100m', altitudeM: 100, windKey: 'wind_speed_100m', dirKey: 'wind_direction_100m' },
  ...PRESSURE_LEVELS.slice(0, 1).map(({ key, altitudeM }) => ({
    key, altitudeM, tempKey: `temperature_${key}`, rhKey: `relative_humidity_${key}`, windKey: `wind_speed_${key}`, dirKey: `wind_direction_${key}`,
  })),
  { key: '120m', altitudeM: 120, windKey: 'wind_speed_120m', dirKey: 'wind_direction_120m' },
  ...PRESSURE_LEVELS.slice(1).map(({ key, altitudeM }) => ({
    key, altitudeM, tempKey: `temperature_${key}`, rhKey: `relative_humidity_${key}`, windKey: `wind_speed_${key}`, dirKey: `wind_direction_${key}`,
  })),
];

function parseFiniteNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseUtcDateMs(raw: unknown, field: string): number {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw new Error(`weather: некорректная дата ${field} (ожидается YYYY-MM-DD)`);
  }
  const y = Number(raw.slice(0, 4));
  const m = Number(raw.slice(5, 7));
  const d = Number(raw.slice(8, 10));
  const ms = Date.UTC(y, m - 1, d);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new Error(`weather: несуществующая календарная дата ${field}`);
  }
  return ms;
}

export function evaluateIcingRisk(tempC: number | null, rhPct: number | null): IcingRisk {
  if (tempC === null || rhPct === null) return 'low';
  if (tempC >= -15 && tempC <= 0 && rhPct >= 85) return 'high';
  if (tempC >= -20 && tempC <= 2 && rhPct >= 75) return 'moderate';
  return 'low';
}

const round1 = (n: number): number => Math.round(n * 10) / 10;
const round4 = (n: number): number => Math.round(n * 10_000) / 10_000;
const maxRisk = (a: IcingRisk, b: IcingRisk): IcingRisk => (ICING_RANK[b] > ICING_RANK[a] ? b : a);

function numSeries(hourly: Record<string, unknown>, key?: string): (number | null)[] {
  if (!key || !Array.isArray(hourly[key])) return [];
  return (hourly[key] as unknown[]).map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null));
}

function stats(series: (number | null)[]): { min: number | null; max: number | null; mean: number | null; sum: number | null } {
  const vals = series.filter((v): v is number => v !== null);
  if (vals.length === 0) return { min: null, max: null, mean: null, sum: null };
  const sum = vals.reduce((acc, v) => acc + v, 0);
  return {
    min: round1(Math.min(...vals)),
    max: round1(Math.max(...vals)),
    mean: round1(sum / vals.length),
    sum: round1(sum),
  };
}

function meanDirectionDeg(dirs: (number | null)[]): number | null {
  const vals = dirs.filter((v): v is number => v !== null);
  if (vals.length === 0) return null;
  let sinSum = 0;
  let cosSum = 0;
  for (const deg of vals) {
    const rad = (deg * Math.PI) / 180;
    sinSum += Math.sin(rad);
    cosSum += Math.cos(rad);
  }
  return Math.round(((Math.atan2(sinSum / vals.length, cosSum / vals.length) * 180) / Math.PI + 360) % 360);
}

function seriesIcingRisk(temps: (number | null)[], rhs: (number | null)[]): IcingRisk {
  let risk: IcingRisk = 'low';
  const len = Math.min(temps.length, rhs.length);
  for (let i = 0; i < len; i += 1) {
    risk = maxRisk(risk, evaluateIcingRisk(temps[i] ?? null, rhs[i] ?? null));
  }
  return risk;
}

export function blindWeatherInput(
  rawArgs: Record<string, unknown>,
  _spec?: TaskSpec,
  _state?: InvestigationState,
): CleanWeatherArgs {
  const raw = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const lat = parseFiniteNumber(raw.lat);
  if (lat === null || lat < -90 || lat > 90) {
    throw new Error('weather: некорректная широта lat (ожидается число от -90 до 90)');
  }
  const lon = parseFiniteNumber(raw.lon);
  if (lon === null || lon < -180 || lon > 180) {
    throw new Error('weather: некорректная долгота lon (ожидается число от -180 до 180)');
  }
  const fromMs = parseUtcDateMs(raw.dateFrom, 'dateFrom');
  const dateFrom = raw.dateFrom as string;
  const hasDateTo = raw.dateTo !== undefined && raw.dateTo !== null && raw.dateTo !== '';
  const rawToMs = hasDateTo ? parseUtcDateMs(raw.dateTo, 'dateTo') : fromMs;
  if (rawToMs < fromMs) {
    throw new Error('weather: dateTo не может быть раньше dateFrom');
  }
  const clampedToMs = Math.min(rawToMs, fromMs + MAX_WINDOW_DAYS * DAY_MS);
  const dateTo = new Date(clampedToMs).toISOString().slice(0, 10);

  let hourUtc: number | undefined;
  if (raw.hourUtc !== undefined && raw.hourUtc !== null && raw.hourUtc !== '') {
    const h = parseFiniteNumber(raw.hourUtc);
    if (h === null || !Number.isInteger(h) || h < 0 || h > 23) {
      throw new Error('weather: hourUtc должен быть целым числом от 0 до 23');
    }
    hourUtc = h;
  }

  const hypothesisIds = Array.isArray(raw.hypothesisIds)
    ? Array.from(new Set(raw.hypothesisIds.filter((id): id is string => typeof id === 'string' && /^H[1-9]$/.test(id))))
    : [];

  return {
    lat: round4(lat),
    lon: round4(lon),
    dateFrom,
    dateTo,
    ...(hourUtc !== undefined ? { hourUtc } : {}),
    hypothesisIds,
  };
}

function buildOpenMeteoUrl(baseUrl: string, args: CleanWeatherArgs, hourlyVars: string): string {
  return `${baseUrl}?latitude=${args.lat}&longitude=${args.lon}&start_date=${args.dateFrom}&end_date=${args.dateTo}&hourly=${hourlyVars}&wind_speed_unit=ms&timezone=UTC`;
}

export const weatherTool: ToolModule<Record<string, unknown>, CleanWeatherArgs> = {
  id: 'weather',
  title: 'Модуль архивной и высотной погоды',
  // Основной запрос и запасной в архив — по 25 с каждый.
  defaultTimeoutMs: 120_000,
  promptCard:
    '- weather (Модуль архивной и высотной погоды): сводка у земли, высотный профиль ветра/температуры/влажности (100–3000 м) и риск обледенения по координатам и дате (Open-Meteo, слепой числовой фильтр). args: { "lat": number, "lon": number, "dateFrom": "YYYY-MM-DD", "dateTo"?: "YYYY-MM-DD", "hourUtc"?: number, "hypothesisIds"?: ["H1"] }',
  isAvailable: (tc) => typeof tc.ctx.tools.fetch === 'function',
  blindInput: (rawArgs, spec, state) => blindWeatherInput(rawArgs, spec, state),

  async run(cleanArgs: CleanWeatherArgs, toolCtx: ToolExecutionContext): Promise<ToolCallResult> {
    if (typeof toolCtx.ctx.tools.fetch !== 'function') {
      return { status: 'error', summary: 'Модуль погоды недоступен: нет ctx.tools.fetch', evidence: [] };
    }
    const notes: string[] = [];
    try {
      const clean = blindWeatherInput(cleanArgs);
      const now = new Date();
      const todayUtcMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
      const dateToMs = parseUtcDateMs(clean.dateTo, 'dateTo');
      const isRecent = todayUtcMs - dateToMs <= 5 * DAY_MS;

      let endpoint: 'forecast' | 'historical-forecast' | 'archive' = isRecent
        ? 'forecast'
        : clean.dateFrom >= HISTORICAL_FORECAST_CUTOFF
          ? 'historical-forecast'
          : 'archive';
      let usedFallback = false;
      const archiveUrl = buildOpenMeteoUrl('https://archive-api.open-meteo.com/v1/archive', clean, ARCHIVE_HOURLY_VARS);
      const primaryUrl =
        endpoint === 'forecast'
          ? buildOpenMeteoUrl('https://api.open-meteo.com/v1/forecast', clean, FORECAST_HOURLY_VARS)
          : endpoint === 'historical-forecast'
            ? buildOpenMeteoUrl('https://historical-forecast-api.open-meteo.com/v1/forecast', clean, FORECAST_HOURLY_VARS)
            : archiveUrl;

      let res: Awaited<ReturnType<typeof toolCtx.ctx.tools.fetch>> | null = null;
      try {
        res = await toolCtx.ctx.tools.fetch(primaryUrl, { timeoutMs: 25_000 });
      } catch (primaryErr) {
        if (endpoint !== 'historical-forecast' || toolCtx.signal.aborted) throw primaryErr;
        notes.push(`weather: historical-forecast error (${String(primaryErr)}), fallback to archive`);
      }

      if (endpoint === 'historical-forecast' && (!res || res.status !== 200)) {
        if (res) notes.push(`weather: historical-forecast HTTP ${res.status}, fallback to archive`);
        endpoint = 'archive';
        usedFallback = true;
        res = await toolCtx.ctx.tools.fetch(archiveUrl, { timeoutMs: 25_000 });
      }

      if (!res || res.status !== 200) {
        const code = res ? res.status : 'no-response';
        return { status: 'error', summary: `Ошибка API погоды Open-Meteo (HTTP ${code})`, evidence: [], notes };
      }

      const payload = JSON.parse(await res.text()) as { hourly?: Record<string, unknown> };
      const hourly = payload?.hourly;
      const times = Array.isArray(hourly?.time) ? (hourly.time as unknown[]).map(String) : [];
      if (!hourly || times.length === 0) {
        return { status: 'error', summary: 'Open-Meteo вернул пустой почасовой ряд', evidence: [], notes };
      }

      const t2m = numSeries(hourly, 'temperature_2m');
      const rh2m = numSeries(hourly, 'relative_humidity_2m');
      const clouds = numSeries(hourly, 'cloud_cover');
      const precip = numSeries(hourly, 'precipitation');
      const vis = numSeries(hourly, 'visibility');
      const freeze = numSeries(hourly, 'freezing_level_height');
      const w10 = numSeries(hourly, 'wind_speed_10m');
      const wd10 = numSeries(hourly, 'wind_direction_10m');
      const wg10 = numSeries(hourly, 'wind_gusts_10m');

      const t2S = stats(t2m);
      const rh2S = stats(rh2m);
      const w10S = stats(w10);
      const wg10S = stats(wg10);
      const precipS = stats(precip);
      const cloudS = stats(clouds);
      const visS = stats(vis);
      const freezeS = stats(freeze);

      const surface = {
        tempMinC: t2S.min, tempMaxC: t2S.max, tempMeanC: t2S.mean,
        humidityMeanPct: rh2S.mean, humidityMaxPct: rh2S.max,
        wind10mMeanMs: w10S.mean, wind10mMaxMs: w10S.max,
        wind10mDirectionDeg: meanDirectionDeg(wd10), windGusts10mMaxMs: wg10S.max,
        precipitationMm: precipS.sum, cloudCoverMeanPct: cloudS.mean,
        visibilityMinM: visS.min, freezingLevelMeanM: freezeS.mean, freezingLevelMinM: freezeS.min,
      };

      const altitudeProfile: AltitudeLevelSummary[] = [];
      for (const spec of LEVEL_SPECS) {
        const temps = numSeries(hourly, spec.tempKey);
        const rhs = numSeries(hourly, spec.rhKey);
        const winds = numSeries(hourly, spec.windKey);
        const dirs = numSeries(hourly, spec.dirKey);
        const tS = stats(temps);
        const rhS = stats(rhs);
        const wS = stats(winds);
        if (wS.mean === null && tS.mean === null) continue;
        altitudeProfile.push({
          level: spec.key,
          altitudeM: spec.altitudeM,
          tempMeanC: tS.mean,
          tempMinC: tS.min,
          humidityMeanPct: rhS.mean,
          humidityMaxPct: rhS.max,
          windMeanMs: wS.mean,
          windMaxMs: wS.max,
          windDirectionDeg: meanDirectionDeg(dirs),
          icingRisk: seriesIcingRisk(temps, rhs),
        });
      }

      let icingRisk: IcingRisk = seriesIcingRisk(t2m, rh2m);
      for (const lvl of altitudeProfile) icingRisk = maxRisk(icingRisk, lvl.icingRisk);

      let hourSlice: Record<string, unknown> | undefined;
      if (clean.hourUtc !== undefined) {
        const hh = String(clean.hourUtc).padStart(2, '0');
        let idx = times.findIndex((t) => t.startsWith(`${clean.dateFrom}T${hh}:`));
        if (idx < 0) idx = times.findIndex((t) => t.includes(`T${hh}:`));
        if (idx >= 0) {
          let sliceRisk = evaluateIcingRisk(t2m[idx] ?? null, rh2m[idx] ?? null);
          const sliceLevels = LEVEL_SPECS.flatMap((spec) => {
            const tVal = numSeries(hourly, spec.tempKey)[idx] ?? null;
            const rhVal = numSeries(hourly, spec.rhKey)[idx] ?? null;
            const wVal = numSeries(hourly, spec.windKey)[idx] ?? null;
            const dVal = numSeries(hourly, spec.dirKey)[idx] ?? null;
            if (wVal === null && tVal === null) return [];
            const lr = evaluateIcingRisk(tVal, rhVal);
            sliceRisk = maxRisk(sliceRisk, lr);
            return [{ level: spec.key, altitudeM: spec.altitudeM, tempC: tVal, humidityPct: rhVal, windMs: wVal, windDirectionDeg: dVal, icingRisk: lr }];
          });
          hourSlice = {
            hourUtc: clean.hourUtc,
            timeUtc: times[idx],
            icingRisk: sliceRisk,
            surface: {
              tempC: t2m[idx] ?? null, humidityPct: rh2m[idx] ?? null,
              wind10mMs: w10[idx] ?? null, wind10mDirectionDeg: wd10[idx] ?? null,
              windGusts10mMs: wg10[idx] ?? null, precipitationMm: precip[idx] ?? null,
              cloudCoverPct: clouds[idx] ?? null, visibilityM: vis[idx] ?? null, freezingLevelM: freeze[idx] ?? null,
            },
            altitudeProfile: sliceLevels,
          };
        }
      }

      const dateLabel = clean.dateFrom === clean.dateTo ? clean.dateFrom : `${clean.dateFrom}..${clean.dateTo}`;
      const peakAloft = altitudeProfile.reduce<AltitudeLevelSummary | null>(
        (best, cur) => (cur.windMaxMs !== null && (best?.windMaxMs === null || best === null || cur.windMaxMs > best.windMaxMs) ? cur : best),
        null,
      );
      const parts = [
        `(${clean.lat}, ${clean.lon}; ${dateLabel}): у земли T ${surface.tempMinC ?? '—'}..${surface.tempMaxC ?? '—'}°C (сред. ${surface.tempMeanC ?? '—'}°C)`,
        `ветер 10м сред. ${surface.wind10mMeanMs ?? '—'} / макс. ${surface.wind10mMaxMs ?? '—'} м/с (порывы ${surface.windGusts10mMaxMs ?? '—'} м/с)`,
        `осадки ${surface.precipitationMm ?? 0} мм, облачность ${surface.cloudCoverMeanPct ?? '—'}%`,
      ];
      if (surface.visibilityMinM !== null) parts.push(`видимость мин. ${surface.visibilityMinM} м`);
      if (surface.freezingLevelMeanM !== null) parts.push(`изотерма 0°C ~${surface.freezingLevelMeanM} м`);
      if (peakAloft && peakAloft.windMaxMs !== null) {
        parts.push(`высоты 100–3000 м: ветер до ${peakAloft.windMaxMs} м/с (${peakAloft.level}/~${peakAloft.altitudeM} м)`);
      }
      parts.push(`риск обледенения: ${icingRisk}`);

      const evidenceId = toolCtx.nextEvidenceId('E');
      const itemSummary = parts.join(', ');
      const item: EvidenceItem = {
        id: evidenceId,
        kind: 'weather',
        title: `Метеосводка и высотный профиль (${clean.lat}, ${clean.lon}; ${dateLabel})`,
        summary: itemSummary,
        ...(clean.hypothesisIds.length > 0 ? { hypothesisIds: clean.hypothesisIds } : {}),
        data: {
          coordinates: { lat: clean.lat, lon: clean.lon },
          dateFrom: clean.dateFrom, dateTo: clean.dateTo,
          ...(clean.hourUtc !== undefined ? { hourUtc: clean.hourUtc } : {}),
          endpoint, usedFallback, hoursCount: times.length,
          icingRisk, surface, altitudeProfile,
          ...(hourSlice ? { hourSlice } : {}),
        },
      };
      return {
        status: 'ok',
        summary: `[${evidenceId}] ${itemSummary}`,
        evidence: [item],
        ...(notes.length > 0 ? { notes } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { status: 'error', summary: `Ошибка модуля погоды: ${msg}`, evidence: [], notes: [...notes, msg] };
    }
  },
};
