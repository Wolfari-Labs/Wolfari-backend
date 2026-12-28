import type { OutfitActivityContext } from './concept-recommendation';
import { CONCEPT_RANKING_DATA, resolveConceptRanking } from './concept-ranking-data';
import { CONCEPT_CATALOG_DATA } from './concept-catalog-data';
import {
  DRESSCODE_V13_DATA,
  DRESSCODE_V13_CATEGORY_BY_ID,
  DRESSCODE_V13_DESTINATION_BY_ID,
  type DresscodeV13Mapping,
} from './dresscode-v13-catalog';
import { v13DestinationIdForPlace } from './dresscode-v13-destinations';

export const DRESSCODE_V13_POLICY_VERSION = 'three-factors-editorial-v6';
export const DRESSCODE_V13_PLACE_TYPE_LABELS_VI: Readonly<Record<string, string>> = Object.freeze({
  ...CONCEPT_CATALOG_DATA.place_type_labels_vi,
  ...Object.fromEntries(
    DRESSCODE_V13_DATA.category_candidates.map((row) => [row.category, row.display]),
  ),
});

/** An explicit adapter for older previews; activity names and provinces are never matching inputs. */
export const V13_PLACE_TAG_CATEGORIES: Readonly<Record<string, readonly string[]>> = {
  heritage_site: ['historic'],
  old_town: ['old_quarter'],
  coastal_town: ['beach'],
  camp_site: ['campground'],
  mountain_trail: ['trailhead'],
  garden: ['park'],
  picnic_area: ['park'],
  village: ['craft_village'],
  lake: ['nature_area'],
  river: ['nature_area'],
};

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

// Geoapify Places taxonomy: https://apidocs.geoapify.com/docs/places/
// Match full path segments, most specific rules first, regardless of provider array order.
const GEOAPIFY_CATEGORIES: readonly [string, string][] = [
  ['religion.place_of_worship', 'temple'],
  ['tourism.sights.place_of_worship', 'temple'],
  ['tourism.sights.monastery', 'temple'],
  ['tourism.sights.archaeological_site', 'historic'],
  ['tourism.sights.battlefield', 'historic'],
  ['tourism.sights.castle', 'historic'],
  ['tourism.sights.city_gate', 'historic'],
  ['tourism.sights.fort', 'historic'],
  ['tourism.sights.memorial', 'historic'],
  ['tourism.sights.ruines', 'historic'],
  ['tourism.sights.bridge', 'bridge'],
  ['tourism.attraction.viewpoint', 'viewpoint'],
  ['entertainment.museum', 'museum'],
  ['entertainment.zoo', 'zoo'],
  ['entertainment.aquarium', 'zoo'],
  ['entertainment.theme_park', 'theme_park'],
  ['entertainment.water_park', 'water_park'],
  ['leisure.playground', 'playground'],
  ['leisure.park.nature_reserve', 'nature_area'],
  ['leisure.park', 'park'],
  ['leisure.picnic', 'park'],
  ['leisure.spa', 'wellness'],
  ['natural.mountain.cave_entrance', 'cave'],
  ['national_park', 'nature_area'],
  ['camping.camp_site', 'campground'],
  ['beach', 'beach'],
  ['catering.cafe', 'cafe'],
  ['catering.restaurant', 'restaurant'],
  ['catering.fast_food', 'restaurant'],
  ['catering.bar', 'bar_nightlife'],
  ['catering.pub', 'bar_nightlife'],
  ['accommodation', 'accommodation'],
  ['airport', 'transport_hub'],
  ['public_transport', 'transport_hub'],
  ['sport', 'sports_recreation'],
  ['commercial', 'shopping'],
  ['entertainment', 'entertainment'],
  ['natural', 'nature_area'],
  ['tourism.attraction', 'attraction'],
  ['tourism.sights', 'attraction'],
];

export function geoapifyDresscodeCategory(
  activity: Pick<OutfitActivityContext, 'metadata'> & { provider?: string | null },
): string | undefined {
  if (activity.provider !== 'GEOAPIFY') return;
  const metadata = activity.metadata ?? {};
  const primary = metadata.category;
  if (
    typeof primary === 'string' &&
    primary !== 'other' &&
    DRESSCODE_V13_CATEGORY_BY_ID.has(primary)
  )
    return primary;
  const paths = [primary, ...(Array.isArray(metadata.categories) ? metadata.categories : [])]
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim().toLowerCase());
  return GEOAPIFY_CATEGORIES.find(([prefix]) =>
    paths.some((path) => path === prefix || path.startsWith(prefix + '.')),
  )?.[1];
}

export function v13Categories(activity: OutfitActivityContext): string[] {
  if (
    typeof activity.verified_category === 'string' &&
    DRESSCODE_V13_CATEGORY_BY_ID.has(activity.verified_category)
  )
    return activity.verified_category === 'other' ? [] : [activity.verified_category];
  const metadata = activity.metadata ?? {};
  const mapped = geoapifyDresscodeCategory(activity);
  if (mapped && DRESSCODE_V13_CATEGORY_BY_ID.has(mapped)) return [mapped];
  const context = record(metadata.dresscode_context);
  const raw = [
    metadata.category,
    ...(Array.isArray(metadata.categories) ? metadata.categories : []),
  ];
  const known = raw.filter(
    (value): value is string =>
      typeof value === 'string' && value !== 'other' && DRESSCODE_V13_CATEGORY_BY_ID.has(value),
  );
  if (known.length) return [...new Set(known)];
  const tags = activity.place_type_tags ?? context.place_type_tags ?? metadata.place_type_tags;
  return Array.isArray(tags)
    ? [
        ...new Set(
          tags.flatMap((tag) =>
            typeof tag !== 'string'
              ? []
              : DRESSCODE_V13_CATEGORY_BY_ID.has(tag)
                ? [tag]
                : (V13_PLACE_TAG_CATEGORIES[tag] ?? []),
          ),
        ),
      ]
    : [];
}

export function v13DestinationId(activity: OutfitActivityContext): string | null {
  const id = v13DestinationIdForPlace(
    activity.provider,
    activity.provider_place_id,
    activity.name,
    activity.address,
  );
  return id && DRESSCODE_V13_DESTINATION_BY_ID.has(id) ? id : null;
}

const PHOTO_TYPES = new Set(['PHOTO', 'PHOTOGRAPHY', 'PHOTO_SHOOT']);
const CULTURAL_TYPES = new Set(['CULTURE', 'CULTURAL_EXPERIENCE', 'TRADITIONAL_PHOTO']);
const SWIMMING_TYPES = new Set(['SWIM', 'SWIMMING', 'WATER_SPORTS', 'BEACH_SWIMMING']);
const TREKKING_TYPES = new Set(['HIKING', 'TREKKING', 'MOUNTAINEERING']);
const HEAVY_STYLES = new Set([
  'phoi_lop_troi_mat',
  'casual_khoac_ngoai',
  'college_casual',
  'dark_academia',
  'grunge_90s',
]);
const LIGHT_STYLES = new Set([
  'do_boi_nhom',
  'do_bo_di_bien',
  'nghi_duong_bien',
  'tropical_casual',
]);

export type V13Weather = {
  band: 'hot' | 'warm' | 'cool' | 'cold' | 'rain';
  source: string;
  resolution: 'DAILY_FORECAST_PROXY' | 'SERVER_CONFIRMED_BAND';
};

/** Missing/stale/mock/wrong-day forecasts never become a comfort score or a safety clearance. */
export function v13Weather(activity: OutfitActivityContext, now = new Date()): V13Weather | null {
  if (activity.verified_environment === 'INDOOR') return null;
  const weather = activity.verified_weather;
  if (weather) {
    const age = now.getTime() - Date.parse(weather.fetched_at);
    const tag = { HOT_SUNNY: 'hot', COLD: 'cold', URBAN_RAIN: 'rain' } as const;
    const band = tag[weather.tag as keyof typeof tag];
    if (
      !band ||
      !weather.source ||
      weather.stale === true ||
      weather.is_mock === true ||
      !activity.plan_date ||
      weather.forecast_date !== activity.plan_date ||
      !Number.isFinite(age) ||
      age < 0 ||
      age > 3 * 3_600_000
    )
      return null;
    return { band, source: weather.source, resolution: 'DAILY_FORECAST_PROXY' };
  }
  // This field is server-only; REST preview continues to reject it.
  const band = activity.verified_weather_band;
  return band === 'hot' || band === 'warm' || band === 'cool' || band === 'cold'
    ? { band, source: 'SERVER_CONFIRMED', resolution: 'SERVER_CONFIRMED_BAND' }
    : null;
}

export type V13Gate = { allowed: boolean; special: boolean; review: boolean; warnings: string[] };

export function v13Gate(
  mapping: DresscodeV13Mapping,
  activity: OutfitActivityContext,
  categories: readonly string[],
  weather: V13Weather | null,
): V13Gate {
  const id = mapping.style_id;
  const rules = record(record(activity.metadata?.dresscode_rules)[mapping.outfit_id]);
  const sourceRule = record(record(activity.metadata?.dresscode_rules)[id]);
  const block = rules.status === 'BLOCK' || sourceRule.status === 'BLOCK';
  const type = activity.activity_type.toUpperCase();
  const photo = PHOTO_TYPES.has(type);
  const culture = CULTURAL_TYPES.has(type);
  const distinctive =
    mapping.scope === 'Destination' &&
    DRESSCODE_V13_DESTINATION_BY_ID.get(mapping.scope_id)?.distinctive_ids.includes(id) === true;
  const warnings = [...new Set(mapping.variants.map((row) => row.restriction).filter(Boolean))];
  const deny = (): V13Gate => ({ allowed: false, special: distinctive, review: true, warnings });
  if (block) return deny();
  if (
    (weather?.band === 'hot' && HEAVY_STYLES.has(id)) ||
    (weather?.band === 'cold' && LIGHT_STYLES.has(id))
  )
    return deny();
  if (id === 'do_boi_nhom' && (!SWIMMING_TYPES.has(type) || sourceRule.status !== 'OK'))
    return deny();
  if (id === 'pajama_party' && type !== 'PAJAMA_PARTY') return deny();
  if (id === 'preppy_hoc_duong' && !photo && type !== 'THEMED_EVENT') return deny();
  if (id === 'cottagecore_dong_que' && !photo && type !== 'PICNIC') return deny();
  if (id === 'outdoor_trekking' && !TREKKING_TYPES.has(type)) return deny();
  if (id === 'do_bo_di_bien' && !['BEACH', ...SWIMMING_TYPES].includes(type) && !photo)
    return deny();
  if (id === 'nghi_duong_bien' && categories.includes('accommodation') && type !== 'RESORT')
    return deny();
  if (HEAVY_STYLES.has(id) && weather === null) return deny();
  if (distinctive) {
    // Ordinary rows cannot bypass a stricter photo/culture/activity variant after deduplication.
    const destination = DRESSCODE_V13_DESTINATION_BY_ID.get(mapping.scope_id);
    if (!destination) return deny();
    const source = mapping.variants.some((row) => row.kind === 'Văn hóa / địa phương');
    if (source && !culture && !photo)
      warnings.push(
        'Lựa chọn trải nghiệm văn hóa là tự nguyện; xác nhận điều kiện địa phương trước khi chọn.',
      );
    if (destination.concept.length && !destination.culture.length && !photo) return deny();
    if (['co_phuc_chau_au_ba_na', 'western_cowboy'].includes(id) && !photo) return deny();
  }
  if (categories.includes('temple'))
    warnings.push(
      'Kiểm tra quy định che vai/chân và phép chụp; tên phong cách không xác nhận trang phục đã đạt quy định.',
    );
  return {
    allowed: true,
    special: distinctive,
    review: sourceRule.status !== 'OK' && rules.status !== 'OK',
    warnings,
  };
}

/** Scores below are explicit editorial settings, never measurements inferred from prose or priority. */
export function v13PlaceFit(mapping: DresscodeV13Mapping): number {
  if (mapping.scope === 'Category') return 0.7;
  return DRESSCODE_V13_DESTINATION_BY_ID.get(mapping.scope_id)?.distinctive_ids.includes(
    mapping.style_id,
  )
    ? 1
    : 0.9;
}

export function v13WeatherFit(styleId: string, weather: V13Weather | null): number | null {
  if (!weather) return null;
  if (HEAVY_STYLES.has(styleId))
    return weather.band === 'cold' || weather.band === 'cool' ? 1 : 0.2;
  if (LIGHT_STYLES.has(styleId)) return weather.band === 'hot' || weather.band === 'warm' ? 1 : 0.2;
  if (
    ['denim_on_denim', 'suit_chic', 'retro_tracksuit_90s'].includes(styleId) &&
    weather.band === 'hot'
  )
    return 0.2;
  // A flexible style has no verified material-specific comfort evidence.
  return 0.5;
}

/** Only the seven source rows explicitly tied to the already-reviewed broad survey groups. */
const TREND_GROUP_PROXY: Readonly<Record<string, string>> = {
  casual_nang_dong: 'city_streetwear',
  streetwear_phom_rong: 'city_streetwear',
  y2k_duong_pho: 'retro_street',
  retro_70s: 'retro_vintage',
  thanh_lich_thanh_thi: 'minimal_casual',
  old_money_co_dien: 'minimal_casual',
  clean_fit: 'minimal_casual',
};

export function v13Trend(styleId: string, asOf: string) {
  const proxy = TREND_GROUP_PROXY[styleId];
  const rank = proxy
    ? resolveConceptRanking(
        proxy,
        { provider: null, provider_place_id: null, place_type_tags: [] },
        asOf,
      )
    : null;
  return {
    score: rank?.trend_score ?? 0,
    status: rank?.trend_status ?? 'unsupported',
    source_ids: rank?.trend_source_ids ?? [],
    published_on: proxy ? CONCEPT_RANKING_DATA.trend_research.published_on : null,
    valid_through: proxy ? CONCEPT_RANKING_DATA.trend_research.valid_through : null,
    live_trend_label_authorized: false,
  };
}
