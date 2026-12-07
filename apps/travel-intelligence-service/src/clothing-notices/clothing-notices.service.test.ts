import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StructuredLogger } from '@wolfari/common';
import type { DatabaseProvider } from '@wolfari/database';
import type { WeatherService } from '../weather.service';
import { ClothingNoticesService, parseClothingNoticesContext } from './clothing-notices.service';
import { ClothingNoticesWeatherAdapter } from './weather.adapter';

const now = new Date('2026-12-07T03:00:00Z');
const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
type SnapshotActivity = ReturnType<typeof parseClothingNoticesContext>['activities'][number];
const activity: SnapshotActivity = {
  id: id(1),
  category_candidates: ['beach'],
  plan_date: '2026-12-08',
  starts_at: '2026-12-08T01:00:00Z',
  ends_at: '2026-12-08T02:00:00Z',
  latitude: 16.061,
  longitude: 108.241,
  provider: 'WOLFARI',
  provider_place_id: 'dn-beach',
};
const poi: {
  wolfari_key: string;
  category: string;
  indoor: boolean | null;
  latitude: string;
  longitude: string;
  source_dataset: string;
} = {
  wolfari_key: 'dn-beach',
  category: 'beach',
  indoor: null,
  latitude: '16.061000',
  longitude: '108.241000',
  source_dataset: 'golden',
};
function setup(rows = [poi]) {
  const query = vi.fn(async (sql: string) => {
    if (!sql.includes('FROM pois')) throw new Error('Unexpected database access');
    return { rows };
  });
  const lookup = vi.fn(async () => ({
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
          temperature_max_c: 45,
          temperature_min_c: 0,
          uv_index: 3,
          rain_probability: 0.6,
        },
      ],
    ]),
    fetched_at: now,
    stale: false,
    is_mock: false,
    provider: 'OPEN_METEO',
  }));
  const adapter = new ClothingNoticesWeatherAdapter({ lookup } as unknown as WeatherService);
  const service = new ClothingNoticesService({ query } as unknown as DatabaseProvider, adapter);
  return {
    service,
    query,
    lookup,
    run: (activities = [activity], timezone = 'Asia/Ho_Chi_Minh') =>
      service.evaluate({ timezone, activities }, now),
  };
}

beforeEach(() => vi.spyOn(StructuredLogger.prototype, 'log').mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

describe('ClothingNoticesService', () => {
  it('uses current DAILY evidence for UV/rain only and keeps category advice conditional', async () => {
    const f = setup();
    const result = await f.run();
    expect(result.rule_version).toBe('2.1');
    expect(result.by_activity[0]!.all.map((notice) => notice.rule_id).sort()).toEqual([
      'A03_SWIM',
      'W01_UV',
      'W03_RAIN',
    ]);
    expect(result.by_activity[0]!.visible).toHaveLength(3);
    for (const notice of result.by_activity[0]!.all) {
      expect(notice.requirement).toBe('RECOMMENDED');
      expect(notice.advice_type).toBe('CONDITIONAL');
      if (notice.rule_id.startsWith('W')) {
        expect(notice.weather_scope).toBe('DAY');
        expect(notice.message).toContain('trong ngày');
      }
    }
    expect(f.query).toHaveBeenCalledOnce();
    expect(f.query.mock.calls[0]![0]).toMatch(/SELECT .*FROM pois/s);
    expect(f.query.mock.calls[0]![0]).not.toMatch(/\b(?:INSERT|UPDATE|DELETE)\b/);
  });

  it('resolves the authoritative POI category and keeps INDOOR categories blocked even with curated outdoor flags', async () => {
    const f = setup([{ ...poi, category: 'museum', indoor: false }]);
    const result = await f.run();
    expect(result.by_activity[0]).toMatchObject({
      category: 'museum',
      exposure: 'INDOOR',
      all: [],
    });
    expect(f.lookup).not.toHaveBeenCalled();
  });

  it('accepts explicit curated exposure but never infers exposure from null or bulk-source false', async () => {
    for (const [source_dataset, indoor, expected] of [
      ['golden', false, true],
      ['golden', null, false],
      ['overture', false, false],
    ] as const) {
      const f = setup([{ ...poi, category: 'temple', source_dataset, indoor }]);
      const result = await f.run();
      expect(result.by_activity[0]!.all.some((notice) => notice.rule_id === 'C01_TEMPLE')).toBe(
        true,
      );
      expect(result.by_activity[0]!.all.some((notice) => notice.rule_id === 'W03_RAIN')).toBe(
        expected,
      );
      expect(f.lookup.mock.calls.length).toBe(expected ? 1 : 0);
    }
    const indoor = setup([{ ...poi, indoor: true }]);
    expect((await indoor.run()).by_activity[0]!.exposure).toBe('INDOOR');
    expect(indoor.lookup).not.toHaveBeenCalled();
  });

  it('falls back to the stored category when catalogue coordinates do not match', async () => {
    const f = setup([{ ...poi, latitude: '16.80', category: 'beach', indoor: false }]);
    const result = await f.run([{ ...activity, category_candidates: ['temple'] }]);
    expect(result.by_activity[0]).toMatchObject({ category: 'temple', exposure: 'MIXED' });
    expect(result.by_activity[0]!.all.map((notice) => notice.rule_id)).toEqual(['C01_TEMPLE']);
    expect(result.warnings).toContainEqual({
      code: 'POI_LOCATION_MISMATCH',
      activity_ids: [activity.id],
    });
    expect(f.lookup).not.toHaveBeenCalled();
  });

  it('retains repeated place occurrences and only shares notices within the same known day', async () => {
    const f = setup();
    const sameDay = await f.run([activity, { ...activity, id: id(2) }]);
    expect(sameDay.by_activity.map((entry) => entry.activity_id)).toEqual([id(1), id(2)]);
    expect(sameDay.shared_notices).toHaveLength(3);
    expect(sameDay.shared_notices.every((entry) => entry.activity_ids.length === 2)).toBe(true);
    expect(f.lookup).toHaveBeenCalledOnce();
    const differentDays = await f.run([
      activity,
      {
        ...activity,
        id: id(2),
        plan_date: '2026-12-09',
        starts_at: '2026-12-09T01:00:00Z',
        ends_at: '2026-12-09T02:00:00Z',
      },
    ]);
    expect(differentDays.shared_notices).toEqual([]);
    expect(differentDays.individual_notices).toHaveLength(6);
  });

  it('handles missing/ambiguous category without interpreting behavior or free text', async () => {
    const f = setup([]);
    const result = await f.run([
      { ...activity, provider: null, provider_place_id: null, category_candidates: [] },
      {
        ...activity,
        id: id(2),
        provider: null,
        provider_place_id: null,
        category_candidates: ['temple', 'beach'],
      },
    ]);
    expect(result.by_activity.every((entry) => entry.category === null && !entry.all.length)).toBe(
      true,
    );
    expect(result.warnings.map((warning) => warning.code)).toEqual(
      expect.arrayContaining(['CATEGORY_UNAVAILABLE', 'CATEGORY_AMBIGUOUS']),
    );
    expect(f.query).not.toHaveBeenCalled();
    expect(f.lookup).not.toHaveBeenCalled();
  });

  it('retains category results when the provider fails or the Trip calendar is unsupported', async () => {
    const f = setup();
    f.lookup.mockRejectedValueOnce(new Error('offline'));
    const failed = await f.run();
    expect(failed.by_activity[0]!.all.map((notice) => notice.rule_id)).toEqual(['A03_SWIM']);
    expect(failed.warnings.map((warning) => warning.code)).toContain(
      'WEATHER_PROVIDER_UNAVAILABLE',
    );
    const utc = await f.run([activity], 'UTC');
    expect(utc.by_activity[0]!.all.map((notice) => notice.rule_id)).toEqual(['A03_SWIM']);
    expect(utc.warnings.map((warning) => warning.code)).toContain('FORECAST_DAY_TIMEZONE_MISMATCH');
  });

  it('evaluates 200 occurrences with one catalogue query and preserves every occurrence', async () => {
    const f = setup();
    const result = await f.run(
      Array.from({ length: 200 }, (_, index) => ({ ...activity, id: id(index + 1) })),
    );
    expect(result.by_activity).toHaveLength(200);
    expect(f.query).toHaveBeenCalledOnce();
    expect(f.lookup).toHaveBeenCalledOnce();
    expect(result.shared_notices.every((notice) => notice.activity_ids.length === 200)).toBe(true);
  });
});

describe('authoritative clothing-notices context validation', () => {
  const context = () => ({ timezone: 'Asia/Ho_Chi_Minh', activities: [activity] });
  it('allows undated/unscheduled activities without fabricating a date', () => {
    expect(
      parseClothingNoticesContext({
        ...context(),
        activities: [{ ...activity, starts_at: null, ends_at: null, plan_date: null }],
      }).activities[0]!.plan_date,
    ).toBeNull();
  });
  it.each([
    { timezone: 'invented/timezone', activities: [activity] },
    { ...context(), weather: { uv_index: 10 } },
    { ...context(), activities: [{ ...activity, activity_type: 'SWIMMING' }] },
    { ...context(), activities: [{ ...activity, category_candidates: ['invented'] }] },
    { ...context(), activities: [{ ...activity, plan_date: '2026-12-09' }] },
    { ...context(), activities: [{ ...activity, plan_date: '2026-02-30' }] },
    { ...context(), activities: [{ ...activity, latitude: Number.NaN }] },
    { ...context(), activities: [{ ...activity, latitude: 91 }] },
    { ...context(), activities: [{ ...activity, starts_at: 'tomorrow' }] },
    {
      ...context(),
      activities: [
        {
          ...activity,
          starts_at: '2026-02-31T01:00:00Z',
          ends_at: '2026-03-03T02:00:00Z',
          plan_date: '2026-03-03',
        },
      ],
    },
    { ...context(), activities: [activity, activity] },
    {
      ...context(),
      activities: Array.from({ length: 201 }, (_, index) => ({ ...activity, id: id(index + 1) })),
    },
  ])('rejects malformed or injected context %#', (input) => {
    expect(() => parseClothingNoticesContext(input)).toThrow('VALIDATION_FAILED');
  });
});
