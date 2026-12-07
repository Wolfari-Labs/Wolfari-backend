import { describe, expect, it } from 'vitest';
import { aggregateNotices, classifyExposure, evaluateActivity, RULES } from './engine';
import type { ResolvedActivity, WeatherEvidence, WeatherSample } from './domain';

const now = new Date('2026-12-07T03:00:00Z');
const point = { latitude: 16.05, longitude: 108.2 };
function activity(
  category: string | null,
  overrides: Partial<ResolvedActivity> = {},
): ResolvedActivity {
  return {
    id: 'activity-1',
    category,
    day_key: '2026-12-08',
    exposure: classifyExposure(category),
    starts_at: '2026-12-08T02:00:00Z',
    ends_at: '2026-12-08T04:00:00Z',
    latitude: 16.052,
    longitude: 108.204,
    ...overrides,
  };
}
function weather(sample: WeatherSample, overrides: Partial<WeatherEvidence> = {}): WeatherEvidence {
  return {
    scope: 'DAY',
    provider: 'OPEN_METEO',
    fetched_at: now.toISOString(),
    stale: false,
    is_mock: false,
    day_key: '2026-12-08',
    point,
    timezone: 'Asia/Ho_Chi_Minh',
    samples: [sample],
    ...overrides,
  };
}
const hour = (start: string, end: string, fields: WeatherSample): WeatherSample => ({
  start_at: `2026-12-08T${start}:00Z`,
  end_at: `2026-12-08T${end}:00Z`,
  ...fields,
});
const ids = (
  category: string | null,
  evidence?: WeatherEvidence,
  overrides: Partial<ResolvedActivity> = {},
) =>
  evaluateActivity(activity(category, overrides), evidence, now).all.map(
    (notice) => notice.rule_id,
  );

describe('v2.1 category advice', () => {
  it.each([
    ['museum', []],
    ['historic', ['A06_TERRAIN']],
    ['attraction', []],
    ['viewpoint', ['A06_TERRAIN']],
    ['park', ['A08_INSECT']],
    ['beach', ['A03_SWIM']],
    ['temple', ['C01_TEMPLE']],
    ['gallery', []],
    ['zoo', ['A08_INSECT']],
    ['theme_park', ['A04_WET', 'A09_RIDE']],
    ['old_quarter', ['A06_TERRAIN']],
    ['craft_village', ['A10_CRAFT']],
    ['market', []],
    ['nature_area', ['A05_TREK', 'A06_TERRAIN', 'A08_INSECT']],
    ['performance_venue', []],
    ['water_park', ['A02_WATER_PARK']],
    ['playground', ['A12_PLAY']],
    ['walking_street', []],
    ['bridge', ['A06_TERRAIN']],
    ['cave', ['A01_CAVE', 'A06_TERRAIN']],
    ['waterfall', ['A04_WET', 'A06_TERRAIN', 'A08_INSECT']],
    ['campground', ['A07_CAMP', 'A08_INSECT']],
    ['trailhead', ['A05_TREK', 'A06_TERRAIN', 'A08_INSECT']],
    ['restaurant', []],
    ['food_street', []],
    ['cafe', []],
    ['accommodation', []],
    ['bar_nightlife', []],
    ['shopping', []],
    ['entertainment', ['A12_PLAY']],
    ['sports_recreation', ['A11_SPORT']],
    ['wellness', []],
    ['transport_hub', []],
    ['traveler_service', []],
    ['other', []],
  ])('maps %s without behavior flags', (category, expected) => {
    const result = evaluateActivity(activity(category), undefined, now);
    expect(result.all.map((notice) => notice.rule_id)).toEqual(expected);
    for (const notice of result.all) {
      expect(notice.requirement).toBe('RECOMMENDED');
      expect(notice.advice_type).toBe(category === 'temple' ? 'DIRECT' : 'CONDITIONAL');
      expect(notice.message.startsWith(category === 'temple' ? 'Nên' : 'Nếu')).toBe(true);
    }
  });

  it('does not infer category from a missing/unknown place or modify manual fields', () => {
    const input = { ...activity(null), instruction: 'Giữ nguyên nội dung của người tổ chức.' };
    const before = structuredClone(input);
    expect(evaluateActivity(input, undefined, now).all).toEqual([]);
    expect(evaluateActivity(activity('SWIMMING'), undefined, now).all).toEqual([]);
    expect(input).toEqual(before);
  });

  it('keeps complete automatic advice in all and overflow with a deterministic limit of three', () => {
    const result = evaluateActivity(
      activity('waterfall'),
      weather({ uv_index: 4, rain_probability: 0.8 }),
      now,
    );
    expect(result.all.map((notice) => notice.rule_id)).toEqual([
      'W03_RAIN',
      'W01_UV',
      'A04_WET',
      'A06_TERRAIN',
      'A08_INSECT',
    ]);
    expect(result.visible).toHaveLength(3);
    expect(result.overflow).toHaveLength(2);
    expect([...result.visible, ...result.overflow]).toEqual(result.all);
  });
});

describe('weather evidence and thresholds', () => {
  it.each([
    [2.99, 0.599, []],
    [3, 0.6, ['W03_RAIN', 'W01_UV']],
    [3.01, 0.601, ['W03_RAIN', 'W01_UV']],
  ])('checks daily UV=%s and probability=%s', (uv, rain, expected) => {
    const result = evaluateActivity(
      activity('walking_street'),
      weather({ uv_index: uv, rain_probability: rain }),
      now,
    );
    expect(result.all.map((notice) => notice.rule_id)).toEqual(expected);
    for (const notice of result.all) {
      expect(notice.weather_scope).toBe('DAY');
      expect(notice.message).toContain('trong ngày');
      expect(notice.message).not.toContain('thời gian ghé');
      expect(notice.weather_evidence?.intervals).toEqual([]);
    }
  });

  it('does not substitute air temperature, missing fields, or nonfinite/range-invalid measurements', () => {
    expect(ids('walking_street', weather({}))).toEqual([]);
    expect(
      ids('walking_street', weather({ uv_index: NaN, rain_probability: 60, wind_kmh: Infinity })),
    ).toEqual([]);
    expect(ids('walking_street', weather({ rain_probability: -1, visibility_m: -1 }))).toEqual([]);
    const unsupported = { temperature_max_c: 45, temperature_min_c: 0 };
    expect(ids('walking_street', weather(unsupported as WeatherSample))).toEqual([]);
  });

  it.each([
    ['stale', { stale: true }],
    ['mock', { is_mock: true }],
    ['mock provider', { provider: 'MOCK' }],
    ['old timestamp', { fetched_at: '2026-12-06T23:59:59Z' }],
    ['future timestamp', { fetched_at: '2026-12-07T03:01:01Z' }],
    ['missing timestamp', { fetched_at: '' }],
    ['wrong day', { day_key: '2026-12-09' }],
    ['wrong point', { point: { latitude: 16.06, longitude: 108.2 } }],
    ['wrong calendar', { timezone: 'America/Los_Angeles' }],
  ] satisfies [string, Partial<WeatherEvidence>][])(
    'rejects %s but keeps category advice',
    (_label, overrides) => {
      const result = evaluateActivity(
        activity('park'),
        weather({ rain_probability: 1 }, overrides),
        now,
      );
      expect(result.all.map((notice) => notice.rule_id)).toEqual(['A08_INSECT']);
      expect(result.warnings).toHaveLength(1);
    },
  );

  it('requires a day and bound location before any weather rule can activate', () => {
    expect(ids('walking_street', weather({ uv_index: 9 }), { day_key: null })).toEqual([]);
    expect(ids('walking_street', weather({ uv_index: 9 }), { latitude: null })).toEqual([]);
    expect(
      ids('walking_street', weather({ uv_index: 9 }), { starts_at: null, ends_at: null }),
    ).toEqual(['W01_UV']);
  });

  it.each(['museum', 'temple', 'other', null])(
    'does not apply weather automatically to %s',
    (category) => {
      const result = evaluateActivity(
        activity(category),
        weather({ uv_index: 9, rain_probability: 1 }),
        now,
      );
      expect(result.all.every((notice) => !notice.rule_id.startsWith('W'))).toBe(true);
    },
  );

  it('allows trusted curated outdoor evidence for mixed places but never overrides indoor categories', () => {
    expect(
      ids('temple', weather({ uv_index: 3 }), { exposure: classifyExposure('temple', false) }),
    ).toEqual(['C01_TEMPLE', 'W01_UV']);
    expect(ids('museum', weather({ uv_index: 3 }), { exposure: 'OUTDOOR' })).toEqual([]);
  });

  it('checks the exact feels-like, wind, visibility and explicit-condition boundaries', () => {
    expect(
      ids(
        'trailhead',
        weather({ feels_like_c: 35, wind_kmh: 35, visibility_m: 300, snow_or_ice: true }),
      ),
    ).toEqual([
      'W08_SNOW',
      'W06_FOG',
      'W05_WIND',
      'W02_HEAT',
      'A05_TREK',
      'A06_TERRAIN',
      'A08_INSECT',
    ]);
    expect(ids('walking_street', weather({ feels_like_c: 15 }))).toEqual(['W04_COLD']);
    expect(
      ids('walking_street', weather({ feels_like_c: 15.01, wind_kmh: 34.99, visibility_m: 299 })),
    ).toEqual([]);
    expect(ids('trailhead', weather({ fog: true }))).toContain('W06_FOG');
    expect(ids('walking_street', weather({ heat_alert: true }))).toEqual(['W02_HEAT']);
    expect(ids('walking_street', weather({ rain: true }))).toEqual(['W03_RAIN']);
  });
});

describe('hourly simultaneity and supersedes', () => {
  it('evaluates rain/cold/wind sources before suppression and prioritizes X02 over X04', () => {
    const evidence = weather(
      {},
      {
        scope: 'HOURLY',
        samples: [
          hour('02:00', '03:00', { rain_probability: 0.6, feels_like_c: 15, wind_kmh: 35 }),
        ],
      },
    );
    const before = structuredClone(evidence);
    const result = evaluateActivity(activity('walking_street'), evidence, now);
    expect(result.all.map((notice) => notice.rule_id)).toEqual(['X02_RAIN_COLD_WIND']);
    expect(result.all[0]!.source_rule_ids).toEqual([
      'W03_RAIN',
      'W04_COLD',
      'W05_WIND',
      'W07_WET_COLD',
    ]);
    expect(result.all[0]!.weather_evidence?.intervals).toEqual([
      { start_at: '2026-12-08T02:00:00.000Z', end_at: '2026-12-08T03:00:00.000Z' },
    ]);
    expect(evidence).toEqual(before);
  });

  it.each([
    [{ rain: true, feels_like_c: 15 }, 'W07_WET_COLD'],
    [{ feels_like_c: 15, wind_kmh: 35 }, 'X04_COLD_WIND'],
    [{ feels_like_c: 35, uv_index: 3 }, 'X06_HEAT_UV'],
  ] satisfies [WeatherSample, string][])(
    'activates only the covered composite for %j',
    (sample, expected) => {
      expect(
        ids(
          'walking_street',
          weather({}, { scope: 'HOURLY', samples: [hour('02:00', '03:00', sample)] }),
        ),
      ).toEqual([expected]);
    },
  );

  it('never combines daily extrema or hourly values at disjoint or merely touching times', () => {
    expect(ids('walking_street', weather({ rain: true, feels_like_c: 15, wind_kmh: 35 }))).toEqual([
      'W03_RAIN',
      'W04_COLD',
      'W05_WIND',
    ]);
    expect(
      ids(
        'walking_street',
        weather(
          {},
          {
            scope: 'HOURLY',
            samples: [
              hour('02:00', '03:00', { feels_like_c: 35 }),
              hour('03:00', '04:00', { uv_index: 9 }),
            ],
          },
        ),
      ),
    ).toEqual(['W01_UV', 'W02_HEAT']);
  });

  it('intersects actual forecast intervals rather than trusting equal array positions', () => {
    const result = evaluateActivity(
      activity('walking_street'),
      weather(
        {},
        {
          scope: 'HOURLY',
          samples: [
            hour('01:00', '03:00', { feels_like_c: 15 }),
            hour('02:30', '04:00', { wind_kmh: 35 }),
          ],
        },
      ),
      now,
    );
    const composite = result.all.find((notice) => notice.rule_id === 'X04_COLD_WIND')!;
    expect(composite.weather_evidence?.intervals).toEqual([
      { start_at: '2026-12-08T02:30:00.000Z', end_at: '2026-12-08T03:00:00.000Z' },
    ]);
    expect(
      result.all.find((notice) => notice.rule_id === 'W04_COLD')?.weather_evidence?.intervals,
    ).toEqual([{ start_at: '2026-12-08T02:00:00.000Z', end_at: '2026-12-08T02:30:00.000Z' }]);
    expect(
      result.all.find((notice) => notice.rule_id === 'W05_WIND')?.weather_evidence?.intervals,
    ).toEqual([{ start_at: '2026-12-08T03:00:00.000Z', end_at: '2026-12-08T04:00:00.000Z' }]);
  });

  it('ignores hourly data without valid visit times or forecast overlap', () => {
    const evidence = weather(
      {},
      { scope: 'HOURLY', samples: [hour('08:00', '09:00', { rain: true })] },
    );
    expect(ids('walking_street', evidence)).toEqual([]);
    expect(ids('walking_street', evidence, { starts_at: null })).toEqual([]);
    expect(
      ids('walking_street', weather({}, { scope: 'HOURLY', samples: [{ uv_index: 9 }] })),
    ).toEqual([]);
  });

  it('cannot activate any retired ID even with all category/weather inputs', () => {
    const result = evaluateActivity(
      activity('trailhead'),
      weather(
        {},
        {
          scope: 'HOURLY',
          samples: [
            hour('02:00', '03:00', {
              rain: true,
              feels_like_c: 15,
              wind_kmh: 35,
              uv_index: 9,
              fog: true,
              snow_or_ice: true,
            }),
          ],
        },
      ),
      now,
    );
    expect(result.all.some((notice) => RULES.retired.includes(notice.rule_id))).toBe(false);
    expect(result.all.some((notice) => notice.rule_id === 'A08_INSECT')).toBe(true);
  });
});

describe('multi-activity aggregation', () => {
  it('groups identical daily advice while retaining every occurrence and complete by_activity data', () => {
    const first = evaluateActivity(activity('park'), weather({ rain_probability: 1 }), now);
    const second = evaluateActivity(
      activity('walking_street', { id: 'activity-2' }),
      weather({ rain_probability: 1 }),
      now,
    );
    const before = structuredClone([first, second]);
    const result = aggregateNotices([first, second]);
    expect(result.shared_notices.map((notice) => [notice.rule_id, notice.activity_ids])).toEqual([
      ['W03_RAIN', ['activity-1', 'activity-2']],
    ]);
    expect(result.individual_notices).toEqual([
      { activity_id: 'activity-1', rule_id: 'A08_INSECT' },
    ]);
    expect(result.by_activity).toEqual(before);
  });

  it('treats repeat visits to the same place as distinct activities and separates different or unknown days', () => {
    const result = aggregateNotices([
      evaluateActivity(activity('beach', { id: 'first' }), undefined, now),
      evaluateActivity(activity('beach', { id: 'repeat' }), undefined, now),
      evaluateActivity(
        activity('beach', { id: 'other-day', day_key: '2026-12-09' }),
        undefined,
        now,
      ),
      evaluateActivity(activity('beach', { id: 'no-day', day_key: null }), undefined, now),
    ]);
    expect(result.by_activity).toHaveLength(4);
    expect(result.shared_notices[0]!.activity_ids).toEqual(['first', 'repeat']);
    expect(result.individual_notices).toContainEqual({
      activity_id: 'other-day',
      rule_id: 'A03_SWIM',
    });
    expect(result.individual_notices).toContainEqual({
      activity_id: 'no-day',
      rule_id: 'A03_SWIM',
    });
  });

  it('preserves per-activity hourly contexts without claiming simultaneous weather across places', () => {
    const first = evaluateActivity(
      activity('walking_street'),
      weather(
        {},
        {
          scope: 'HOURLY',
          samples: [hour('02:00', '03:00', { rain: true })],
        },
      ),
      now,
    );
    const second = evaluateActivity(
      activity('walking_street', { id: 'activity-2' }),
      weather(
        {},
        {
          scope: 'HOURLY',
          samples: [hour('03:00', '04:00', { rain: true })],
        },
      ),
      now,
    );
    const result = aggregateNotices([first, second]);
    expect(
      result.shared_notices[0]!.contexts.map(
        (context) => context.weather_evidence?.intervals[0]!.start_at,
      ),
    ).toEqual(['2026-12-08T02:00:00.000Z', '2026-12-08T03:00:00.000Z']);
  });

  it('returns one conditional change-of-clothes advisory only for compatible categories on the same known day', () => {
    const result = aggregateNotices([
      evaluateActivity(activity('temple', { id: 'temple' }), undefined, now),
      evaluateActivity(activity('beach', { id: 'beach' }), undefined, now),
      evaluateActivity(activity('water_park', { id: 'water' }), undefined, now),
      evaluateActivity(
        activity('temple', { id: 'other-day', day_key: '2026-12-09' }),
        undefined,
        now,
      ),
    ]);
    expect(result.advisories).toHaveLength(1);
    expect(result.advisories[0]).toMatchObject({
      advice_type: 'CONDITIONAL',
      requirement: 'RECOMMENDED',
      day_key: '2026-12-08',
      activity_ids: ['temple', 'beach', 'water'],
    });
    expect(result.advisories[0]!.message).toMatch(/^Nếu/);
    expect(
      aggregateNotices([
        evaluateActivity(activity('temple', { day_key: null }), undefined, now),
        evaluateActivity(activity('beach', { id: 'beach', day_key: null }), undefined, now),
      ]).advisories,
    ).toEqual([]);
  });

  it('deduplicates warnings and supports empty scopes', () => {
    const result = aggregateNotices([
      evaluateActivity(activity('park'), weather({ uv_index: 3 }, { stale: true }), now),
      evaluateActivity(
        activity('park', { id: 'activity-2' }),
        weather({ uv_index: 3 }, { stale: true }),
        now,
      ),
    ]);
    expect(result.warnings).toEqual([
      { code: 'WEATHER_UNUSABLE', activity_ids: ['activity-1', 'activity-2'] },
    ]);
    expect(aggregateNotices([])).toEqual({
      rule_version: '2.1',
      by_activity: [],
      shared_notices: [],
      individual_notices: [],
      advisories: [],
      warnings: [],
    });
  });
});
