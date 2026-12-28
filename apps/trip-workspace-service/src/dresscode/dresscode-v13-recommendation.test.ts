import { describe, expect, it } from 'vitest';
import type { ConceptRecommendationResult, OutfitActivityContext } from './concept-recommendation';
import { DRESSCODE_V13_MAPPINGS, dresscodeV13CatalogView } from './dresscode-v13-catalog';
import {
  v13Categories,
  v13DestinationId,
  v13Gate,
  v13Trend,
  v13Weather,
} from './dresscode-v13-policy';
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

describe('Geoapify dresscode categories', () => {
  it.each([
    [['tourism', 'tourism.sights', 'tourism.sights.castle'], 'historic'],
    [['tourism.attraction', 'religion.place_of_worship.buddhism'], 'temple'],
    [['entertainment', 'entertainment.museum'], 'museum'],
    [['catering.cafe'], 'cafe'],
    [['tourism.attraction.viewpoint'], 'viewpoint'],
    [['leisure.park.nature_reserve', 'leisure.park'], 'nature_area'],
  ] as const)('maps %j to %s before ranking', (categories, category) => {
    const visit = activity({
      provider: 'GEOAPIFY',
      provider_place_id: 'external',
      metadata: { categories },
    });
    expect(v13Categories(visit)).toEqual([category]);
    expect(v13DestinationId(visit)).toBeNull();
    expect(recommendOutfits([visit], 'ACTIVITY', OPTIONS).top_scored_outfits).toEqual(
      recommendOutfits([activity({ metadata: { category } })], 'ACTIVITY', OPTIONS)
        .top_scored_outfits,
    );
  });
  it('respects provider, verified category and path boundaries', () => {
    const visit = activity({
      provider: 'GEOAPIFY',
      metadata: { categories: ['catering.barber', null, 'tourism.information'] },
    });
    expect(v13Categories(visit)).toEqual([]);
    visit.metadata = { categories: ['catering.bar'] };
    expect(v13Categories({ ...visit, provider: 'WOLFARI' })).toEqual([]);
    expect(v13Categories({ ...visit, verified_category: 'museum' })).toEqual(['museum']);
  });
});

describe('local outfits at saved places', () => {
  const cases = [
    ['Ngọ Môn', 'Phường Phú Xuân, Hương Thuỷ, Việt Nam', 'hue_dai_noi', 'ao_nhat_binh'],
    ['Hoàng Thành Huế', 'Huế', 'hue_dai_noi', 'ao_nhat_binh'],
    ['Phố cổ Hội An', 'Quảng Nam', 'hoi_an_old_town', 'ao_dai'],
    ['French Village', 'Bà Nà Hills, Đà Nẵng', 'ba_na_french_village', 'co_phuc_chau_au_ba_na'],
    ['Bản Cát Cát', 'Sa Pa', 'sa_pa_cat_cat', 'trang_phuc_mong'],
    ['Bản Tả Phìn', 'Lào Cai', 'sa_pa_ta_phin', 'trang_phuc_dao_do'],
    ['Làng Lô Lô Chải', 'Lũng Cú', 'lo_lo_chai', 'trang_phuc_lo_lo'],
    ['Bản Lác', 'Mai Châu', 'mai_chau_ban_lac', 'ao_com_vay_thai'],
    ['Bản người Thái', 'Mộc Châu', 'moc_chau_thai_village', 'ao_com_vay_thai'],
    ['Bản Pác Ngòi', 'Ba Bể', 'ba_be_pac_ngoi', 'ao_cham_tay'],
    ['Thác Bản Giốc', 'Cao Bằng', 'ban_gioc', 'ao_cham_tay'],
    ['Buôn Akô Dhông', 'Buôn Ma Thuột', 'ako_dhong', 'trang_phuc_e_de'],
    ['Làng Ta Lang', 'Tây Giang', 'ta_lang_tay_giang', 'trang_phuc_co_tu'],
    ['Chùa Som Rong', 'Sóc Trăng', 'som_rong', 'trang_phuc_khmer_nam_bo'],
    ['Tháp Pô Klong Garai', 'Phan Rang', 'po_klong_garai', 'trang_phuc_cham'],
    ['Hội Lim', 'Bắc Ninh', 'hoi_lim', 'ao_tu_than'],
    ['Cồn Sơn', 'Cần Thơ', 'mekong_con_son_thoi_son', 'ao_ba_ba'],
    ['Cồn Thới Sơn', 'Mỹ Tho', 'mekong_con_son_thoi_son', 'ao_ba_ba'],
    ['Tam Cốc', 'Ninh Bình', 'tam_coc', 'ao_dai'],
    ['Bãi Sao', 'Phú Quốc', 'phu_quoc_beach', 'do_bo_di_bien'],
  ] as const;
  for (const provider of ['WOLFARI', 'GEOAPIFY']) {
    it.each(cases)(provider + ' matches %s in %s', (name, address, id, style) => {
      const visit = activity({
        provider,
        provider_place_id: 'saved-id',
        name,
        address: name + ', ' + address,
        metadata: null,
        activity_type: 'PHOTO',
      });
      expect(v13DestinationId(visit)).toBe(id);
      const result = recommendOutfits([visit], 'ACTIVITY', OPTIONS);
      expect(result.discovery_outfits.map((item) => item.id)).toContain(style);
      expect(result.top_scored_outfits?.map((item) => item.id)).toContain(style);
    });
  }
  it.each([
    ['Đồi chè Cầu Đất', 'Đà Lạt'],
    ['Bàu Trắng', 'Mũi Né'],
    ['Làng Pháp', 'Hà Nội'],
    ['Tam Coc Gym', 'Ninh Bình'],
    ['Bà Nà Hills', 'Đà Nẵng'],
    ['Ngọ Môn', ''],
    ['Cồn Sơn', 'Sóc Trăng'],
    ['Bãi Sao', 'Đà Nẵng'],
  ])('uses ordinary category suggestions for %s in %s', (name, address) => {
    const visit = activity({
      provider: 'GEOAPIFY',
      provider_place_id: 'saved-id',
      name,
      address,
      activity_type: 'PHOTO',
    });
    expect(v13DestinationId(visit)).toBeNull();
    expect(v13MappingsForActivity(visit).every((row) => row.scope === 'Category')).toBe(true);
  });
});

describe('v13 recommendation integration', () => {
  it.each([
    'ov-386b0ff9-3b48-46fd-83f7-9fd71832901d',
    'ov-ed5d9f0f-f2e7-4eaf-af0a-42d6f23a411f',
    'ov-ed46596b-8308-487f-bbdd-6cf3a16f2730',
  ])('recommends Hue heritage outfits without requiring photography at %s', (key) => {
    const visit = activity({
      provider: 'WOLFARI',
      provider_place_id: key,
      metadata: { category: 'historic' },
    });
    expect(v13DestinationId(visit)).toBe('hue_dai_noi');
    const top = (activity_type: string) =>
      recommendOutfits([{ ...visit, activity_type }], 'ACTIVITY', OPTIONS).top_scored_outfits?.map(
        (item) => item.id,
      );
    expect(top('SIGHTSEEING')).toEqual(top('PHOTO'));
    expect(top('SIGHTSEEING')).toEqual(
      expect.arrayContaining(['ao_nhat_binh', 'ao_tac_tay_thung']),
    );
  });

  it.each(['ACTIVITY', 'SESSION', 'DAY', 'TRIP'] as const)(
    'reserves room for ordinary outfits in %s',
    (scope) => {
      const visit = activity({
        provider: 'WOLFARI',
        provider_place_id: 'ov-386b0ff9-3b48-46fd-83f7-9fd71832901d',
        metadata: { category: 'historic' },
      });
      const result = recommendOutfits([visit], scope, OPTIONS);
      expect(result.top_scored_outfits?.map((item) => item.kind)).toEqual([
        'special',
        'special',
        'normal',
      ]);
      for (const list of [items(result), result.top_scored_outfits!]) {
        expect(list).toHaveLength(3);
        expect(list.filter((item) => item.kind === 'normal')).toHaveLength(1);
        expect(
          list
            .filter((item) => item.kind === 'special')
            .map((item) => item.id)
            .sort(),
        ).toEqual(['ao_nhat_binh', 'ao_tac_tay_thung']);
      }
      const allowed = new Set(['ao_nhat_binh', 'ao_tac_tay_thung', 'ao_ngu_than', 'ao_dai']);
      const rules = Object.fromEntries(
        v13MappingsForActivity(visit)
          .filter((row) => !allowed.has(row.style_id))
          .map((row) => [row.outfit_id, { status: 'BLOCK' }]),
      );
      const blocked = recommendOutfits(
        [{ ...visit, metadata: { category: 'historic', dresscode_rules: rules } }],
        scope,
        OPTIONS,
      );
      expect(blocked.outfits).toEqual([]);
      expect(blocked.discovery_outfits).toHaveLength(2);
      expect(blocked.top_scored_outfits).toHaveLength(2);
    },
  );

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

  it('displays the local style first while preserving the original scores', () => {
    const result = recommendOutfits([hoiAn()], 'ACTIVITY', OPTIONS);
    expect(items(result).map((item) => item.id)).toEqual([
      'casual_nang_dong',
      'retro_70s',
      'ao_dai',
    ]);
    expect(result.top_scored_outfits?.map((item) => item.id)).toEqual([
      'ao_dai',
      'casual_nang_dong',
      'retro_70s',
    ]);
    const [first, second, third] = result.top_scored_outfits!;
    expect(second!.score).toBeGreaterThan(third!.score);
    expect(third!.score).toBeGreaterThan(first!.score);
    expect(first).toEqual(result.discovery_outfits.find((item) => item.id === 'ao_dai'));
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

  it('keeps only ao dai distinctive at Hoi An and Tam Coc even for photos', () => {
    const manual = ['coquette_lang_man', 'cottagecore_dong_que'];
    expect(dresscodeV13CatalogView().map((item) => item.id)).toEqual(
      expect.arrayContaining(manual),
    );
    for (const visit of [
      hoiAn(),
      activity({
        provider: 'GEOAPIFY',
        provider_place_id: 'tam-coc',
        name: 'Tam Coc',
        address: 'Ninh Binh',
      }),
    ]) {
      for (const activity_type of ['SIGHTSEEING', 'PHOTO', 'PICNIC']) {
        const place = { ...visit, activity_type };
        const result = recommendOutfits([place], 'ACTIVITY', OPTIONS);
        expect(result.discovery_outfits.map((item) => item.id)).toEqual(['ao_dai']);
        expect(v13MappingsForActivity(place).some((row) => manual.includes(row.style_id))).toBe(
          false,
        );
        expect(result.top_scored_outfits?.some((item) => manual.includes(item.id))).toBe(false);
      }
    }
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
