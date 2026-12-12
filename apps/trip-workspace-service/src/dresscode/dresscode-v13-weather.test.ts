import { describe, expect, it, vi } from 'vitest';
import type { OutfitActivityContext } from './concept-recommendation';
import {
  applyV13WeatherContext,
  enrichV13OutfitContext,
  v13WeatherRequest,
} from './dresscode-v13-weather';

const now = new Date('2026-12-10T03:00:00Z');
const activity: OutfitActivityContext = {
  id: 'activity',
  activity_type: 'SIGHTSEEING',
  provider: 'WOLFARI',
  provider_place_id: 'dn-pho-co-hoi-an',
  plan_date: '2026-12-11',
  starts_at: '2026-12-11T01:00:00Z',
  ends_at: '2026-12-11T03:00:00Z',
  latitude: '15.880100',
  longitude: '108.338000',
  metadata: { category: 'old_quarter', environment: 'OUTDOOR' },
};
const weather = {
  tag: 'HOT_SUNNY',
  source: 'OPEN_METEO',
  fetched_at: now.toISOString(),
  forecast_date: '2026-12-11',
  stale: false,
  is_mock: false,
};
const result = (overrides: Record<string, unknown> = {}) => ({
  outfit_context: [
    {
      activity_id: 'activity',
      category: 'old_quarter',
      environment: 'OUTDOOR',
      weather,
      ...overrides,
    },
  ],
});

describe('v13 server weather adapter', () => {
  it('sends only saved occurrence facts and never forwards a supplied weather claim', () => {
    const request = v13WeatherRequest(
      [
        {
          ...activity,
          verified_category: 'beach',
          verified_weather: weather,
          metadata: { ...activity.metadata, weather: { tag: 'invented' } },
        },
      ],
      'Asia/Ho_Chi_Minh',
      'DAY',
    );
    expect(request).toMatchObject({
      scope_type: 'DAY',
      timezone: 'Asia/Ho_Chi_Minh',
      activities: [
        {
          id: 'activity',
          category: 'old_quarter',
          environment: 'OUTDOOR',
          provider: 'WOLFARI',
          provider_place_id: 'dn-pho-co-hoi-an',
          latitude: 15.8801,
          longitude: 108.338,
        },
      ],
    });
    expect(request.activities[0]).not.toHaveProperty('weather');
    expect(request.activities[0]).not.toHaveProperty('verified_weather');
  });

  it('does not infer category/environment from the activity type or fabricate missing coordinates', () => {
    const request = v13WeatherRequest(
      [
        {
          ...activity,
          activity_type: 'BEACH',
          metadata: {},
          latitude: null,
          longitude: null,
          plan_date: null,
        },
      ],
      'Asia/Ho_Chi_Minh',
      'TRIP',
    );
    expect(request.activities[0]).toMatchObject({
      category: 'other',
      environment: 'UNKNOWN',
      plan_date: 'UNDATED',
    });
    expect(request.activities[0]).not.toHaveProperty('latitude');
    expect(request.activities[0]).not.toHaveProperty('longitude');
  });

  it('attaches a current same-day non-mock server forecast and resolved POI category', () => {
    expect(applyV13WeatherContext([activity], result(), now)[0]).toMatchObject({
      verified_category: 'old_quarter',
      verified_environment: 'OUTDOOR',
      verified_weather: weather,
    });
  });

  it.each([
    { stale: true },
    { stale: 'false' },
    { is_mock: true },
    { is_mock: 'false' },
    { source: 'UNTRUSTED' },
    { source: '' },
    { forecast_date: '2026-12-12' },
    { fetched_at: '2026-12-09T23:59:59Z' },
    { fetched_at: '2026-12-10T03:01:01Z' },
    { fetched_at: 'not a timestamp' },
    { tag: 'SNOW' },
  ])('rejects an unusable forecast %j while retaining the resolved category', (overrides) => {
    const enriched = applyV13WeatherContext(
      [activity],
      result({
        weather: { ...weather, ...overrides },
      }),
      now,
    )[0]!;
    expect(enriched.verified_category).toBe('old_quarter');
    expect(enriched.verified_weather).toBeUndefined();
  });

  it('never applies outdoor weather to an indoor occurrence', () => {
    const enriched = applyV13WeatherContext([activity], result({ environment: 'INDOOR' }), now)[0]!;
    expect(enriched.verified_environment).toBe('INDOOR');
    expect(enriched.verified_weather).toBeUndefined();
  });

  it('preserves explicit category/tag fallback when Travel has no category identity', () => {
    const unknown = { ...activity, metadata: {}, place_type_tags: ['garden'] };
    expect(
      applyV13WeatherContext(
        [unknown],
        result({
          category: 'other',
          category_source: 'UNKNOWN',
          weather: null,
        }),
        now,
      )[0],
    ).not.toHaveProperty('verified_category');
    expect(
      applyV13WeatherContext(
        [activity],
        result({
          category: 'other',
          category_source: 'POI',
          weather: null,
        }),
        now,
      )[0]?.verified_category,
    ).toBe('other');
  });

  it('rejects duplicate and out-of-scope activity IDs instead of reassigning their forecast', () => {
    const row = result().outfit_context[0]!;
    for (const outfit_context of [[row, row], [{ ...row, activity_id: 'unrelated' }]]) {
      expect(applyV13WeatherContext([activity], { outfit_context }, now)).toEqual([activity]);
    }
  });

  it('removes unverified preexisting assertions if Travel is unavailable or returns old/malformed data', async () => {
    const poisoned = {
      ...activity,
      verified_category: 'beach',
      verified_environment: 'OUTDOOR' as const,
      verified_weather: weather,
      verified_weather_band: 'hot',
    };
    for (const rankDresscode of [
      vi.fn(async () => {
        throw new Error('upstream timeout');
      }),
      vi.fn(async () => ({ result_json: '{"status":"READY"}' })),
      vi.fn(async () => ({ result_json: 'not JSON' })),
    ]) {
      expect(
        await enrichV13OutfitContext(
          [poisoned],
          'Asia/Ho_Chi_Minh',
          'TRIP',
          { rankDresscode },
          'correlation',
          now,
        ),
      ).toEqual([activity]);
    }
    expect(
      await enrichV13OutfitContext(
        [poisoned],
        'Asia/Ho_Chi_Minh',
        'TRIP',
        undefined,
        'correlation',
        now,
      ),
    ).toEqual([activity]);
  });
});
