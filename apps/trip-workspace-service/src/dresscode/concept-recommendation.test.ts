import { describe, expect, it } from 'vitest';
import { CONCEPT_CATALOG_DATA, CONCEPT_SOURCE_SHA256 } from './concept-catalog-data';
import {
  ACTIVE_CONCEPT_CATALOG,
  CATEGORY_PLACE_TAGS,
  PLACE_TYPE_LABELS_VI,
  activeOutfitCatalogView,
  evaluateConceptVisit as evaluateConfiguredVisit,
  normalizeOutfitVisit,
  recommendOutfits as recommendConfiguredOutfits,
  type ConceptDefinition,
  type NormalizedOutfitVisit,
  type OutfitActivityContext,
  type RecommendationScopeType,
} from './concept-recommendation';
import { resolveConceptRanking, type ConfiguredConceptRanking } from './concept-ranking-data';

const AS_OF = '2026-12-10';
const recommendOutfits = (
  activities: readonly OutfitActivityContext[],
  scope: RecommendationScopeType,
) => recommendConfiguredOutfits(activities, scope, { as_of: AS_OF });
const evaluateConceptVisit = (
  style: ConceptDefinition,
  visit: NormalizedOutfitVisit,
  ranking = resolveConceptRanking(style.id, visit, AS_OF),
) => evaluateConfiguredVisit(style, visit, ranking);
const activity = (
  id: string,
  overrides: Partial<OutfitActivityContext> = {},
): OutfitActivityContext => ({
  id,
  activity_type: 'SIGHTSEEING',
  provider: null,
  provider_place_id: null,
  metadata: {},
  plan_date: '2026-12-09',
  place_type_tags: ['city_street'],
  planned_duration_hours: 1,
  ...overrides,
});
const concept: ConceptDefinition = {
  id: 'example',
  name: 'Example',
  recommended_colors: [],
  reference_image: null,
  matching: {
    place_type_tags: ['city_street'],
    climate_bands: ['cool'],
    recommended_visit_duration_hours: 2,
    duration_estimate_status: 'editorial_hypothesis_not_validated',
    special_discovery_only: false,
    min_visit_hours_for_special_discovery: null,
    required_visit_time_band: null,
  },
};
const exampleRanking: ConfiguredConceptRanking = {
  ...resolveConceptRanking('city_streetwear', normalizeOutfitVisit(activity('ranking')), AS_OF)!,
  place_priority: 0.8,
  trend_score: 0.6,
};
const evaluate = (overrides: Partial<OutfitActivityContext> = {}) =>
  evaluateConceptVisit(concept, normalizeOutfitVisit(activity('a', overrides)), exampleRanking);

describe('v4 source catalog', () => {
  it('imports all 38 concepts, 36 colors and 190 independent concept-color links', () => {
    expect(CONCEPT_SOURCE_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(CONCEPT_CATALOG_DATA.concepts).toHaveLength(38);
    expect(CONCEPT_CATALOG_DATA.color_catalog).toHaveLength(36);
    expect(CONCEPT_CATALOG_DATA.concept_color_suggestions).toHaveLength(190);
    expect(ACTIVE_CONCEPT_CATALOG).toHaveLength(38);
    expect(new Set(ACTIVE_CONCEPT_CATALOG.map((item) => item.id)).size).toBe(38);
    expect(ACTIVE_CONCEPT_CATALOG.every((item) => item.recommended_colors.length === 5)).toBe(true);
    expect(ACTIVE_CONCEPT_CATALOG.find((item) => item.id === 'ngu_than_hue')?.name).toBe(
      'Áo ngũ thân Huế',
    );
  });

  it('adapts the legacy duration name without claiming a continuous-wear guarantee', () => {
    const royalty = ACTIVE_CONCEPT_CATALOG.find((item) => item.id === 'european_royalty')!;
    expect(royalty.matching.recommended_visit_duration_hours).toBe(0.75);
    expect(royalty.matching.duration_estimate_status).toBe('editorial_hypothesis_not_validated');
    expect(royalty.matching).not.toHaveProperty('max_continuous_hours_estimate');
    expect(royalty.matching).not.toHaveProperty('max_walking_level');
    expect(royalty.matching).not.toHaveProperty('score_threshold_for_normal');
  });

  it('keeps unlicensed ONOFF and Vietrek assets as links without embedding their images', () => {
    const catalog = activeOutfitCatalogView();
    for (const id of ['ngu_than_hue', 'functional_trekking']) {
      const image = catalog.find((item) => item.id === id)!.reference_image!;
      expect(image.usage_status).toBe('LINK_ONLY');
      expect(image.url).toBeNull();
      expect(new URL(image.source_url).protocol).toBe('https:');
      expect(image.license_url).toBeNull();
      expect(image.review_status).not.toMatch(/^approved$/);
    }
    const pexels = catalog.find((item) => item.id === 'traditional_ao_dai')!.reference_image!;
    expect(pexels.usage_status).toBe('REFERENCE_ONLY');
    expect(pexels.url).toMatch(/^https:\/\/images\.pexels\.com\//);
    expect(pexels.review_status).toBe('pending_editorial_approval');
    expect(pexels.attribution).toContain('Võ Văn Tiến');
    expect(pexels.license_url).toBe('https://www.pexels.com/license/');
  });

  it('returns independent DTOs, keeping matching details internal and color priority intact', () => {
    const view = activeOutfitCatalogView();
    const linen = view.find((item) => item.id === 'linen_casual')!;
    expect(linen.recommended_colors.slice(0, 2)).toEqual([
      { name_vi: 'Trắng ngà', hex: '#F1ECE2' },
      { name_vi: 'Be cát', hex: '#D3B78E' },
    ]);
    expect(linen).not.toHaveProperty('matching');
    linen.recommended_colors[0]!.name_vi = 'changed';
    linen.reference_image!.url = 'changed';
    expect(activeOutfitCatalogView().find((item) => item.id === 'linen_casual')).not.toEqual(linen);
  });
});

describe('saved place context', () => {
  it('maps explicit equivalent categories without inventing specialized terrain or architecture', () => {
    expect(CATEGORY_PLACE_TAGS.old_quarter).toEqual(['old_town']);
    expect(CATEGORY_PLACE_TAGS.historic).toEqual(['heritage_site']);
    expect(PLACE_TYPE_LABELS_VI.european_architecture).toBeTruthy();
    const visit = normalizeOutfitVisit(
      activity('a', {
        place_type_tags: undefined,
        metadata: { categories: ['old_quarter', 'historic', 'cafe', 'attraction', 'nature_area'] },
      }),
    );
    expect(visit.place_type_tags).toEqual(['old_town', 'heritage_site', 'cafe']);
    expect(visit).not.toHaveProperty('walking_level');
  });

  it('does not infer context from activity type, city, province or saved place names', () => {
    const unknown = activity('a', {
      place_type_tags: undefined,
      planned_duration_hours: undefined,
      activity_type: 'TREKKING',
      name: 'Huế · Hội An · Bà Nà',
      metadata: { city: 'Hội An', province_code: '46' },
      provider: 'WOLFARI',
      provider_place_id: 'dn-pho-co-hoi-an',
    });
    const result = recommendOutfits([unknown], 'ACTIVITY');
    expect(result.outfits).toEqual([]);
    expect(result.discovery_outfits).toEqual([]);
    expect(result.reason).toBe('NEED_CONTEXT');
    expect(result.missing_context).toEqual([
      {
        activity_id: 'a',
        fields: ['place_type_tags', 'planned_duration_hours'],
      },
    ]);
  });

  it('reads schedule duration, then saved activity duration, but never POI typical duration', () => {
    expect(
      normalizeOutfitVisit(
        activity('a', {
          planned_duration_hours: undefined,
          starts_at: '2026-12-09T01:00:00Z',
          ends_at: '2026-12-09T03:00:00Z',
          duration_minutes: 45,
        }),
      ).planned_duration_hours,
    ).toBe(2);
    expect(
      normalizeOutfitVisit(
        activity('a', {
          planned_duration_hours: undefined,
          duration_minutes: 90,
        }),
      ).planned_duration_hours,
    ).toBe(1.5);
    expect(
      normalizeOutfitVisit(
        activity('a', {
          planned_duration_hours: undefined,
          planning_facts: { duration_minutes: { value: 120, status: 'SOURCE_SUPPORTED' } },
        }),
      ).planned_duration_hours,
    ).toBeNull();
  });

  it('keeps invalid explicit overrides unknown instead of silently falling back', () => {
    const result = normalizeOutfitVisit(
      activity('a', {
        place_type_tags: [],
        walking_level: 0,
        planned_duration_hours: 0,
        duration_minutes: 60,
        metadata: { place_type_tags: ['old_town'], walking_level: 1 },
      }),
    );
    expect(result.place_type_tags).toEqual([]);
    expect(result).not.toHaveProperty('walking_level');
    expect(result.planned_duration_hours).toBeNull();
  });

  it('retains provider identity from saved fields without taking identity from metadata or names', () => {
    const known = normalizeOutfitVisit(
      activity('saved', {
        provider: 'WOLFARI',
        provider_place_id: 'dn-pho-co-hoi-an',
        name: 'Tên hiển thị đã sửa',
      }),
    );
    expect(known).toMatchObject({
      provider: 'WOLFARI',
      provider_place_id: 'dn-pho-co-hoi-an',
    });
    const unverified = normalizeOutfitVisit(
      activity('unverified', {
        name: 'Phố cổ Hội An',
        metadata: { provider: 'WOLFARI', provider_place_id: 'dn-pho-co-hoi-an' },
      }),
    );
    expect(unverified).toMatchObject({ provider: null, provider_place_id: null });
  });

  it('applies a configured destination priority only to the exact saved provider identity', () => {
    const aoDai = ACTIVE_CONCEPT_CATALOG.find((item) => item.id === 'traditional_ao_dai')!;
    const visit = activity('old-town', {
      place_type_tags: ['old_town'],
      provider: 'WOLFARI',
      provider_place_id: 'dn-pho-co-hoi-an',
      name: 'Tên hiển thị tùy chỉnh',
    });
    const exact = evaluateConceptVisit(aoDai, normalizeOutfitVisit(visit));
    expect(exact).toMatchObject({ K: 1, P: 1, T: 0, special_status: 'eligible' });
    expect(exact.S).toBeCloseTo(0.625);
    for (const override of [
      { provider: 'GOOGLE' },
      { provider_place_id: 'Phố cổ Hội An' },
      { provider_place_id: null, name: 'Phố cổ Hội An' },
    ]) {
      const other = evaluateConceptVisit(aoDai, normalizeOutfitVisit({ ...visit, ...override }));
      expect(other).toMatchObject({ K: 1, P: 0.5, T: 0 });
      expect(other.S).toBeCloseTo(0.3125);
    }
    const missingTags = evaluateConceptVisit(
      aoDai,
      normalizeOutfitVisit({ ...visit, place_type_tags: [] }),
    );
    expect(missingTags).toMatchObject({ special_status: 'unknown', K: null, S: null });
  });

  it('uses only an explicit time band or server-projected local hour', () => {
    expect(
      normalizeOutfitVisit(
        activity('a', {
          starts_at: '2026-12-09T20:00:00Z',
        }),
      ).visit_time_band,
    ).toBeNull();
    expect(normalizeOutfitVisit(activity('a', { local_hour: 18 })).visit_time_band).toBe('evening');
    expect(
      normalizeOutfitVisit(activity('a', { visit_time_band: 'morning' })).visit_time_band,
    ).toBe('morning');
  });
});

describe('per-visit conditions and special discovery', () => {
  it('uses configured priority and trend independently from K and duration', () => {
    const short = evaluate({ planned_duration_hours: 0.5 });
    const boundary = evaluate({ planned_duration_hours: 2 });
    expect(short).toMatchObject({ K: 1, P: 0.8, T: 0.6, D: 1 });
    expect(short.S).toBeCloseTo(0.725);
    expect(boundary.S).toBe(short.S);
    const missingRanking = evaluateConceptVisit(concept, normalizeOutfitVisit(activity('a')), null);
    expect(missingRanking).toMatchObject({ K: 1, P: null, T: null, S: null });
    expect(missingRanking.normal_status).toBe('eligible');
  });

  it('never lets maximum ranking factors override tags, duration, time or a pair BLOCK', () => {
    const maximum: ConfiguredConceptRanking = {
      ...exampleRanking,
      place_priority: 1,
      trend_score: 1,
    };
    const evaluateMaximum = (overrides: Partial<OutfitActivityContext>, style = concept) =>
      evaluateConceptVisit(
        style,
        normalizeOutfitVisit(activity('a', { verified_weather_band: 'cool', ...overrides })),
        maximum,
      );
    expect(evaluateMaximum({})).toMatchObject({ normal_status: 'eligible', S: 1 });
    expect(evaluateMaximum({ place_type_tags: ['forest'] })).toMatchObject({
      K: 0.2,
      normal_status: 'not_recommended',
      S: 1,
    });
    expect(evaluateMaximum({ planned_duration_hours: 3 })).toMatchObject({
      normal_status: 'not_recommended',
      S: 1,
    });
    const eveningOnly = {
      ...concept,
      matching: { ...concept.matching, required_visit_time_band: 'evening' },
    };
    expect(evaluateMaximum({ visit_time_band: 'morning' }, eveningOnly).normal_status).toBe(
      'not_recommended',
    );
    expect(evaluateMaximum({}, eveningOnly)).toMatchObject({
      normal_status: 'unknown',
      missing_fields: ['visit_time_band'],
    });
    expect(
      evaluateMaximum({
        metadata: { dresscode_rules: { example: { status: 'BLOCK' } } },
      }),
    ).toMatchObject({ normal_status: 'blocked', S: null });
  });

  it('accepts the duration boundary but rejects both slight and large overruns', () => {
    expect(evaluate({ planned_duration_hours: 2 }).normal_status).toBe('eligible');
    for (const planned_duration_hours of [2.001, 3])
      expect(evaluate({ planned_duration_hours }).normal_status).toBe('not_recommended');
  });

  it.each([null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'keeps missing or invalid duration %s unknown',
    (planned_duration_hours) => {
      const result = evaluate({ planned_duration_hours });
      expect(result.normal_status).toBe('unknown');
      expect(result.D).toBeNull();
      expect(result.S).toBeCloseTo(0.725);
    },
  );

  it.each([undefined, null, 0, 1, 2, 3, 4])(
    'ignores the legacy walking value %s when evaluating and ranking concepts',
    (walking_level) => {
      const baseline = activity('a');
      const legacy = {
        ...baseline,
        walking_level,
        metadata: { walking_level, dresscode_context: { walking_level } },
      };
      expect(evaluateConceptVisit(concept, normalizeOutfitVisit(legacy), exampleRanking)).toEqual(
        evaluate(),
      );
      expect(evaluate().T).toBe(0.6);
      expect(recommendOutfits([legacy], 'ACTIVITY')).toEqual(
        recommendOutfits([baseline], 'ACTIVITY'),
      );
    },
  );

  it('uses weather to order eligible concepts and omits unavailable weather', () => {
    const missing = evaluate();
    const match = evaluate({ verified_weather_band: 'cool' });
    const mismatch = evaluate({ verified_weather_band: 'hot' });
    expect(missing.W).toBeNull();
    expect(missing.S).toBeCloseTo(0.725);
    expect(match.S).toBeCloseTo(0.78);
    expect(mismatch.S).toBeCloseTo(0.62);
    expect(mismatch.normal_status).toBe('eligible');
  });

  it('ignores weather labels in POI metadata without a verified source/date contract', () => {
    const unverified = evaluate({
      metadata: {
        verified_weather_band: 'hot',
        dresscode_context: { verified_weather_band: 'hot' },
      },
    });
    expect(unverified.W).toBeNull();
    expect(unverified.S).toBe(evaluate().S);
    const confirmed = evaluate({ verified_weather_band: 'hot' });
    expect(confirmed.W).toBe(0.2);
    expect(confirmed.S).toBeLessThan(unverified.S!);
  });

  it('evaluates constraints for each concept and defaults unverified rules to REVIEW', () => {
    const blocked = evaluate({
      metadata: {
        dresscode_rules: { example: { status: 'BLOCK' } },
      },
    });
    expect(blocked.normal_status).toBe('blocked');
    expect(blocked.S).toBeNull();
    expect(
      evaluate({
        metadata: {
          dresscode_rules: { other: { status: 'BLOCK' } },
        },
      }).normal_status,
    ).toBe('eligible');
    expect(evaluate({ metadata: { venue_rules_status: 'OK' } }).rule_status).toBe('REVIEW');
  });

  it('keeps Royalty discovery with unknown duration, with the same ranking score and no invented minutes', () => {
    const french = activity('french', {
      place_type_tags: ['european_architecture'],
      planned_duration_hours: 4,
    });
    const known = recommendOutfits([french], 'ACTIVITY');
    const unknown = recommendOutfits([{ ...french, planned_duration_hours: null }], 'ACTIVITY');
    const royalty = known.discovery_outfits.find((item) => item.id === 'european_royalty')!;
    const provisional = unknown.discovery_outfits.find((item) => item.id === 'european_royalty')!;
    expect(royalty).toMatchObject({
      kind: 'special',
      suggested_wear_duration_minutes: 45,
      provisional: false,
    });
    const royaltyConcept = ACTIVE_CONCEPT_CATALOG.find((item) => item.id === 'european_royalty')!;
    const evaluation = evaluateConceptVisit(royaltyConcept, normalizeOutfitVisit(french));
    expect(royalty.score).toBeCloseTo(0.4375);
    expect(evaluation).toMatchObject({ K: 1, P: 0.7, T: 0, D: 0.1875 });
    expect(evaluation.S).toBeCloseTo(0.4375);
    expect(provisional.score).toBe(royalty.score);
    expect(provisional.suggested_wear_duration_minutes).toBeNull();
    expect(provisional.provisional).toBe(true);
    expect(unknown.outfits).toEqual([]);
    expect(unknown.reason).toBe('READY');
  });

  it('requires a real evening context for evening styles', () => {
    const visit = activity('restaurant', {
      place_type_tags: ['restaurant'],
      planned_duration_hours: 1,
    });
    expect(
      recommendOutfits([visit], 'ACTIVITY').discovery_outfits.some(
        (item) => item.id === 'elegant_evening',
      ),
    ).toBe(false);
    expect(
      recommendOutfits(
        [{ ...visit, visit_time_band: 'evening' }],
        'ACTIVITY',
      ).discovery_outfits.some((item) => item.id === 'elegant_evening'),
    ).toBe(true);
  });
});

describe('scope coverage and top three', () => {
  const only = (ids: readonly string[]) => ({
    dresscode_rules: Object.fromEntries(
      ACTIVE_CONCEPT_CATALOG.filter((item) => !ids.includes(item.id)).map((item) => [
        item.id,
        { status: 'BLOCK' },
      ]),
    ),
  });
  const timed = (id: string, minutes: number, tag: string, date = '2026-12-09') =>
    activity(id, {
      planned_duration_hours: undefined,
      duration_minutes: minutes,
      place_type_tags: [tag],
      plan_date: date,
      metadata: only(['city_streetwear']),
    });

  it('accepts exact 60% coverage despite binary rounding of minute-derived hours', () => {
    const visits = [
      timed('a', 44, 'city_street'),
      timed('b', 73, 'city_street'),
      timed('c', 78, 'forest'),
    ];
    const result = recommendOutfits(visits, 'DAY');
    expect(result.outfits.map((item) => item.id)).toEqual(['city_streetwear']);
    expect(result.outfits[0]!.coverage).toBeCloseTo(0.6);
    expect(recommendOutfits([...visits].reverse(), 'DAY')).toEqual(result);
    const below = visits.map((visit) =>
      visit.id === 'c' ? { ...visit, duration_minutes: 78.000001 } : visit,
    );
    expect(recommendOutfits(below, 'DAY').outfits).toEqual([]);
  });

  it('accepts exact 70% trip coverage without accepting meaningfully lower coverage', () => {
    const visits = [
      timed('a', 131, 'city_street'),
      timed('b', 247, 'city_street'),
      timed('c', 162, 'forest'),
    ];
    const result = recommendOutfits(visits, 'TRIP');
    expect(result.outfits.map((item) => item.id)).toEqual(['city_streetwear']);
    expect(result.outfits[0]!.coverage).toBeCloseTo(0.7);
    expect(recommendOutfits([...visits].reverse(), 'TRIP')).toEqual(result);
    const below = visits.map((visit) =>
      visit.id === 'c' ? { ...visit, duration_minutes: 162.000001 } : visit,
    );
    expect(recommendOutfits(below, 'TRIP').outfits).toEqual([]);
  });

  it('accepts exact 50% coverage on an individual day in an otherwise eligible trip', () => {
    const visits = [
      timed('a', 44, 'city_street'),
      timed('b', 73, 'city_street'),
      timed('c', 117, 'forest'),
      timed('d', 282, 'city_street', '2026-12-10'),
    ];
    const result = recommendOutfits(visits, 'TRIP');
    expect(result.outfits.map((item) => item.id)).toEqual(['city_streetwear']);
    expect(recommendOutfits([...visits].reverse(), 'TRIP')).toEqual(result);
    const below = visits.map((visit) =>
      visit.id === 'c' ? { ...visit, duration_minutes: 117.000001 } : visit,
    );
    expect(recommendOutfits(below, 'TRIP').outfits).toEqual([]);
  });

  it('uses stable IDs for mathematically equal coverage and scores with arithmetic noise', () => {
    const metadata = only(['casual_denim', 'normcore']);
    const visits = [
      activity('a-common', { planned_duration_hours: 117 / 60, metadata }),
      activity('b-denim', {
        planned_duration_hours: 44 / 60,
        place_type_tags: ['night_market'],
        metadata,
      }),
      activity('c-denim', {
        planned_duration_hours: 73 / 60,
        place_type_tags: ['night_market'],
        metadata,
      }),
      activity('d-normcore', {
        planned_duration_hours: 117 / 60,
        place_type_tags: ['old_town'],
        metadata,
      }),
    ];
    const result = recommendOutfits(visits, 'DAY');
    expect(result.outfits.map((item) => item.id)).toEqual(['casual_denim', 'normcore']);
    expect(result.outfits[0]!.coverage).toBeCloseTo(result.outfits[1]!.coverage!);
    expect(result.outfits[0]!.score).toBeCloseTo(0.3125);
    expect(result.outfits[1]!.score).toBeCloseTo(0.3125);
    expect(recommendOutfits([...visits].reverse(), 'DAY')).toEqual(result);
  });

  it('treats giant finite durations that overflow conversion as unknown, never NaN rankings', () => {
    const visits = [
      activity('a', { planned_duration_hours: 1e308 }),
      activity('b', { planned_duration_hours: undefined, duration_minutes: 1e308 }),
    ];
    const result = recommendOutfits(visits, 'TRIP');
    expect(result.outfits).toEqual([]);
    expect(result.reason).toBe('NEED_CONTEXT');
    expect(result.missing_context).toEqual([
      { activity_id: 'a', fields: ['planned_duration_hours'] },
      { activity_id: 'b', fields: ['planned_duration_hours'] },
    ]);
    expect(JSON.stringify(result)).not.toContain('NaN');
  });

  it('vetoes a pair block before coverage even when six of eight hours are otherwise eligible', () => {
    const result = recommendOutfits(
      [
        activity('fit', { planned_duration_hours: 6 }),
        activity('blocked', {
          planned_duration_hours: 2,
          metadata: { dresscode_rules: { city_streetwear: { status: 'BLOCK' } } },
        }),
      ],
      'TRIP',
    );
    expect(result.outfits.some((item) => item.id === 'city_streetwear')).toBe(false);
    expect(result.outfits.length).toBeGreaterThan(0);
  });

  it('calculates coverage on all hours and labels the unmatched occurrences', () => {
    const result = recommendOutfits(
      [
        activity('city', { planned_duration_hours: 6 }),
        activity('forest', { planned_duration_hours: 2, place_type_tags: ['forest'] }),
      ],
      'DAY',
    );
    const street = result.outfits.find((item) => item.id === 'city_streetwear')!;
    expect(street.coverage).toBe(0.75);
    expect(street.matched_activity_ids).toEqual(['city']);
    expect(street.not_recommended_activity_ids).toEqual(['forest']);
    expect(street.reason).toContain('75%');
  });

  it('rejects the whole-trip suggestion when a complete day is unsuitable', () => {
    const result = recommendOutfits(
      [
        activity('city', { planned_duration_hours: 8 }),
        activity('forest', {
          planned_duration_hours: 2,
          plan_date: '2026-12-10',
          place_type_tags: ['forest'],
        }),
      ],
      'TRIP',
    );
    expect(result.outfits.some((item) => item.id === 'city_streetwear')).toBe(false);
  });

  it('does not divide by only the known hours, and reports missing dates for broad scopes', () => {
    const result = recommendOutfits(
      [activity('known'), activity('unknown', { planned_duration_hours: null, plan_date: null })],
      'DAY',
    );
    expect(result.outfits).toEqual([]);
    expect(result.reason).toBe('NEED_CONTEXT');
    expect(result.missing_context).toContainEqual({
      activity_id: 'unknown',
      fields: ['plan_date', 'planned_duration_hours'],
    });
  });

  it('sorts all candidates before taking three and breaks score ties by stable IDs', () => {
    const result = recommendOutfits([activity('a')], 'ACTIVITY');
    expect(result.outfits.map((item) => item.id)).toEqual([
      'city_streetwear',
      'minimal_casual',
      'retro_street',
    ]);
    expect(result.outfits[0]!.score).toBeCloseTo((0.25 + 0.3 * (127 / 209)) / 0.8);
    expect(result.outfits[1]!.score).toBeCloseTo((0.25 + 0.3 * (98 / 209)) / 0.8);
    expect(result.outfits[2]!.score).toBeCloseTo((0.25 + 0.3 * (85 / 209)) / 0.8);
    expect(result.outfits.every((item) => item.kind === 'normal')).toBe(true);
    expect(result.outfits).toHaveLength(3);
  });

  it('ranks a higher score ahead of higher coverage once both clear the scope thresholds', () => {
    const metadata = only(['city_streetwear', 'athleisure']);
    const visits = [
      activity('city', { planned_duration_hours: 6, metadata }),
      activity('forest', {
        planned_duration_hours: 2,
        place_type_tags: ['forest'],
        metadata,
      }),
    ];
    const result = recommendOutfits(visits, 'TRIP');
    expect(result.outfits.map((item) => item.id)).toEqual(['city_streetwear', 'athleisure']);
    expect(result.outfits.map((item) => item.coverage)).toEqual([0.75, 1]);
    expect(result.outfits[0]!.score).toBeCloseTo((0.25 + 0.3 * (127 / 209)) / 0.8);
    expect(result.outfits[1]!.score).toBeCloseTo(0.3125);
    expect(recommendOutfits([...visits].reverse(), 'TRIP')).toEqual(result);
  });

  it('uses an hour-weighted mean for S rather than averaging visits', () => {
    const rules = Object.fromEntries(
      ACTIVE_CONCEPT_CATALOG.filter(
        (item) => !['linen_casual', 'parisian_chic'].includes(item.id),
      ).map((item) => [item.id, { status: 'BLOCK' }]),
    );
    const result = recommendOutfits(
      [
        activity('short-hot', {
          planned_duration_hours: 1,
          verified_weather_band: 'hot',
          metadata: { dresscode_rules: rules },
        }),
        activity('long-cool', {
          planned_duration_hours: 3,
          verified_weather_band: 'cool',
          metadata: { dresscode_rules: rules },
        }),
      ],
      'DAY',
    );
    expect(result.outfits.map((item) => item.id)).toEqual(['parisian_chic', 'linen_casual']);
    expect(result.outfits.map((item) => item.coverage)).toEqual([1, 1]);
    expect(result.outfits[0]!.score).toBeCloseTo(0.41);
    expect(result.outfits[1]!.score).toBeCloseTo(0.33);
    expect(result.outfits).toHaveLength(2);
  });

  it('keeps special discovery at one occurrence, never in broad-scope normal lists', () => {
    const visit = activity('french', { place_type_tags: ['european_architecture'] });
    for (const scope of ['TRIP', 'DAY', 'SESSION'] as const) {
      const result = recommendOutfits([visit], scope);
      expect(result.discovery_outfits).toEqual([]);
      expect(result.outfits.every((item) => item.kind === 'normal')).toBe(true);
    }
    const result = recommendOutfits([visit], 'ACTIVITY');
    expect(result.discovery_outfits.length).toBeLessThanOrEqual(3);
  });

  it('does not pad empty or short result lists and keeps repeated places as separate visits', () => {
    expect(recommendOutfits([], 'TRIP')).toMatchObject({
      outfits: [],
      discovery_outfits: [],
      reason: 'NEED_ACTIVITIES',
    });
    const unmatched = recommendOutfits([activity('a', { place_type_tags: ['studio'] })], 'DAY');
    expect(unmatched.outfits).toEqual([]);
    expect(unmatched.reason).toBe('NO_CONTEXT_MATCH');
    const repeated = recommendOutfits(
      [
        activity('first', { provider_place_id: 'same-place' }),
        activity('second', { provider_place_id: 'same-place' }),
      ],
      'DAY',
    );
    expect(repeated.outfits.every((item) => item.matched_activity_ids.length === 2)).toBe(true);
  });
});
