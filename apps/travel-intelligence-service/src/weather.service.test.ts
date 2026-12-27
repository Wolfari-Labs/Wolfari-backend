import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import { TravelV1 } from '@wolfari/contracts/grpc';
import {
  ARCHIVE_RECENT_TTL_MS,
  ARCHIVE_SETTLED_TTL_MS,
  WeatherService,
  archiveWindow,
  inForecastRange,
  isPastDate,
  mockDay,
  normalizeWeather,
  openMeteoArchiveDaily,
  openMeteoDaily,
  WEATHER_TTL_MS,
} from './weather.service';

const daNang = { latitude: 16.054407, longitude: 108.202167 };
const now = new Date('2026-11-25T03:00:00Z'); // 10:00 in Vietnam
const body = {
  daily: {
    time: ['2026-11-25', '2026-11-26', '2026-11-27'],
    temperature_2m_max: [27.04, 25.5, 24],
    temperature_2m_min: [21.3, 20.1, null],
    precipitation_probability_max: [60, 10, 90],
    uv_index_max: [8.25, null, 5],
  },
};
afterEach(() => vi.unstubAllGlobals());

const service = (
  opts: {
    cached?: Record<string, unknown>;
    config?: Record<string, string>;
    permit?: boolean;
  } = {},
) => {
  const db = {
    query: vi.fn(async (sql: string) =>
      sql.startsWith('SELECT')
        ? { rows: opts.cached ? [opts.cached] : [] }
        : sql.includes('provider_usage')
          ? { rows: [{ calls: 1 }], rowCount: opts.permit === false ? 0 : 1 }
          : { rows: [], rowCount: 1 },
    ),
  };
  return {
    db,
    svc: new WeatherService(
      db as unknown as DatabaseProvider,
      new ConfigService(opts.config ?? {}),
    ),
  };
};
const ok = (json: unknown, status = 200) =>
  vi.fn(async () => ({ ok: status < 400, status, json: async () => json }));

describe('weather input', () => {
  it.each([
    { coordinate: daNang, date: '25/11/2026' },
    { coordinate: daNang, date: '2026-13-40' },
    { coordinate: { latitude: 48.85, longitude: 2.35 }, date: '2026-11-25' },
    { coordinate: { latitude: Number.NaN, longitude: 108 }, date: '2026-11-25' },
    { date: '2026-11-25' },
  ])('rejects %j', (request) =>
    expect(() => normalizeWeather(request as TravelV1.GetWeatherRequest)).toThrow(
      'VALIDATION_FAILED',
    ),
  );
  it('rounds the point to two decimals so nearby stops share a forecast', () =>
    expect(normalizeWeather({ coordinate: daNang, date: '2026-11-25' }).point).toEqual({
      latitude: 16.05,
      longitude: 108.2,
    }));
  it('accepts today to today + 15 in Vietnam time only', () => {
    expect(inForecastRange('2026-11-25', now)).toBe(true);
    expect(inForecastRange('2026-12-10', now)).toBe(true);
    expect(inForecastRange('2026-12-11', now)).toBe(false);
    expect(inForecastRange('2026-11-24', now)).toBe(false);
  });
});

describe('Open-Meteo parsing', () => {
  it('keeps complete days, converts % to 0..1 and leaves UV out when missing', () =>
    expect(openMeteoDaily(body)).toEqual([
      {
        date: '2026-11-25',
        temperature_max_c: 27,
        temperature_min_c: 21.3,
        rain_probability: 0.6,
        uv_index: 8.3,
      },
      {
        date: '2026-11-26',
        temperature_max_c: 25.5,
        temperature_min_c: 20.1,
        rain_probability: 0.1,
      },
    ]));
  it('gives each day its hours, leaving out those without a temperature or a chance of rain', () => {
    const days = openMeteoDaily({
      ...body,
      hourly: {
        time: ['2026-11-25T00:00', '2026-11-25T15:00', '2026-11-25T16:00', '2026-11-26T18:00'],
        temperature_2m: [21.34, 27, 26, 23],
        precipitation_probability: [0, 60, null, 10],
        weather_code: [0, 63, 63, null],
        is_day: [0, 1, 1, null],
      },
    });
    expect(days.map((day) => day.hours)).toEqual([
      [
        { hour: 0, temperature_c: 21.3, rain_probability: 0, weather_code: 0, is_day: false },
        { hour: 15, temperature_c: 27, rain_probability: 0.6, weather_code: 63, is_day: true },
      ],
      [{ hour: 18, temperature_c: 23, rain_probability: 0.1 }],
    ]);
  });
  it('rejects a body without daily data', () =>
    expect(() => openMeteoDaily({ hourly: {} })).toThrow('PROVIDER_RESPONSE_INVALID'));
});

describe('WeatherService', () => {
  it('fetches the 16-day series once, caches it for 3 hours and credits Open-Meteo', async () => {
    const fetch = ok(body);
    vi.stubGlobal('fetch', fetch);
    const { db, svc } = service();
    const res = await svc.weather({ coordinate: daNang, date: '2026-11-25' }, now);
    expect(res.data).toMatchObject({
      temperature_c: 27,
      temperature_min_c: 21.3,
      rain_probability: 0.6,
      uv_index: 8.3,
    });
    expect(res.meta).toMatchObject({
      status: TravelV1.ProviderStatus.PROVIDER_STATUS_SUCCESS,
      provider: 'OPEN_METEO',
      stale: false,
      is_mock: false,
    });
    expect(res.meta?.attribution?.[0]?.url).toBe('https://open-meteo.com/');
    const url = new URL(String((fetch.mock.calls[0] as unknown[])[0]));
    expect(url.searchParams.get('forecast_days')).toBe('16');
    expect(url.searchParams.get('latitude')).toBe('16.05');
    const insert = db.query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO provider_cache'),
    );
    const [, params] = insert as unknown as [string, unknown[]];
    expect((params[4] as Date).getTime() - (params[3] as Date).getTime()).toBe(WEATHER_TTL_MS);
  });
  it('asks for the hours in the same call and returns those of the requested day', async () => {
    const fetch = ok({
      ...body,
      hourly: {
        time: ['2026-11-25T09:00', '2026-11-26T09:00'],
        temperature_2m: [24, 22],
        precipitation_probability: [60, 10],
        weather_code: [61, 2],
        is_day: [1, 1],
      },
    });
    vi.stubGlobal('fetch', fetch);
    const { svc } = service();
    const res = await svc.weather({ coordinate: daNang, date: '2026-11-26' }, now);
    expect(res.data?.hours).toEqual([
      { hour: 9, temperature_c: 22, rain_probability: 0.1, weather_code: 2, is_day: true },
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    const url = new URL(String((fetch.mock.calls[0] as unknown[])[0]));
    expect(url.searchParams.get('hourly')).toBe(
      'temperature_2m,precipitation_probability,weather_code,is_day',
    );
  });
  it('serves a fresh cache row without calling the provider', async () => {
    const fetch = ok(body);
    vi.stubGlobal('fetch', fetch);
    const { svc } = service({
      cached: {
        payload: openMeteoDaily(body),
        fetched_at: now,
        expires_at: new Date(now.getTime() + 1000),
      },
    });
    const res = await svc.weather({ coordinate: daNang, date: '2026-11-26' }, now);
    expect(fetch).not.toHaveBeenCalled();
    expect(res.data?.temperature_c).toBe(25.5);
  });
  it('labels an expired forecast stale when the provider fails', async () => {
    vi.stubGlobal('fetch', ok({}, 503));
    const old = new Date(now.getTime() - WEATHER_TTL_MS * 2);
    const { svc } = service({
      cached: {
        payload: openMeteoDaily(body),
        fetched_at: old,
        expires_at: new Date(old.getTime() + WEATHER_TTL_MS),
      },
    });
    const res = await svc.weather({ coordinate: daNang, date: '2026-11-25' }, now);
    expect(res.meta).toMatchObject({ stale: true, warnings: ['PROVIDER_UNAVAILABLE'] });
    expect(res.data?.rain_probability).toBe(0.6);
  });
  it('reports an error without data when nothing is cached', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNRESET');
      }),
    );
    const res = await service().svc.weather({ coordinate: daNang, date: '2026-11-25' }, now);
    expect(res.data).toBeUndefined();
    expect(res.meta).toMatchObject({
      status: TravelV1.ProviderStatus.PROVIDER_STATUS_ERROR,
      warnings: ['PROVIDER_UNAVAILABLE'],
    });
  });
  it('uses the operator’s switch and lower limit on the next call, and only then', async () => {
    const fetch = ok(body);
    vi.stubGlobal('fetch', fetch);
    const { db, svc } = service();
    const settings: Array<Record<string, unknown> | undefined> = [
      { enabled: false, config: {} },
      { enabled: true, config: { daily_limit: 50 } },
      { enabled: true, config: { daily_limit: 9001 } },
      undefined,
    ];
    const plain = db.query.getMockImplementation()!;
    db.query.mockImplementation(async (sql: string) =>
      sql.includes('provider_configs')
        ? { rows: [settings.shift()].filter(Boolean) as never }
        : plain(sql),
    );
    const ask = () => svc.weather({ coordinate: daNang, date: '2026-11-25' }, now);
    expect((await ask()).meta?.warnings).toEqual(['PROVIDER_DISABLED']);
    expect(fetch).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) await ask();
    expect(fetch).toHaveBeenCalledTimes(3);
    const limits = db.query.mock.calls
      .filter(([sql]) => sql.includes('INTO provider_usage'))
      .map((call) => (call as unknown as [string, number[]])[1][0]);
    expect(limits).toEqual([50, 9000, 9000]);
  });
  it('stops calling once the daily quota is used', async () => {
    const fetch = ok(body);
    vi.stubGlobal('fetch', fetch);
    const res = await service({ permit: false }).svc.weather(
      { coordinate: daNang, date: '2026-11-25' },
      now,
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(res.meta?.warnings).toEqual(['PROVIDER_RATE_LIMITED']);
  });
  it('never guesses past the forecast window', async () => {
    const fetch = ok(body);
    vi.stubGlobal('fetch', fetch);
    const res = await service().svc.weather({ coordinate: daNang, date: '2026-12-20' }, now);
    expect(fetch).not.toHaveBeenCalled();
    expect(res.meta).toMatchObject({
      status: TravelV1.ProviderStatus.PROVIDER_STATUS_NO_RESULT,
      warnings: ['FORECAST_OUT_OF_RANGE'],
    });
  });
  it('mock mode is deterministic, offline and always labelled', async () => {
    const fetch = ok(body);
    vi.stubGlobal('fetch', fetch);
    const { db, svc } = service({ config: { TRAVEL_WEATHER_MOCK: 'true' } });
    const a = await svc.weather({ coordinate: daNang, date: '2026-11-27' }, now);
    expect(fetch).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
    expect(a.meta).toMatchObject({ is_mock: true, provider: 'MOCK' });
    expect(a.data?.temperature_c).toBe(
      mockDay({ latitude: 16.05, longitude: 108.2 }, '2026-11-27').temperature_max_c,
    );
    expect(a.data?.hours).toHaveLength(24);
    expect(Math.max(...a.data!.hours!.map((hour) => hour.temperature_c!))).toBe(
      a.data?.temperature_c,
    );
  });
});

describe('past days (Open-Meteo archive)', () => {
  const archive = {
    daily: {
      time: ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04'],
      temperature_2m_max: [31.26, 29, 30, null],
      temperature_2m_min: [24.1, 23.5, 23, 22],
      precipitation_sum: [0.4, 12.6, 1, 0],
    },
  };
  const insertedTtl = (db: ReturnType<typeof service>['db']) => {
    const insert = db.query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO provider_cache'),
    );
    const [, params] = insert as unknown as [string, unknown[]];
    return (params[4] as Date).getTime() - (params[3] as Date).getTime();
  };

  it('treats only days before today in Vietnam as past', () => {
    expect(isPastDate('2026-11-24', now)).toBe(true);
    expect(isPastDate('2026-11-25', now)).toBe(false);
    // 23:30 on the 24th UTC is already the 25th in Vietnam.
    expect(isPastDate('2026-11-24', new Date('2026-11-24T23:30:00Z'))).toBe(true);
  });
  it('fetches the whole month, clipped to yesterday', () => {
    expect(archiveWindow('2026-10-17', now)).toEqual({ start: '2026-10-01', end: '2026-10-31' });
    expect(archiveWindow('2026-11-03', now)).toEqual({ start: '2026-11-01', end: '2026-11-24' });
    expect(archiveWindow('2024-02-10', now)).toEqual({ start: '2024-02-01', end: '2024-02-29' });
  });
  it('records whether it rained, without UV, and skips days still missing', () =>
    expect(openMeteoArchiveDaily(archive)).toEqual([
      { date: '2026-10-01', temperature_max_c: 31.3, temperature_min_c: 24.1, rain_probability: 0 },
      { date: '2026-10-02', temperature_max_c: 29, temperature_min_c: 23.5, rain_probability: 1 },
      { date: '2026-10-03', temperature_max_c: 30, temperature_min_c: 23, rain_probability: 1 },
    ]));
  it('answers a past day from the archive, labelled as an observation and cached for 30 days', async () => {
    const fetch = ok(archive);
    vi.stubGlobal('fetch', fetch);
    const { db, svc } = service();
    const res = await svc.weather({ coordinate: daNang, date: '2026-10-02' }, now);
    expect(res.data).toMatchObject({
      temperature_c: 29,
      temperature_min_c: 23.5,
      rain_probability: 1,
    });
    expect(res.data?.uv_index).toBeUndefined();
    expect(res.meta).toMatchObject({
      status: TravelV1.ProviderStatus.PROVIDER_STATUS_SUCCESS,
      provider: 'OPEN_METEO',
      warnings: ['HISTORICAL_OBSERVATION'],
    });
    expect(res.meta?.attribution?.[0]?.url).toBe('https://open-meteo.com/');
    const url = new URL(String((fetch.mock.calls[0] as unknown[])[0]));
    expect(url.origin + url.pathname).toBe('https://archive-api.open-meteo.com/v1/archive');
    expect(url.searchParams.get('start_date')).toBe('2026-10-01');
    expect(url.searchParams.get('end_date')).toBe('2026-10-31');
    expect(url.searchParams.get('daily')).toBe(
      'temperature_2m_max,temperature_2m_min,precipitation_sum',
    );
    expect(insertedTtl(db)).toBe(ARCHIVE_SETTLED_TTL_MS);
  });
  it('caches the current month briefly while observations are still arriving', async () => {
    vi.stubGlobal('fetch', ok({ daily: { ...archive.daily, time: ['2026-11-20'] } }));
    const { db, svc } = service();
    await svc.weather({ coordinate: daNang, date: '2026-11-20' }, now);
    expect(insertedTtl(db)).toBe(ARCHIVE_RECENT_TTL_MS);
  });
  it('reports no result for a day the archive has not filled in yet', async () => {
    vi.stubGlobal('fetch', ok(archive));
    const res = await service().svc.weather({ coordinate: daNang, date: '2026-10-04' }, now);
    expect(res.data).toBeUndefined();
    expect(res.meta).toMatchObject({
      status: TravelV1.ProviderStatus.PROVIDER_STATUS_NO_RESULT,
      warnings: ['HISTORICAL_OBSERVATION'],
    });
  });
  it('keeps the forecast and the archive in separate cache rows', async () => {
    vi.stubGlobal('fetch', ok(archive));
    const { db, svc } = service();
    await svc.weather({ coordinate: daNang, date: '2026-10-02' }, now);
    vi.stubGlobal('fetch', ok(body));
    await svc.weather({ coordinate: daNang, date: '2026-11-25' }, now);
    const keys = db.query.mock.calls
      .filter(([sql]) => String(sql).includes('FROM provider_cache'))
      .map((call) => (call as unknown as [string, string[]])[1][0]);
    expect(new Set(keys).size).toBe(2);
  });
  it('does not look before the archive starts', async () => {
    const fetch = ok(archive);
    vi.stubGlobal('fetch', fetch);
    const res = await service().svc.weather({ coordinate: daNang, date: '1939-12-31' }, now);
    expect(fetch).not.toHaveBeenCalled();
    expect(res.meta?.warnings).toEqual(['FORECAST_OUT_OF_RANGE']);
  });
  it('mock mode answers past days offline, as observations', async () => {
    const fetch = ok(archive);
    vi.stubGlobal('fetch', fetch);
    const { db, svc } = service({ config: { TRAVEL_WEATHER_MOCK: 'true' } });
    const res = await svc.weather({ coordinate: daNang, date: '2026-10-02' }, now);
    expect(fetch).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
    const day = mockDay({ latitude: 16.05, longitude: 108.2 }, '2026-10-02');
    expect(res.data).toMatchObject({
      temperature_c: day.temperature_max_c,
      rain_probability: day.rain_probability >= 0.5 ? 1 : 0,
    });
    expect(res.data?.hours).toBeUndefined();
    expect(res.meta).toMatchObject({ is_mock: true, warnings: ['HISTORICAL_OBSERVATION'] });
  });
});
