import { describe, expect, it, vi } from 'vitest';
import type { WeatherLookup, WeatherService } from '../weather.service';
import type { ResolvedActivity } from './domain';
import { ClothingNoticesWeatherAdapter } from './weather.adapter';

const now = new Date('2026-12-07T03:00:00Z');
const timezone = 'Asia/Ho_Chi_Minh';
const activity: ResolvedActivity = {
  id: '00000000-0000-4000-8000-000000000001',
  category: 'beach',
  day_key: '2026-12-08',
  exposure: 'OUTDOOR',
  starts_at: '2026-12-08T01:00:00Z',
  ends_at: '2026-12-08T02:00:00Z',
  latitude: 16.061,
  longitude: 108.241,
};
function forecast(): WeatherLookup {
  return {
    days: new Map([
      [
        '2026-12-08',
        {
          date: '2026-12-08',
          temperature_max_c: 45,
          temperature_min_c: 0,
          uv_index: 3,
          rain_probability: 0.6,
        },
      ],
      [
        '2026-12-09',
        {
          date: '2026-12-09',
          temperature_max_c: 40,
          temperature_min_c: 2,
          uv_index: 4,
          rain_probability: 0.7,
        },
      ],
    ]),
    fetched_at: now,
    stale: false,
    is_mock: false,
    provider: 'OPEN_METEO',
  };
}
function setup(found = forecast()) {
  const lookup = vi.fn(async () => found);
  const adapter = new ClothingNoticesWeatherAdapter({ lookup } as unknown as WeatherService);
  return { adapter, lookup };
}

describe('ClothingNoticesWeatherAdapter', () => {
  it('shares daily forecasts by normalized point, keeps distinct dates and never supplies air temperature as feels-like', async () => {
    const f = setup();
    const result = await f.adapter.resolve(
      [
        activity,
        { ...activity, id: 'repeat', day_key: '2026-12-09', starts_at: null, ends_at: null },
      ],
      timezone,
      now,
    );
    expect(f.lookup).toHaveBeenCalledExactlyOnceWith({ latitude: 16.06, longitude: 108.24 }, now);
    expect(result.evidence.get(activity.id)).toMatchObject({
      scope: 'DAY',
      day_key: '2026-12-08',
      samples: [{ uv_index: 3, rain_probability: 0.6 }],
    });
    expect(result.evidence.get('repeat')!.samples).toEqual([
      { uv_index: 4, rain_probability: 0.7 },
    ]);
    for (const evidence of result.evidence.values()) {
      expect(evidence.samples[0]).not.toHaveProperty('feels_like_c');
      expect(evidence.samples[0]).not.toHaveProperty('wind_kmh');
      expect(evidence.samples[0]).not.toHaveProperty('start_at');
    }
  });

  it('does not request weather for indoor, mixed or unknown exposure', async () => {
    const f = setup();
    await f.adapter.resolve(
      (['INDOOR', 'MIXED', 'UNKNOWN'] as const).map((exposure) => ({
        ...activity,
        id: exposure,
        exposure,
      })),
      timezone,
      now,
    );
    expect(f.lookup).not.toHaveBeenCalled();
  });

  it('skips invalid locations, missing dates, outside-window dates and different calendars before lookup', async () => {
    const f = setup();
    const result = await f.adapter.resolve(
      [
        { ...activity, latitude: null },
        { ...activity, id: 'undated', day_key: null },
        { ...activity, id: 'past', day_key: '2026-12-06' },
        { ...activity, id: 'distant', day_key: '2027-01-01' },
      ],
      timezone,
      now,
    );
    expect(f.lookup).not.toHaveBeenCalled();
    expect(result.warnings.map((warning) => warning.code)).toEqual(
      expect.arrayContaining([
        'WEATHER_LOCATION_UNAVAILABLE',
        'WEATHER_DAY_UNAVAILABLE',
        'FORECAST_OUT_OF_RANGE',
      ]),
    );
    const mismatch = await f.adapter.resolve([activity], 'UTC', now);
    expect(f.lookup).not.toHaveBeenCalled();
    expect(mismatch.warnings[0]!.code).toBe('FORECAST_DAY_TIMEZONE_MISMATCH');
    // IANA aliases for the same provider calendar are valid.
    await f.adapter.resolve([activity], 'Asia/Saigon', now);
    expect(f.lookup).toHaveBeenCalledOnce();
  });

  it.each([
    ['stale', { stale: true }],
    ['mock', { is_mock: true }],
    ['missing timestamp', { fetched_at: undefined }],
    ['expired', { fetched_at: new Date(now.getTime() - 3 * 3600_000 - 1) }],
    ['future', { fetched_at: new Date(now.getTime() + 60_001) }],
    ['unknown provider', { provider: 'INVENTED' }],
  ])('rejects %s evidence', async (_label, patch) => {
    const f = setup({ ...forecast(), ...patch });
    const result = await f.adapter.resolve([activity], timezone, now);
    expect(result.evidence.size).toBe(0);
    expect(result.warnings[0]!.code).toBe('WEATHER_EVIDENCE_REJECTED');
  });

  it('validates fields on cache hits independently instead of inventing missing values', async () => {
    const found = forecast();
    found.days.get('2026-12-08')!.rain_probability = 60;
    const f = setup(found);
    const result = await f.adapter.resolve([activity], timezone, now);
    expect(result.evidence.get(activity.id)!.samples).toEqual([{ uv_index: 3 }]);
    expect(result.warnings[0]!.code).toBe('WEATHER_FIELD_INVALID');
    found.days.get('2026-12-08')!.uv_index = Number.NaN;
    const unusable = await f.adapter.resolve([activity], timezone, now);
    expect(unusable.evidence.size).toBe(0);
    expect(unusable.warnings.map((warning) => warning.code)).toContain(
      'WEATHER_FIELDS_UNAVAILABLE',
    );
  });

  it('rejects a forecast row with a different date even when stored under the requested cache key', async () => {
    const found = forecast();
    found.days.get('2026-12-08')!.date = '2026-12-09';
    const result = await setup(found).adapter.resolve([activity], timezone, now);
    expect(result.evidence.size).toBe(0);
    expect(result.warnings[0]!.code).toBe('WEATHER_DAY_UNAVAILABLE');
  });

  it('bounds each request to eight points and four concurrent lookups while preserving omitted activities', async () => {
    const f = setup();
    let active = 0;
    let peak = 0;
    f.lookup.mockImplementation(async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active--;
      return forecast();
    });
    const rows = Array.from({ length: 200 }, (_, index) => ({
      ...activity,
      id: String(index),
      latitude: 16 + index * 0.02,
    }));
    const result = await f.adapter.resolve(rows, timezone, now);
    expect(f.lookup).toHaveBeenCalledTimes(8);
    expect(peak).toBe(4);
    expect(result.evidence.size).toBe(8);
    expect(
      result.warnings
        .filter((warning) => warning.code === 'WEATHER_POINT_LIMIT_8')
        .flatMap((warning) => warning.activity_ids),
    ).toHaveLength(192);
  });

  it('deduplicates in-flight lookups across requests and releases failures for the next request', async () => {
    const f = setup();
    let complete!: (value: WeatherLookup) => void;
    f.lookup.mockImplementationOnce(
      () => new Promise<WeatherLookup>((resolve) => (complete = resolve)),
    );
    const one = f.adapter.resolve([activity], timezone, now);
    const two = f.adapter.resolve([activity], timezone, now);
    expect(f.lookup).toHaveBeenCalledOnce();
    complete(forecast());
    await Promise.all([one, two]);
    f.lookup.mockRejectedValueOnce(new Error('provider timeout'));
    const failed = await f.adapter.resolve([activity], timezone, now);
    expect(failed.warnings[0]!.code).toBe('WEATHER_PROVIDER_UNAVAILABLE');
    await f.adapter.resolve([activity], timezone, now);
    expect(f.lookup).toHaveBeenCalledTimes(3);
  });
});
