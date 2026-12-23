import { CONCEPT_CATALOG_DATA, CONCEPT_SOURCE_SHA256 } from './concept-catalog-data';
import { calculateConceptRankingScore } from './concept-ranking';
import {
  CONCEPT_RANKING_DATA_VERSION,
  resolveConceptRanking,
  type ConfiguredConceptRanking,
} from './concept-ranking-data';
import { OUTFIT_ASSETS, type OutfitReferenceImage } from './outfit-assets';

export type RecommendationScopeType = 'ACTIVITY' | 'DAY' | 'TRIP' | 'SESSION';
export type OutfitActivityContext = {
  id: string | null;
  activity_type: string;
  provider: string | null;
  provider_place_id: string | null;
  metadata: Record<string, unknown> | null;
  name?: string | null;
  address?: string | null;
  planning_facts?: unknown;
  plan_date?: string | null;
  starts_at?: Date | string | null;
  ends_at?: Date | string | null;
  duration_minutes?: number | null;
  local_hour?: number | null;
  place_type_tags?: readonly string[] | null;
  /** Legacy callers may still send this field; it no longer affects recommendations. */
  walking_level?: number | null;
  planned_duration_hours?: number | null;
  visit_time_band?: string | null;
  /** Server-confirmed data only; the contextual preview must not accept this from clients. */
  verified_weather_band?: string | null;
  latitude?: string | number | null;
  longitude?: string | number | null;
  /** Resolved by Travel for this saved occurrence, never accepted from preview input. */
  verified_category?: string | null;
  verified_environment?: 'INDOOR' | 'OUTDOOR' | 'UNKNOWN';
  verified_weather?: {
    tag: string;
    source: string;
    fetched_at: string;
    forecast_date: string;
    stale?: boolean;
    is_mock?: boolean;
  } | null;
};
export type ConceptMatching = {
  place_type_tags: readonly string[];
  climate_bands: readonly string[];
  recommended_visit_duration_hours: number;
  duration_estimate_status: string;
  special_discovery_only: boolean;
  min_visit_hours_for_special_discovery: number | null;
  required_visit_time_band: string | null;
};
export type ConceptCatalogItem = {
  id: string;
  name: string;
  recommended_colors: { name_vi: string; hex: string }[];
  reference_image: OutfitReferenceImage | null;
};
export type ConceptDefinition = ConceptCatalogItem & { matching: ConceptMatching };
export type ConceptSuggestion = ConceptCatalogItem & {
  kind: 'normal' | 'special';
  score: number;
  coverage: number | null;
  matched_activity_ids: string[];
  not_recommended_activity_ids: string[];
  /** Not judged: a date or place type is missing. Still counted against coverage. */
  missing_context_activity_ids?: string[];
  reason: string;
  review_required: boolean;
  provisional: boolean;
  suggested_wear_duration_minutes: number | null;
  warnings: string[];
};
export type ConceptRecommendationResult = {
  outfits: ConceptSuggestion[];
  discovery_outfits: ConceptSuggestion[];
  /** Score-only preview; existing editor recommendations retain their selection priorities. */
  top_scored_outfits?: ConceptSuggestion[];
  missing_context: { activity_id: string; fields: string[] }[];
  reason: 'READY' | 'NEED_ACTIVITIES' | 'NEED_CONTEXT' | 'NO_CONTEXT_MATCH';
  model_version: string;
  catalog_version: string;
};
export const CONCEPT_MODEL_VERSION = `place-trend-v1.3-${CONCEPT_RANKING_DATA_VERSION}`;
/** Absorbs arithmetic noise only; values are never rounded for filtering or ranking. */
export const CONCEPT_SCORE_EPSILON = 1e-12;
export const CONCEPT_CATALOG_VERSION = `wolfari-concepts-v4-ngu-than-${CONCEPT_SOURCE_SHA256.slice(0, 12)}`;
export const PLACE_TYPE_LABELS_VI = Object.freeze({
  ...CONCEPT_CATALOG_DATA.place_type_labels_vi,
});
const TAGS = new Set(Object.keys(PLACE_TYPE_LABELS_VI));
const WEATHER = new Set(['hot', 'warm', 'cool', 'cold']);
const TIME_BANDS = new Set(['morning', 'afternoon', 'evening']);
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;
const usableHours = (value: unknown): value is number =>
  positive(value) && Number.isFinite(value * 3_600_000);
const present = <T>(value: T | null | undefined): value is T =>
  value !== null && value !== undefined;

/** Explicit equivalent categories only. Names, provinces and activity types are never inputs. */
export const CATEGORY_PLACE_TAGS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  museum: ['museum'],
  historic: ['heritage_site'],
  old_quarter: ['old_town'],
  beach: ['beach'],
  temple: ['temple'],
  theme_park: ['theme_park'],
  restaurant: ['restaurant'],
  cafe: ['cafe'],
  viewpoint: ['viewpoint'],
  campground: ['camp_site'],
});

const colors = new Map(CONCEPT_CATALOG_DATA.color_catalog.map((color) => [color.id, color]));
const conceptIds = new Set(CONCEPT_CATALOG_DATA.concepts.map((concept) => concept.id));
if (conceptIds.size !== CONCEPT_CATALOG_DATA.concepts.length)
  throw new Error('Duplicate concept ID in imported catalog');
if (
  colors.size !== CONCEPT_CATALOG_DATA.color_catalog.length ||
  CONCEPT_CATALOG_DATA.color_catalog.some((color) => !/^#[0-9a-f]{6}$/i.test(color.hex))
)
  throw new Error('Invalid imported concept colors');
for (const relation of CONCEPT_CATALOG_DATA.concept_color_suggestions)
  if (!conceptIds.has(relation.concept_id) || !colors.has(relation.color_id))
    throw new Error('Unknown concept/color reference in imported catalog');

/**
 * The user supplied these editorial estimates for this integration. The old field
 * name/default thresholds remain solely in the source snapshot for provenance.
 * Runtime treats the estimate as a per-visit recommendation, never a continuous-wear limit.
 */
export const ACTIVE_CONCEPT_CATALOG: readonly ConceptDefinition[] =
  CONCEPT_CATALOG_DATA.concepts.map((concept) => {
    const matching = concept.matching;
    if (
      !concept.id ||
      !concept.name_vi ||
      !matching.place_type_tags.length ||
      matching.place_type_tags.some((tag) => !TAGS.has(tag)) ||
      !positive(matching.max_continuous_hours_estimate) ||
      !matching.climate_bands.length ||
      matching.climate_bands.some((band) => !WEATHER.has(band)) ||
      (matching.required_visit_time_band !== null &&
        !TIME_BANDS.has(matching.required_visit_time_band)) ||
      (matching.special_discovery_only && !positive(matching.min_visit_hours_for_special_discovery))
    )
      throw new Error(`Invalid imported concept matching: ${concept.id}`);
    return {
      id: concept.id,
      name: concept.name_vi,
      recommended_colors: CONCEPT_CATALOG_DATA.concept_color_suggestions
        .filter((relation) => relation.concept_id === concept.id)
        .sort((a, b) => a.priority - b.priority || compareId(a.color_id, b.color_id))
        .map((relation) => {
          const color = colors.get(relation.color_id);
          if (!color) throw new Error('Unknown color reference in imported catalog');
          return { name_vi: color.name_vi, hex: color.hex };
        }),
      reference_image: OUTFIT_ASSETS[concept.id] ?? null,
      matching: {
        place_type_tags: [...matching.place_type_tags],
        climate_bands: [...matching.climate_bands],
        recommended_visit_duration_hours: matching.max_continuous_hours_estimate,
        duration_estimate_status: matching.duration_estimate_status,
        special_discovery_only: matching.special_discovery_only,
        min_visit_hours_for_special_discovery: matching.min_visit_hours_for_special_discovery,
        required_visit_time_band: matching.required_visit_time_band,
      },
    };
  });

function compareId(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}
function compareScoreDescending(a: number, b: number) {
  return Math.abs(a - b) <= CONCEPT_SCORE_EPSILON ? 0 : b - a;
}
function atLeast(value: number, threshold: number) {
  return value >= threshold - CONCEPT_SCORE_EPSILON;
}
function catalogView(concept: ConceptCatalogItem): ConceptCatalogItem {
  return {
    id: concept.id,
    name: concept.name,
    recommended_colors: concept.recommended_colors.map((color) => ({ ...color })),
    reference_image: concept.reference_image ? { ...concept.reference_image } : null,
  };
}
export function activeOutfitCatalogView(): ConceptCatalogItem[] {
  return ACTIVE_CONCEPT_CATALOG.map(catalogView);
}
function tagsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((tag): tag is string => typeof tag === 'string' && TAGS.has(tag)))]
    : [];
}
function placeTags(activity: OutfitActivityContext, context: Record<string, unknown>): string[] {
  if (activity.place_type_tags !== undefined) return tagsOf(activity.place_type_tags);
  if (Object.hasOwn(context, 'place_type_tags')) return tagsOf(context.place_type_tags);
  const metadata = activity.metadata ?? {};
  if (Object.hasOwn(metadata, 'place_type_tags')) return tagsOf(metadata.place_type_tags);
  const categories = [
    metadata.category,
    ...(Array.isArray(metadata.categories) ? metadata.categories : []),
  ];
  return [
    ...new Set(
      categories.flatMap((value) => {
        if (typeof value !== 'string') return [];
        const category = value.trim().toLowerCase();
        return CATEGORY_PLACE_TAGS[category] ?? (TAGS.has(category) ? [category] : []);
      }),
    ),
  ];
}
function hoursOf(activity: OutfitActivityContext): number | null {
  if (activity.planned_duration_hours !== undefined)
    return usableHours(activity.planned_duration_hours) ? activity.planned_duration_hours : null;
  if (present(activity.starts_at) && present(activity.ends_at)) {
    const start = new Date(activity.starts_at).getTime();
    const end = new Date(activity.ends_at).getTime();
    return Number.isFinite(start) && Number.isFinite(end) && end > start
      ? (end - start) / 3_600_000
      : null;
  }
  const hours = positive(activity.duration_minutes) ? activity.duration_minutes / 60 : null;
  return usableHours(hours) ? hours : null;
}
export type NormalizedOutfitVisit = {
  id: string;
  provider: string | null;
  provider_place_id: string | null;
  plan_date: string | null;
  place_type_tags: string[];
  planned_duration_hours: number | null;
  verified_weather_band: string | null;
  visit_time_band: string | null;
  metadata: Record<string, unknown>;
};
export function normalizeOutfitVisit(activity: OutfitActivityContext): NormalizedOutfitVisit {
  const metadata = activity.metadata ?? {};
  const context = record(metadata.dresscode_context);
  // POI metadata has no weather evidence/date contract. Only the server adapter
  // may supply a verified band for this specific visit.
  const weather = activity.verified_weather_band;
  const explicitTime =
    activity.visit_time_band ?? context.visit_time_band ?? metadata.visit_time_band;
  const hour = activity.local_hour;
  const time =
    typeof explicitTime === 'string' && TIME_BANDS.has(explicitTime)
      ? explicitTime
      : typeof hour === 'number' && Number.isInteger(hour) && hour >= 0 && hour < 24
        ? hour < 12
          ? 'morning'
          : hour < 18
            ? 'afternoon'
            : 'evening'
        : null;
  return {
    id: activity.id ?? '',
    provider: activity.provider ?? null,
    provider_place_id: activity.provider_place_id ?? null,
    plan_date: activity.plan_date ?? null,
    place_type_tags: placeTags(activity, context),
    planned_duration_hours: hoursOf(activity),
    verified_weather_band: typeof weather === 'string' && WEATHER.has(weather) ? weather : null,
    visit_time_band: time,
    metadata,
  };
}

type RuleStatus = 'OK' | 'REVIEW' | 'BLOCK';
type Eligibility = 'eligible' | 'provisional' | 'not_recommended' | 'unknown' | 'blocked';
export type ConceptVisitEvaluation = {
  normal_status: Eligibility;
  special_status: Eligibility;
  rule_status: RuleStatus;
  K: number | null;
  D: number | null;
  W: number | null;
  S: number | null;
  P: number | null;
  T: number | null;
  ranking_context: ConfiguredConceptRanking | null;
  missing_fields: string[];
  suggested_wear_duration_minutes: number | null;
};
/** This channel is saved server data. Client preview contexts never include assessments. */
function ruleFor(conceptId: string, visit: NormalizedOutfitVisit): RuleStatus {
  const rules = record(visit.metadata.dresscode_rules);
  const assessment = record(rules[conceptId]);
  return assessment.status === 'OK' || assessment.status === 'BLOCK' ? assessment.status : 'REVIEW';
}
export function evaluateConceptVisit(
  concept: ConceptDefinition,
  visit: NormalizedOutfitVisit,
  ranking = resolveConceptRanking(concept.id, visit, new Date().toISOString().slice(0, 10)),
): ConceptVisitEvaluation {
  const rule = ruleFor(concept.id, visit);
  const result: ConceptVisitEvaluation = {
    normal_status: 'not_recommended',
    special_status: 'not_recommended',
    rule_status: rule,
    K: null,
    D: null,
    W: null,
    S: null,
    P: null,
    T: null,
    ranking_context: null,
    missing_fields: [],
    suggested_wear_duration_minutes: null,
  };
  if (rule === 'BLOCK') return { ...result, normal_status: 'blocked', special_status: 'blocked' };
  if (!visit.place_type_tags.length) result.missing_fields.push('place_type_tags');
  if (visit.planned_duration_hours === null) result.missing_fields.push('planned_duration_hours');
  if (!visit.place_type_tags.length)
    return { ...result, normal_status: 'unknown', special_status: 'unknown' };

  const matching = concept.matching;
  const K = matching.place_type_tags.some((tag) => visit.place_type_tags.includes(tag)) ? 1 : 0.2;
  const W =
    visit.verified_weather_band === null
      ? null
      : matching.climate_bands.includes(visit.verified_weather_band)
        ? 1
        : 0.2;
  result.K = K;
  result.W = W;
  result.ranking_context = ranking;
  result.P = ranking?.place_priority ?? null;
  result.T = ranking?.trend_score ?? null;
  result.S = calculateConceptRankingScore({
    place_priority: result.P,
    trend_score: result.T,
    weather_fit: W,
  });
  const H = visit.planned_duration_hours;
  if (H !== null) result.D = Math.min(1, matching.recommended_visit_duration_hours / H);
  if (matching.required_visit_time_band && visit.visit_time_band === null) {
    if (K === 1) result.missing_fields.push('visit_time_band');
    return { ...result, normal_status: 'unknown', special_status: 'unknown' };
  }
  if (
    matching.required_visit_time_band &&
    matching.required_visit_time_band !== visit.visit_time_band
  )
    return result;
  if (!matching.special_discovery_only) {
    result.normal_status =
      H === null
        ? 'unknown'
        : K === 1 && H <= matching.recommended_visit_duration_hours
          ? 'eligible'
          : 'not_recommended';
  } else if (K === 1) {
    const minimum = Math.max(0.5, matching.min_visit_hours_for_special_discovery ?? 0.5);
    result.special_status =
      H === null ? 'provisional' : H >= minimum ? 'eligible' : 'not_recommended';
    if (result.special_status === 'eligible' && H !== null)
      result.suggested_wear_duration_minutes =
        Math.floor(60 * Math.min(H, matching.recommended_visit_duration_hours)) || null;
  }
  return result;
}

function warningsFor(
  evaluated: readonly ConceptVisitEvaluation[],
  kind: 'normal' | 'special',
  coverage: number | null,
) {
  const warnings: string[] = [];
  if (evaluated.some((item) => item.rule_status === 'REVIEW'))
    warnings.push('Gợi ý tham khảo, cần kiểm tra quy định tại nơi ghé.');
  if (evaluated.some((item) => item.W === null))
    warnings.push('Chưa có thời tiết đã xác thực; điểm xếp hạng chỉ dùng địa điểm và xu hướng.');
  if (evaluated.some((item) => item.ranking_context?.trend_status === 'supported_group_proxy'))
    warnings.push(
      'Điểm xu hướng tham khảo khảo sát nhóm phong cách; chưa đại diện cho toàn bộ giới trẻ Việt Nam.',
    );
  if (
    evaluated.some(
      (item) =>
        item.ranking_context && item.ranking_context.trend_status !== 'supported_group_proxy',
    )
  )
    warnings.push(
      'Chưa có bằng chứng xu hướng còn hiệu lực cho phong cách này; không cộng điểm xu hướng.',
    );
  if (kind === 'special')
    warnings.push('Gợi ý mặc một phần tại điểm; thời lượng chỉ là tham khảo để tự chọn lúc mặc.');
  if (kind === 'special' && evaluated.some((item) => item.special_status === 'provisional'))
    warnings.push('Chưa có thời lượng ghé hợp lệ; chưa đề xuất số phút mặc.');
  if (coverage !== null && coverage < 1)
    warnings.push(
      'Một số lượt ghé chưa phù hợp; xem các lượt đó trước khi áp dụng cho cả phạm vi.',
    );
  return warnings;
}
type NormalSuggestion = ConceptSuggestion & { kind: 'normal'; coverage: number };
function normalForScope(
  concept: ConceptDefinition,
  visits: readonly NormalizedOutfitVisit[],
  evaluated: readonly ConceptVisitEvaluation[],
  scope: RecommendationScopeType,
): NormalSuggestion | null {
  if (
    concept.matching.special_discovery_only ||
    evaluated.some((item) => item.rule_status === 'BLOCK')
  )
    return null;
  if (scope === 'ACTIVITY') {
    const item = evaluated[0];
    const visit = visits[0];
    if (
      visits.length !== 1 ||
      !visit ||
      !item ||
      item.normal_status !== 'eligible' ||
      item.S === null
    )
      return null;
    return {
      ...catalogView(concept),
      kind: 'normal',
      score: item.S,
      coverage: 1,
      matched_activity_ids: [visit.id],
      not_recommended_activity_ids: [],
      reason: 'Phù hợp với toàn bộ lượt ghé đã chọn theo các điều kiện biên tập.',
      review_required: item.rule_status === 'REVIEW',
      provisional: false,
      suggested_wear_duration_minutes: null,
      warnings: warningsFor(evaluated, 'normal', 1),
    };
  }
  const complete: {
    visit: NormalizedOutfitVisit;
    item: ConceptVisitEvaluation;
    hours: number;
    date: string;
  }[] = [];
  for (const [index, visit] of visits.entries()) {
    const item = evaluated[index];
    const hours = visit.planned_duration_hours;
    const date = visit.plan_date;
    if (
      !item ||
      hours === null ||
      !date ||
      item.normal_status === 'unknown' ||
      (item.normal_status === 'eligible' && item.S === null)
    )
      return null;
    complete.push({ visit, item, hours, date });
  }
  const total = complete.reduce((sum, row) => sum + row.hours, 0);
  const eligible = complete.flatMap(({ visit, item, hours }) =>
    item.normal_status === 'eligible' && item.S !== null
      ? [{ id: visit.id, hours, score: item.S }]
      : [],
  );
  const hours = eligible.reduce((sum, row) => sum + row.hours, 0);
  if (!Number.isFinite(total) || !Number.isFinite(hours) || total <= 0 || hours <= 0) return null;
  const coverage = hours / total;
  const byDay = new Map<string, { total: number; eligible: number }>();
  for (const row of complete) {
    const day = byDay.get(row.date) ?? { total: 0, eligible: 0 };
    day.total += row.hours;
    if (row.item.normal_status === 'eligible') day.eligible += row.hours;
    byDay.set(row.date, day);
  }
  if (
    scope === 'TRIP'
      ? !atLeast(coverage, 0.7) ||
        [...byDay.values()].some((day) => !atLeast(day.eligible / day.total, 0.5))
      : !atLeast(coverage, 0.6)
  )
    return null;
  const mean = eligible.reduce((sum, row) => sum + row.hours * row.score, 0) / hours;
  return {
    ...catalogView(concept),
    kind: 'normal',
    score: mean,
    coverage,
    matched_activity_ids: eligible.map((row) => row.id).sort(compareId),
    not_recommended_activity_ids: complete
      .filter((row) => row.item.normal_status !== 'eligible')
      .map((row) => row.visit.id)
      .sort(compareId),
    reason: `Phù hợp với ${Math.round(coverage * 100)}% thời lượng các điểm ghé trong phạm vi.`,
    review_required: evaluated.some((item) => item.rule_status === 'REVIEW'),
    provisional: false,
    suggested_wear_duration_minutes: null,
    warnings: warningsFor(evaluated, 'normal', coverage),
  };
}

/** Browser-safe ranking; pass as_of to reproduce the reviewed trend snapshot for a given date. */
export function recommendOutfits(
  activities: readonly OutfitActivityContext[],
  scope_type: RecommendationScopeType,
  options: { as_of?: string } = {},
): ConceptRecommendationResult {
  const asOf = options.as_of ?? new Date().toISOString().slice(0, 10);
  const unique = new Map<string, OutfitActivityContext>();
  for (const activity of activities)
    if (activity.id && !unique.has(activity.id)) unique.set(activity.id, activity);
  const visits = [...unique.values()]
    .map(normalizeOutfitVisit)
    .sort((a, b) => compareId(a.id, b.id));
  const outfits: NormalSuggestion[] = [];
  const discovery: ConceptSuggestion[] = [];
  const missing = new Map<string, Set<string>>();
  const noteMissing = (id: string, fields: readonly string[]) => {
    if (!fields.length) return;
    const set = missing.get(id) ?? new Set<string>();
    fields.forEach((field) => set.add(field));
    missing.set(id, set);
  };
  if (scope_type !== 'ACTIVITY')
    for (const visit of visits) if (!visit.plan_date) noteMissing(visit.id, ['plan_date']);
  for (const concept of ACTIVE_CONCEPT_CATALOG) {
    if (!visits.length) break;
    const evaluated = visits.map((visit) =>
      evaluateConceptVisit(concept, visit, resolveConceptRanking(concept.id, visit, asOf)),
    );
    if (!concept.matching.special_discovery_only || scope_type === 'ACTIVITY')
      for (const [index, result] of evaluated.entries()) {
        const visit = visits[index];
        if (visit) noteMissing(visit.id, result.missing_fields);
      }
    const normal = normalForScope(concept, visits, evaluated, scope_type);
    if (normal) outfits.push(normal);
    const item = evaluated[0];
    const visit = visits[0];
    if (
      item &&
      visit &&
      scope_type === 'ACTIVITY' &&
      visits.length === 1 &&
      concept.matching.special_discovery_only &&
      (item.special_status === 'eligible' || item.special_status === 'provisional') &&
      item.S !== null
    ) {
      discovery.push({
        ...catalogView(concept),
        kind: 'special',
        score: item.S,
        coverage: null,
        matched_activity_ids: [visit.id],
        not_recommended_activity_ids: [],
        reason: 'Gợi ý mặc một phần tại điểm theo bối cảnh địa điểm.',
        review_required: item.rule_status === 'REVIEW',
        provisional: item.special_status === 'provisional',
        suggested_wear_duration_minutes: item.suggested_wear_duration_minutes,
        warnings: warningsFor([item], 'special', null),
      });
    }
  }
  outfits.sort((a, b) => compareScoreDescending(a.score, b.score) || compareId(a.id, b.id));
  discovery.sort((a, b) => compareScoreDescending(a.score, b.score) || compareId(a.id, b.id));
  const missing_context = [...missing.entries()]
    .sort(([a], [b]) => compareId(a, b))
    .map(([activity_id, fields]) => ({ activity_id, fields: [...fields].sort(compareId) }));
  return {
    outfits: outfits.slice(0, 3),
    discovery_outfits: discovery.slice(0, 3),
    missing_context,
    reason:
      outfits.length || discovery.length
        ? 'READY'
        : !visits.length
          ? 'NEED_ACTIVITIES'
          : missing_context.length
            ? 'NEED_CONTEXT'
            : 'NO_CONTEXT_MATCH',
    model_version: CONCEPT_MODEL_VERSION,
    catalog_version: CONCEPT_CATALOG_VERSION,
  };
}
