import { describe, expect, it } from 'vitest';
import type { ConceptRecommendationResult, OutfitActivityContext } from './concept-recommendation';
import { DRESSCODE_V13_MAPPINGS, dresscodeV13CatalogView } from './dresscode-v13-catalog';
import { v13DestinationId, v13Gate, v13Trend, v13Weather } from './dresscode-v13-policy';
import { recommendOutfits, v13MappingsForActivity } from './dresscode-v13-recommendation';

const NOW = new Date('2026-12-10T03:00:00.000Z');
const OPTIONS = { as_of: '2026-12-10', now: NOW };
const activity = (overrides: Partial<OutfitActivityContext> = {}): OutfitActivityContext => ({
  id: 'visit-1',
  activity_type: 'SIGHTSEEING',
  provider: null,
  provider_place_id: null,
  metadata: { category: 'museum' },
  plan_date: '2026-12-10',
  duration_minutes: 60,
  ...overrides,
});
const items = (result: ConceptRecommendationResult) => [
  ...result.outfits,
  ...result.discovery_outfits,
];
const score = (result: ConceptRecommendationResult, id: string) => {
  const found = items(result).find((item) => item.id === id);
  expect(found, `Expected recommendation ${id}`).toBeDefined();
  return found!.score;
};
const forecast = (
  overrides: Partial<NonNullable<OutfitActivityContext['verified_weather']>> = {},
): NonNullable<OutfitActivityContext['verified_weather']> => ({
  tag: 'HOT_SUNNY',
  source: 'OPEN_METEO_FORECAST',
  fetched_at: '2026-12-10T02:30:00.000Z',
  forecast_date: '2026-12-10',
  ...overrides,
});
const hoiAn = (overrides: Partial<OutfitActivityContext> = {}) =>
  activity({
    provider: 'WOLFARI',
    provider_place_id: 'dn-pho-co-hoi-an',
    metadata: { category: 'old_quarter' },
    activity_type: 'PHOTO',
    ...overrides,
  });

describe('v13 recommendation integration', () => {
  it('keeps colors independent and carries canonical reference images into recommendations', () => {
    const catalog = dresscodeV13CatalogView();
    expect(catalog).toHaveLength(62);
    expect(catalog.every((style) => style.recommended_colors.length === 0)).toBe(true);
    expect(catalog.every((style) => style.reference_image?.usage_status === 'REFERENCE_ONLY')).toBe(
      true,
    );
    const result = recommendOutfits([hoiAn()], 'ACTIVITY', OPTIONS);
    for (const style of items(result)) {
      const canonical = catalog.find((item) => item.id === style.id)!;
      expect(style.reference_image).toEqual(canonical.reference_image);
      expect(style.reference_image).not.toBe(canonical.reference_image);
    }
    expect(items(result).every((style) => style.recommended_colors.length === 0)).toBe(true);
  });

  it('uses category fallback without guessing cultural identity from a name or province', () => {
    const visit = activity({
      metadata: { category: 'historic', province: 'Huế', destination_id: 'hue_dai_noi' },
      name: 'Đại Nội / Ngọ Môn',
      address: 'Huế',
    });
    expect(v13DestinationId(visit)).toBeNull();
    expect(v13MappingsForActivity(visit).every((mapping) => mapping.scope === 'Category')).toBe(
      true,
    );
    const result = recommendOutfits([visit], 'ACTIVITY', OPTIONS);
    expect(result.reason).toBe('READY');
    expect(result.discovery_outfits).toEqual([]);
    expect(items(result).some((item) => item.id.startsWith('ao_'))).toBe(false);
  });

  it('prefers the reviewed exact provider identity and offers áo dài separately for its occurrence', () => {
    const visit = hoiAn();
    expect(v13DestinationId(visit)).toBe('hoi_an_old_town');
    expect(
      v13MappingsForActivity(visit).every(
        (mapping) => mapping.scope === 'Destination' && mapping.scope_id === 'hoi_an_old_town',
      ),
    ).toBe(true);
    const result = recommendOutfits([visit], 'ACTIVITY', OPTIONS);
    expect(result.discovery_outfits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'ao_dai',
          kind: 'special',
          matched_activity_ids: ['visit-1'],
        }),
      ]),
    );
    expect(result.outfits.some((item) => item.id === 'ao_dai')).toBe(false);
    expect(items(result)).toHaveLength(3);
    expect(result.outfits[0]?.id).toBe('casual_nang_dong');
    expect(new Set(items(result).map((item) => item.id)).size).toBe(items(result).length);
  });

  it('provides a score-only top three before the existing distinctive/editor selection', () => {
    const result = recommendOutfits([hoiAn()], 'ACTIVITY', OPTIONS);
    expect(items(result).map((item) => item.id)).toEqual([
      'casual_nang_dong',
      'ao_dai',
      'coquette_lang_man',
    ]);
    expect(result.top_scored_outfits?.map((item) => item.id)).toEqual([
      'casual_nang_dong',
      'retro_70s',
      'ao_dai',
    ]);
    const [first, second, third] = result.top_scored_outfits!;
    expect(first!.score).toBeGreaterThan(second!.score);
    expect(second!.score).toBeGreaterThan(third!.score);
    expect(third).toEqual(result.discovery_outfits.find((item) => item.id === 'ao_dai'));
    expect(result.top_scored_outfits!.every((item) => Number.isFinite(item.score))).toBe(true);
    expect(recommendOutfits([hoiAn(), hoiAn()], 'ACTIVITY', OPTIONS).top_scored_outfits).toEqual(
      result.top_scored_outfits,
    );
  });

  it('does not invent preview choices when fewer than three styles are eligible', () => {
    const result = recommendOutfits(
      [activity({ metadata: { category: 'market' } })],
      'ACTIVITY',
      OPTIONS,
    );
    expect(result.top_scored_outfits?.map((item) => item.id)).toEqual([
      'casual_nang_dong',
      'streetwear_phom_rong',
    ]);
    expect(result.top_scored_outfits?.[0]?.score).toBe(result.top_scored_outfits?.[1]?.score);
    expect(recommendOutfits([], 'TRIP', OPTIONS).top_scored_outfits).toEqual([]);
    const blocked = recommendOutfits(
      [
        hoiAn({
          metadata: {
            category: 'old_quarter',
            dresscode_rules: { retro_70s: { status: 'BLOCK' } },
          },
        }),
      ],
      'ACTIVITY',
      OPTIONS,
    );
    expect(blocked.top_scored_outfits?.some((item) => item.id === 'retro_70s')).toBe(false);
  });

  it('never promotes Bà Nà as a whole to a French Village or an arbitrary cultural outfit', () => {
    const visit = activity({
      provider: 'WOLFARI',
      provider_place_id: 'dn-ba-na-hills',
      metadata: { category: 'theme_park' },
      name: 'Làng Pháp – Bà Nà',
      activity_type: 'PHOTO',
    });
    expect(v13DestinationId(visit)).toBeNull();
    expect(
      items(recommendOutfits([visit], 'ACTIVITY', OPTIONS)).some(
        (item) => item.id === 'co_phuc_chau_au_ba_na',
      ),
    ).toBe(false);
  });

  it('requires a photo context for coquette even at an exact destination', () => {
    const ordinary = recommendOutfits(
      [hoiAn({ activity_type: 'SIGHTSEEING' })],
      'ACTIVITY',
      OPTIONS,
    );
    const photo = recommendOutfits([hoiAn()], 'ACTIVITY', OPTIONS);
    expect(items(ordinary).some((item) => item.id === 'coquette_lang_man')).toBe(false);
    expect(items(photo).some((item) => item.id === 'coquette_lang_man')).toBe(true);
  });

  it('cannot use an ordinary duplicate mapping to bypass the photo gate', () => {
    for (const styleId of ['preppy_hoc_duong', 'cottagecore_dong_que']) {
      const mapping = DRESSCODE_V13_MAPPINGS.find(
        (row) =>
          row.scope === 'Destination' &&
          row.scope_id === 'da_lat_cau_dat' &&
          row.style_id === styleId,
      )!;
      expect(mapping.variants).toHaveLength(2);
      expect(v13Gate(mapping, activity(), ['viewpoint'], null).allowed).toBe(false);
      expect(
        v13Gate(mapping, activity({ activity_type: 'PHOTO' }), ['viewpoint'], null).allowed,
      ).toBe(true);
    }
  });

  it('honors manual BLOCK for the entire scope even on an occurrence outside the candidate mapping', () => {
    const museum = activity({ id: 'museum', duration_minutes: 240 });
    const nature = activity({
      id: 'nature',
      metadata: { category: 'nature_area' },
      duration_minutes: 60,
    });
    const baseline = recommendOutfits([museum, nature], 'DAY', OPTIONS);
    expect(items(baseline).some((item) => item.id === 'old_money_co_dien')).toBe(true);
    expect(
      v13MappingsForActivity(nature).some((mapping) => mapping.style_id === 'old_money_co_dien'),
    ).toBe(false);
    const blocked = recommendOutfits(
      [
        museum,
        {
          ...nature,
          metadata: {
            ...nature.metadata,
            dresscode_rules: { old_money_co_dien: { status: 'BLOCK' } },
          },
        },
      ],
      'DAY',
      OPTIONS,
    );
    expect(items(blocked).some((item) => item.id === 'old_money_co_dien')).toBe(false);
  });

  it.each(['DAY', 'SESSION', 'TRIP'] as const)(
    'keeps usable suggestions for %s and names the one occurrence without a place type',
    (scope) => {
      const result = recommendOutfits(
        [
          activity({ id: 'known', duration_minutes: 600 }),
          activity({ id: 'missing', metadata: null, duration_minutes: 1 }),
        ],
        scope,
        OPTIONS,
      );
      expect(result.reason).toBe('READY');
      expect(items(result).length).toBeGreaterThan(0);
      for (const item of items(result)) {
        expect(item.coverage).toBeCloseTo(600 / 601);
        expect(item.matched_activity_ids).toEqual(['known']);
        // Unknown is not the same as unsuitable.
        expect(item.not_recommended_activity_ids).toEqual([]);
        expect(item.missing_context_activity_ids).toEqual(['missing']);
      }
      expect(result.missing_context).toContainEqual({
        activity_id: 'missing',
        fields: ['place_type_tags'],
      });
    },
  );

  it('keeps missing day assignments visible instead of scoring an incomplete whole trip', () => {
    const result = recommendOutfits(
      [activity({ id: 'dated' }), activity({ id: 'undated', plan_date: null })],
      'TRIP',
      OPTIONS,
    );
    expect(items(result)).toEqual([]);
    expect(result.missing_context).toContainEqual({
      activity_id: 'undated',
      fields: ['plan_date'],
    });
  });

  it('keeps suggestions when one of several occurrences has no day', () => {
    const dated = ['a', 'b', 'c'].map((id) => activity({ id }));
    const result = recommendOutfits(
      [...dated, activity({ id: 'undated', plan_date: null })],
      'TRIP',
      OPTIONS,
    );
    expect(result.reason).toBe('READY');
    expect(result.missing_context).toEqual([{ activity_id: 'undated', fields: ['plan_date'] }]);
    for (const item of items(result)) {
      expect(item.coverage).toBe(0.75);
      expect(item.score).toBeGreaterThan(0);
      expect(item.missing_context_activity_ids).toEqual(['undated']);
    }
  });

  it.each([
    ['DAY', 0.6, 3, 2],
    ['TRIP', 0.7, 7, 3],
  ] as const)(
    'counts incomplete occurrences against the unchanged %s threshold of %d',
    (scope, coverage, known, missing) => {
      const visits = [
        ...Array.from({ length: known }, (_, i) => activity({ id: 'known-' + i })),
        ...Array.from({ length: missing }, (_, i) =>
          activity({ id: 'missing-' + i, metadata: null }),
        ),
      ];
      expect(items(recommendOutfits(visits, scope, OPTIONS))[0]?.coverage).toBeCloseTo(coverage);
      const below = recommendOutfits(visits.slice(1), scope, OPTIONS);
      expect(items(below)).toEqual([]);
      expect(below.reason).toBe('NEED_CONTEXT');
      expect(below.missing_context).toHaveLength(missing);
    },
  );

  it('still rejects a trip when a whole day has only incomplete occurrences', () => {
    const result = recommendOutfits(
      [
        ...['a', 'b', 'c'].map((id) => activity({ id })),
        activity({ id: 'missing', plan_date: '2026-12-11', metadata: null }),
      ],
      'TRIP',
      OPTIONS,
    );
    expect(items(result)).toEqual([]);
    expect(result.reason).toBe('NEED_CONTEXT');
  });

  it('uses fresh forecasts only for the same scheduled date', () => {
    const visit = activity({ verified_weather: forecast() });
    expect(v13Weather(visit, NOW)).toEqual({
      band: 'hot',
      source: 'OPEN_METEO_FORECAST',
      resolution: 'DAILY_FORECAST_PROXY',
    });
    const result = recommendOutfits([visit], 'ACTIVITY', OPTIONS);
    expect(score(result, 'old_money_co_dien')).toBeCloseTo(
      0.5 * 0.7 + 0.3 * (98 / 209) + 0.2 * 0.5,
    );
  });

  it.each([
    { fetched_at: '2026-12-09T23:59:59.000Z' },
    { fetched_at: '2026-12-10T03:00:01.000Z' },
    { fetched_at: 'not-a-date' },
    { forecast_date: '2026-12-11' },
    { stale: true },
    { is_mock: true },
    { source: '' },
    { tag: 'UNKNOWN' },
  ])(
    'treats invalid weather %j as missing instead of granting comfort or safety clearance',
    (patch) => {
      const visit = activity({ verified_weather: forecast(patch), verified_weather_band: 'hot' });
      expect(v13Weather(visit, NOW)).toBeNull();
      const missing = recommendOutfits([activity()], 'ACTIVITY', OPTIONS);
      const invalid = recommendOutfits([visit], 'ACTIVITY', OPTIONS);
      expect(score(invalid, 'old_money_co_dien')).toBeCloseTo(score(missing, 'old_money_co_dien'));
    },
  );

  it('does not use outdoor weather comfort for an indoor occurrence', () => {
    const visit = activity({
      verified_environment: 'INDOOR',
      verified_weather: forecast(),
      verified_weather_band: 'hot',
    });
    expect(v13Weather(visit, NOW)).toBeNull();
  });

  it('filters incompatible hot/cold styles before ranking and does not clear heavy clothes without weather', () => {
    const layered = DRESSCODE_V13_MAPPINGS.find(
      (mapping) => mapping.style_id === 'phoi_lop_troi_mat',
    )!;
    expect(v13Gate(layered, activity(), ['viewpoint'], null).allowed).toBe(false);
    expect(
      v13Gate(layered, activity(), ['viewpoint'], {
        band: 'hot',
        source: 'SERVER_CONFIRMED',
        resolution: 'SERVER_CONFIRMED_BAND',
      }).allowed,
    ).toBe(false);
    expect(
      v13Gate(layered, activity(), ['viewpoint'], {
        band: 'cold',
        source: 'SERVER_CONFIRMED',
        resolution: 'SERVER_CONFIRMED_BAND',
      }).allowed,
    ).toBe(true);
    const result = recommendOutfits(
      [
        activity({
          metadata: { category: 'beach' },
          activity_type: 'BEACH',
          verified_weather_band: 'cold',
        }),
      ],
      'ACTIVITY',
      OPTIONS,
    );
    for (const id of ['nghi_duong_bien', 'tropical_casual', 'do_bo_di_bien'])
      expect(items(result).some((item) => item.id === id)).toBe(false);
  });

  it('never equates an ordinary visit to a water park with permission to recommend swimwear', () => {
    const visit = activity({ metadata: { category: 'water_park' } });
    expect(
      items(recommendOutfits([visit], 'ACTIVITY', OPTIONS)).some(
        (item) => item.id === 'do_boi_nhom',
      ),
    ).toBe(false);
    const swimming = {
      ...visit,
      activity_type: 'SWIMMING',
      metadata: {
        category: 'water_park',
        dresscode_rules: { do_boi_nhom: { status: 'OK' } },
      },
    };
    expect(
      items(recommendOutfits([swimming], 'ACTIVITY', OPTIONS)).some(
        (item) => item.id === 'do_boi_nhom',
      ),
    ).toBe(true);
  });

  it('expires broad-group trend proxies without issuing live-trend labels or treating no evidence as popularity', () => {
    expect(v13Trend('old_money_co_dien', '2026-12-10')).toMatchObject({
      status: 'supported_group_proxy',
      live_trend_label_authorized: false,
    });
    expect(v13Trend('old_money_co_dien', '2028-01-01')).toMatchObject({
      score: 0,
      status: 'expired',
    });
    expect(v13Trend('old_money_co_dien', '2026-01-01')).toMatchObject({
      score: 0,
      status: 'not_yet_published',
    });
    expect(v13Trend('anime_cosplay', '2026-12-10')).toMatchObject({
      score: 0,
      status: 'unsupported',
    });
    const expired = recommendOutfits([activity()], 'ACTIVITY', {
      ...OPTIONS,
      as_of: '2028-01-01',
    });
    expect(score(expired, 'old_money_co_dien')).toBeCloseTo(0.35 / 0.8);
  });

  it('does not add score for duration, group composition, family, or ordinary activity labels', () => {
    const baseline = recommendOutfits([activity()], 'ACTIVITY', OPTIONS);
    const changed = recommendOutfits(
      [
        activity({
          activity_type: 'SHOPPING',
          duration_minutes: 600,
          planned_duration_hours: 10,
          metadata: {
            category: 'museum',
            group_size: 20,
            genders: ['male', 'female'],
            style_family: 'Minimal',
            prefer_diversity: true,
          },
        }),
      ],
      'ACTIVITY',
      OPTIONS,
    );
    expect(items(changed).map((item) => item.id)).toEqual(items(baseline).map((item) => item.id));
    for (const item of items(baseline)) expect(score(changed, item.id)).toBeCloseTo(item.score, 12);
  });

  it('aggregates visits within each day, then gives each trip day equal score weight', () => {
    const dayOne = activity({ id: 'day-one', plan_date: '2026-12-10', duration_minutes: 60 });
    const dayTwo = hoiAn({
      id: 'day-two',
      plan_date: '2026-12-11',
      duration_minutes: 540,
    });
    const first = recommendOutfits([dayOne], 'ACTIVITY', OPTIONS);
    const second = recommendOutfits([dayTwo], 'ACTIVITY', OPTIONS);
    const trip = recommendOutfits([dayOne, dayTwo], 'TRIP', OPTIONS);
    expect(score(trip, 'casual_nang_dong')).toBeCloseTo(
      (score(first, 'casual_nang_dong') + score(second, 'casual_nang_dong')) / 2,
    );
  });

  it('returns reproducible unique results and rejects a multi-occurrence ACTIVITY scope', () => {
    const first = recommendOutfits([hoiAn()], 'ACTIVITY', OPTIONS);
    const repeated = recommendOutfits([hoiAn(), hoiAn()], 'ACTIVITY', OPTIONS);
    expect(repeated).toEqual(first);
    const invalid = recommendOutfits(
      [activity({ id: 'one' }), activity({ id: 'two' })],
      'ACTIVITY',
      OPTIONS,
    );
    expect(items(invalid)).toEqual([]);
    expect(invalid.reason).toBe('NO_CONTEXT_MATCH');
  });
});
