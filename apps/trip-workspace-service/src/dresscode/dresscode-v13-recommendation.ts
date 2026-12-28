import type {
  ConceptRecommendationResult,
  ConceptSuggestion,
  OutfitActivityContext,
  RecommendationScopeType,
} from './concept-recommendation';
import { calculateConceptRankingScore } from './concept-ranking';
import {
  DRESSCODE_V13_CATALOG_VERSION,
  EXCLUDED_DESTINATION_STYLES,
  DRESSCODE_V13_CATEGORY_BY_ID,
  DRESSCODE_V13_DESTINATION_BY_ID,
  DRESSCODE_V13_MAPPINGS,
  v13StyleById,
  type DresscodeV13Mapping,
} from './dresscode-v13-catalog';
import {
  DRESSCODE_V13_POLICY_VERSION,
  v13Categories,
  v13DestinationId,
  v13Gate,
  v13PlaceFit,
  v13Trend,
  v13Weather,
  v13WeatherFit,
} from './dresscode-v13-policy';

export const DRESSCODE_V13_MODEL_VERSION = `dresscode-v13-${DRESSCODE_V13_POLICY_VERSION}-top3-scope3-casual1-activity-special1`;
const CASUAL_STYLE_ID = 'casual_nang_dong';
const EPSILON = 1e-12;
const compareId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sortScore = (a: ConceptSuggestion, b: ConceptSuggestion) =>
  Math.abs(a.score - b.score) > EPSILON ? b.score - a.score : compareId(a.id, b.id);

type Visit = {
  activity: OutfitActivityContext & { id: string };
  categories: string[];
  destination_id: string | null;
  mappings: readonly DresscodeV13Mapping[];
  hours: number | null;
};
/** What a visit still needs before it can be judged; a day only matters beyond one activity. */
function missingFields(visit: Visit, scope: RecommendationScopeType): string[] {
  return [
    ...(!visit.destination_id && !visit.categories.length ? ['place_type_tags'] : []),
    ...(scope !== 'ACTIVITY' && !visit.activity.plan_date ? ['plan_date'] : []),
  ];
}
type Evaluation = {
  visit: Visit;
  mapping: DresscodeV13Mapping | undefined;
  score: number | null;
  special: boolean;
  blocked: boolean;
  review: boolean;
  warnings: string[];
};

function visitHours(activity: OutfitActivityContext): number | null {
  const valid = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
  if (valid(activity.planned_duration_hours)) return activity.planned_duration_hours;
  if (activity.starts_at && activity.ends_at) {
    const elapsed =
      (new Date(activity.ends_at).getTime() - new Date(activity.starts_at).getTime()) / 3_600_000;
    if (valid(elapsed)) return elapsed;
  }
  return valid(activity.duration_minutes) ? activity.duration_minutes / 60 : null;
}

/** Exact destination mappings win; everyday Casual also fits every recognized place category. */
export function v13MappingsForActivity(
  activity: OutfitActivityContext,
): readonly DresscodeV13Mapping[] {
  const destination = v13DestinationId(activity);
  const categories = v13Categories(activity);
  const mappings = DRESSCODE_V13_MAPPINGS.filter((mapping) =>
    destination
      ? mapping.scope === 'Destination' &&
        mapping.scope_id === destination &&
        !EXCLUDED_DESTINATION_STYLES.has(mapping.style_id)
      : mapping.scope === 'Category' && categories.includes(mapping.scope_id),
  );
  if (mappings.some((mapping) => mapping.style_id === CASUAL_STYLE_ID)) return mappings;
  const scopeId = destination ?? categories[0];
  if (!scopeId) return mappings;
  const scopeName = destination
    ? DRESSCODE_V13_DESTINATION_BY_ID.get(destination)?.place
    : DRESSCODE_V13_CATEGORY_BY_ID.get(scopeId)?.display;
  if (!scopeName) return mappings;
  return [
    ...mappings,
    {
      scope: destination ? 'Destination' : 'Category',
      scope_id: scopeId,
      scope_name: scopeName,
      style_id: CASUAL_STYLE_ID,
      outfit_id: CASUAL_STYLE_ID,
      order: 1,
      variants: [],
    },
  ];
}

function evaluate(visit: Visit, outfitId: string, asOf: string, now: Date): Evaluation {
  const mapping = visit.mappings.find((row) => row.outfit_id === outfitId);
  const rules = visit.activity.metadata?.dresscode_rules;
  const rule =
    rules && typeof rules === 'object'
      ? (rules as Record<string, { status?: string }>)[outfitId]
      : undefined;
  const result: Evaluation = {
    visit,
    mapping,
    score: null,
    special: false,
    blocked: rule?.status === 'BLOCK',
    review: true,
    warnings: [],
  };
  if (!mapping) return result;
  const weather = v13Weather(visit.activity, now);
  const gate = v13Gate(mapping, visit.activity, visit.categories, weather);
  result.special = gate.special;
  result.review = gate.review;
  result.warnings.push(...gate.warnings);
  if (!gate.allowed) return { ...result, blocked: true };
  const trend = v13Trend(mapping.style_id, asOf);
  const weatherFit = v13WeatherFit(mapping.style_id, weather);
  result.score = calculateConceptRankingScore({
    place_priority: v13PlaceFit(mapping),
    trend_score: trend.score,
    weather_fit: weatherFit,
  });
  if (weatherFit === null)
    result.warnings.push(
      'Chưa có thời tiết đã xác thực; chuẩn hóa trọng số địa điểm/xu hướng theo tổng 0,8.',
    );
  else
    result.warnings.push(
      'Điểm thoải mái là quy tắc biên tập; dự báo không chứng nhận an toàn hoặc chất liệu trang phục.',
    );
  result.warnings.push(
    trend.status === 'supported_group_proxy'
      ? 'Xu hướng tham khảo nhóm khảo sát 209 người; không đo riêng phong cách và không dùng nhãn đang thịnh hành.'
      : 'Không có bằng chứng xu hướng còn hiệu lực cho phong cách này; điểm xu hướng bằng 0.',
  );
  return result;
}

function suggestion(
  outfitId: string,
  rows: Evaluation[],
  scope: RecommendationScopeType,
): ConceptSuggestion | null {
  const style = v13StyleById(outfitId);
  if (!style || rows.some((row) => row.blocked)) return null;
  // An incomplete visit stays in the total as uncovered; it neither disappears nor vetoes the rest.
  const incomplete = rows.filter((row) => missingFields(row.visit, scope).length > 0);
  const matched = rows.filter(
    (row) => row.mapping && row.score !== null && !incomplete.includes(row),
  );
  if (!matched.length) return null;
  const special = matched.some((row) => row.special);
  const weight = (row: Evaluation) => row.visit.hours ?? 1;
  const total = rows.reduce((sum, row) => sum + weight(row), 0);
  const eligible = matched.reduce((sum, row) => sum + weight(row), 0);
  if (!Number.isFinite(total) || !Number.isFinite(eligible) || total <= 0 || eligible <= 0)
    return null;
  const coverage = eligible / total;
  if (scope !== 'ACTIVITY') {
    // A local distinctive outfit must fit every selected visit before spanning a wider scope.
    if (special && coverage + EPSILON < 1) return null;
    if (coverage + EPSILON < (scope === 'TRIP' ? 0.7 : 0.6)) return null;
    if (scope === 'TRIP') {
      const days = new Map<string, { total: number; covered: number }>();
      rows.forEach((row) => {
        const date = row.visit.activity.plan_date;
        if (!date) return;
        const day = days.get(date) ?? { total: 0, covered: 0 };
        day.total += weight(row);
        if (matched.includes(row)) day.covered += weight(row);
        days.set(date, day);
      });
      if ([...days.values()].some((day) => day.covered / day.total + EPSILON < 0.5)) return null;
    }
  }
  let score = matched.reduce((sum, row) => sum + (row.score ?? 0) * weight(row), 0) / eligible;
  if (scope === 'TRIP') {
    const days = new Map<string, { weighted: number; hours: number }>();
    matched.forEach((row) => {
      const date = row.visit.activity.plan_date;
      if (!date) return;
      const day = days.get(date) ?? { weighted: 0, hours: 0 };
      day.weighted += (row.score ?? 0) * weight(row);
      day.hours += weight(row);
      days.set(date, day);
    });
    score = [...days.values()].reduce((sum, day) => sum + day.weighted / day.hours, 0) / days.size;
  }
  const warnings = [
    ...new Set([
      ...matched.flatMap((row) => row.warnings),
      ...(style.warning ? [style.warning] : []),
      ...(rows.length > 1 && rows.some((row) => row.visit.hours === null)
        ? [
            'Thiếu thời lượng lượt ghé: dùng 60 phút để tổng hợp; thời lượng không phải tiêu chí cộng điểm.',
          ]
        : []),
      ...(incomplete.length
        ? ['Một số lượt ghé thiếu ngày hoặc loại địa điểm nên chưa được xét; hãy bổ sung.']
        : []),
      ...(matched.length + incomplete.length < rows.length
        ? ['Một số lượt ghé không phù hợp; xem danh sách trước khi áp dụng cả phạm vi.']
        : []),
    ]),
  ];
  return {
    id: style.id,
    name: style.name,
    recommended_colors: [],
    reference_image: style.reference_image ? { ...style.reference_image } : null,
    kind: special ? 'special' : 'normal',
    score,
    coverage: special && scope === 'ACTIVITY' ? null : coverage,
    matched_activity_ids: matched.map((row) => row.visit.activity.id).sort(compareId),
    not_recommended_activity_ids: rows
      .filter((row) => !matched.includes(row) && !incomplete.includes(row))
      .map((row) => row.visit.activity.id)
      .sort(compareId),
    ...(incomplete.length
      ? {
          missing_context_activity_ids: incomplete
            .map((row) => row.visit.activity.id)
            .sort(compareId),
        }
      : {}),
    reason: special
      ? scope === 'ACTIVITY'
        ? 'Phương án đặc trưng tại đúng điểm đến; chọn cho lượt ghé này và kiểm tra điều kiện trải nghiệm.'
        : 'Trang phục đặc trưng phù hợp với tất cả điểm ghé trong phạm vi đã chọn; kiểm tra điều kiện trải nghiệm tại từng điểm.'
      : matched.some((row) => row.mapping?.scope === 'Destination')
        ? 'Ứng viên theo điểm đến chính xác, xếp hạng bằng địa điểm, xu hướng và thời tiết.'
        : 'Ứng viên theo loại địa điểm, xếp hạng bằng địa điểm, xu hướng và thời tiết.',
    review_required: matched.some((row) => row.review),
    provisional: false,
    suggested_wear_duration_minutes: null,
    warnings,
  };
}

/**
 * v13 ranks only three factors. Activity facts are eligibility gates, duration is aggregation
 * weight, and family/group/demographics never create ranking bonuses or diversity penalties.
 * Activity scopes prioritize distinctive outfits, then Casual; wider scopes start with Casual.
 * The remaining slots use those scores.
 */
export function recommendOutfits(
  activities: readonly OutfitActivityContext[],
  scopeType: RecommendationScopeType,
  options: { as_of?: string; now?: Date } = {},
): ConceptRecommendationResult {
  const now = options.now ?? new Date();
  const asOf = options.as_of ?? now.toISOString().slice(0, 10);
  const unique = new Map<string, OutfitActivityContext & { id: string }>();
  for (const activity of activities)
    if (activity.id && !unique.has(activity.id))
      unique.set(activity.id, { ...activity, id: activity.id });
  const visits: Visit[] = [...unique.values()]
    .sort((a, b) => compareId(a.id, b.id))
    .map((activity) => ({
      activity,
      destination_id: v13DestinationId(activity),
      categories: v13Categories(activity),
      mappings: v13MappingsForActivity(activity),
      hours: visitHours(activity),
    }));
  const missing = visits.flatMap((visit) => {
    const fields = missingFields(visit, scopeType);
    return fields.length ? [{ activity_id: visit.activity.id, fields }] : [];
  });
  const ids = [...new Set(visits.flatMap((visit) => visit.mappings.map((row) => row.outfit_id)))];
  const normal: ConceptSuggestion[] = [];
  const special: ConceptSuggestion[] = [];
  if (scopeType !== 'ACTIVITY' || visits.length === 1) {
    for (const id of ids) {
      const result = suggestion(
        id,
        visits.map((visit) => evaluate(visit, id, asOf, now)),
        scopeType,
      );
      if (result) (result.kind === 'special' ? special : normal).push(result);
    }
  }
  // Both previews share the cap, even when no ordinary outfit is eligible.
  const maxSpecial = 2;
  const destination = visits[0]?.destination_id;
  const distinctive =
    destination && visits.every((visit) => visit.destination_id === destination)
      ? (DRESSCODE_V13_DESTINATION_BY_ID.get(destination)?.distinctive_ids ?? [])
      : [];
  const heritage = distinctive
    .filter((id) => special.some((item) => item.id === id))
    .slice(0, destination === 'hue_dai_noi' ? maxSpecial : 1);
  const priority = (item: ConceptSuggestion) => {
    const index = heritage.findIndex((id) => id === item.id);
    return index < 0 ? heritage.length : index;
  };
  const limitedSpecial = special
    .sort((a, b) => priority(a) - priority(b) || sortScore(a, b))
    .slice(0, maxSpecial);
  const candidates = [...normal, ...limitedSpecial];
  const topScoredOutfits = candidates
    .filter((outfit) => Number.isFinite(outfit.score))
    .sort((a, b) => priority(a) - priority(b) || b.score - a.score || compareId(a.id, b.id))
    .slice(0, 3)
    .sort(
      (a, b) =>
        Number(b.kind === 'special') - Number(a.kind === 'special') ||
        b.score - a.score ||
        compareId(a.id, b.id),
    );
  const selectedOutfits = [...candidates]
    .sort(
      (a, b) =>
        priority(a) - priority(b) ||
        (scopeType === 'ACTIVITY'
          ? Number(b.kind === 'special') - Number(a.kind === 'special')
          : 0) ||
        Number(b.id === CASUAL_STYLE_ID) - Number(a.id === CASUAL_STYLE_ID) ||
        sortScore(a, b),
    )
    .slice(0, 3);
  return {
    outfits: selectedOutfits.filter((outfit) => outfit.kind !== 'special'),
    discovery_outfits: selectedOutfits.filter((outfit) => outfit.kind === 'special'),
    top_scored_outfits: topScoredOutfits,
    missing_context: missing,
    reason:
      normal.length || special.length
        ? 'READY'
        : !visits.length
          ? 'NEED_ACTIVITIES'
          : missing.length
            ? 'NEED_CONTEXT'
            : 'NO_CONTEXT_MATCH',
    model_version: DRESSCODE_V13_MODEL_VERSION,
    catalog_version: DRESSCODE_V13_CATALOG_VERSION,
  };
}
