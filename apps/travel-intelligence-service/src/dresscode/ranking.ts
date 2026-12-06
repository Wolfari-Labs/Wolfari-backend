import {
  BASE_MODEL_VERSION,
  RANKING_VERSION,
  type Color,
  type Evidence,
  type EvidenceSource,
} from './palette';

export interface GroundedWeather {
  tag: string;
  source: string;
  fetched_at: string;
  forecast_date: string;
  stale?: boolean;
  is_mock?: boolean;
}
export interface RankingActivity {
  id: string;
  category: string;
  activity_type: string;
  plan_date: string;
  starts_at?: string | null;
  ends_at?: string | null;
  environment: 'INDOOR' | 'OUTDOOR' | 'UNKNOWN';
  weather?: GroundedWeather;
  priority_multiplier?: number;
}
export interface HardConstraint {
  type: 'REQUIRED_COLOR' | 'FORBIDDEN_COLOR' | 'GARMENT';
  color_id?: string;
  instruction?: string;
  verified: boolean;
  source_url?: string;
}
export interface ScoringModel {
  model_version: string;
  beta_d: number;
  beta_w: number;
  method: string;
}
export interface Catalogue {
  colors: Color[];
  sources: EvidenceSource[];
  context_evidence: Evidence[];
  weather_evidence: Evidence[];
  model: ScoringModel;
}
export interface RankingContext {
  scope_type: 'ACTIVITY' | 'SESSION' | 'DAY' | 'TRIP';
  target_id?: string;
  plan_date?: string;
  activities: RankingActivity[];
  constraints?: HardConstraint[];
  model_version?: string;
}
const EVIDENCE_WEIGHT = { T: 1, G: 0.75, D: 0.45 } as const;
const PASSIVE_TYPES = new Set([
  'REST',
  'WAIT',
  'STAY',
  'ACCOMMODATION',
  'TRANSPORT',
  'TRANSFER',
  'TRAVEL',
]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const stamp = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));
const validDate = (v: string) => {
  const parsed = new Date(`${v}T00:00:00Z`);
  return (
    DATE.test(v) && Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === v
  );
};
const rounded = (v: number) => Number(v.toFixed(8));
export const BASE_MODEL: ScoringModel = {
  model_version: BASE_MODEL_VERSION,
  beta_d: 2 / 3,
  beta_w: 1 / 3,
  method: 'AHP_INITIAL',
};

export function parseRankingContext(raw: Record<string, unknown>): RankingContext {
  const scope = raw.scope_type;
  if (
    !['ACTIVITY', 'SESSION', 'DAY', 'TRIP'].includes(String(scope)) ||
    !Array.isArray(raw.activities) ||
    raw.activities.length > 500
  )
    throw new Error('VALIDATION_FAILED');
  const activities = raw.activities.map((value): RankingActivity => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('VALIDATION_FAILED');
    const a = value as Record<string, unknown>;
    const plan_date = a.plan_date ?? a.date ?? a.scheduled_date ?? 'UNDATED';
    if (
      typeof a.id !== 'string' ||
      !a.id ||
      a.id.length > 100 ||
      typeof a.category !== 'string' ||
      !/^[a-z_]{1,40}$/.test(a.category) ||
      typeof a.activity_type !== 'string' ||
      a.activity_type.length > 40 ||
      typeof plan_date !== 'string' ||
      (plan_date !== 'UNDATED' && !validDate(plan_date)) ||
      !['INDOOR', 'OUTDOOR', 'UNKNOWN'].includes(String(a.environment))
    )
      throw new Error('VALIDATION_FAILED');
    if ((a.starts_at != null && !stamp(a.starts_at)) || (a.ends_at != null && !stamp(a.ends_at)))
      throw new Error('VALIDATION_FAILED');
    if (
      a.priority_multiplier !== undefined &&
      (typeof a.priority_multiplier !== 'number' ||
        !Number.isFinite(a.priority_multiplier) ||
        a.priority_multiplier < 1 ||
        a.priority_multiplier > 5)
    )
      throw new Error('VALIDATION_FAILED');
    let weather: GroundedWeather | undefined;
    if (a.weather !== undefined) {
      if (!a.weather || typeof a.weather !== 'object' || Array.isArray(a.weather))
        throw new Error('VALIDATION_FAILED');
      const w = a.weather as Record<string, unknown>;
      if (
        typeof w.tag !== 'string' ||
        typeof w.source !== 'string' ||
        !w.source ||
        typeof w.forecast_date !== 'string' ||
        !validDate(w.forecast_date) ||
        !stamp(w.fetched_at) ||
        (w.stale !== undefined && typeof w.stale !== 'boolean') ||
        (w.is_mock !== undefined && typeof w.is_mock !== 'boolean')
      )
        throw new Error('VALIDATION_FAILED');
      weather = w as unknown as GroundedWeather;
    }
    return {
      id: a.id,
      category: a.category,
      activity_type: a.activity_type.trim().toUpperCase(),
      plan_date,
      environment: a.environment as RankingActivity['environment'],
      starts_at: a.starts_at as string | null | undefined,
      ends_at: a.ends_at as string | null | undefined,
      priority_multiplier: a.priority_multiplier as number | undefined,
      weather,
    };
  });
  if (new Set(activities.map((a) => a.id)).size !== activities.length)
    throw new Error('VALIDATION_FAILED');
  if (raw.target_id != null && (typeof raw.target_id !== 'string' || raw.target_id.length > 100))
    throw new Error('VALIDATION_FAILED');
  if (raw.plan_date != null && (typeof raw.plan_date !== 'string' || !validDate(raw.plan_date)))
    throw new Error('VALIDATION_FAILED');
  if (
    raw.model_version !== undefined &&
    (typeof raw.model_version !== 'string' || !/^[a-zA-Z0-9_.-]{1,80}$/.test(raw.model_version))
  )
    throw new Error('VALIDATION_FAILED');
  if (
    raw.constraints !== undefined &&
    (!Array.isArray(raw.constraints) || raw.constraints.length > 30)
  )
    throw new Error('VALIDATION_FAILED');
  const constraints = ((raw.constraints ?? []) as unknown[]).map((value): HardConstraint => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('VALIDATION_FAILED');
    const c = value as Record<string, unknown>;
    if (
      !['REQUIRED_COLOR', 'FORBIDDEN_COLOR', 'GARMENT'].includes(String(c.type)) ||
      typeof c.verified !== 'boolean' ||
      (c.type !== 'GARMENT' &&
        (typeof c.color_id !== 'string' || !/^[a-z0-9_/-]{1,80}$/.test(c.color_id))) ||
      (c.instruction !== undefined &&
        (typeof c.instruction !== 'string' || c.instruction.length > 1000)) ||
      (c.source_url !== undefined &&
        (typeof c.source_url !== 'string' ||
          c.source_url.length > 2048 ||
          !/^https?:\/\//.test(c.source_url)))
    )
      throw new Error('VALIDATION_FAILED');
    return c as unknown as HardConstraint;
  });
  return {
    scope_type: scope as RankingContext['scope_type'],
    activities,
    constraints,
    target_id: raw.target_id == null ? undefined : (raw.target_id as string),
    plan_date: raw.plan_date == null ? undefined : (raw.plan_date as string),
    model_version: raw.model_version as string | undefined,
  };
}

function usableEvidence(rows: Evidence[], sources: Map<string, EvidenceSource>) {
  return rows.filter(
    (e) =>
      e.status !== 'retired' &&
      sources.get(e.source_id)?.status !== 'retired' &&
      sources.has(e.source_id),
  );
}
/** One best provenance record wins. Publishing more articles never adds score. */
export function evidenceScore(rows: Evidence[]) {
  const ranked = rows
    .map((e) => ({
      evidence: e,
      score: 0.5 + 0.5 * EVIDENCE_WEIGHT[e.evidence_level] * (e.priority === 'PRIMARY' ? 1 : 0.85),
    }))
    .sort((a, b) => b.score - a.score || a.evidence.source_id.localeCompare(b.evidence.source_id));
  return ranked[0] ?? { evidence: null, score: 0.5 };
}

function durationWeights(activities: RankingActivity[], warnings: Set<string>) {
  const durations = activities.map((a) => {
    const ms = a.starts_at && a.ends_at ? Date.parse(a.ends_at) - Date.parse(a.starts_at) : 0;
    return ms > 0 ? ms / 60_000 : null;
  });
  const known = durations.filter((x): x is number => x !== null);
  // Explicit 60-minute fallback for partial data; all-missing data uses equal weights.
  if (!known.length) warnings.add('DURATION_MISSING_EQUAL_WEIGHTS');
  else if (known.length !== durations.length) warnings.add('PARTIAL_DURATION_DEFAULT_60_MINUTES');
  const values = durations.map(
    (v, i) => (known.length ? (v ?? 60) : 1) * (activities[i]!.priority_multiplier ?? 1),
  );
  const total = values.reduce((a, b) => a + b, 0);
  return values.map((v) => v / total);
}

function relevantWeather(a: RankingActivity, rows: Evidence[], now: Date) {
  const w = a.weather;
  if (
    a.environment !== 'OUTDOOR' ||
    !w ||
    w.stale ||
    w.is_mock ||
    w.forecast_date !== a.plan_date ||
    !w.source ||
    !stamp(w.fetched_at) ||
    Date.parse(w.fetched_at) > now.getTime() + 60_000 ||
    now.getTime() - Date.parse(w.fetched_at) > 3 * 3600_000
  )
    return [];
  return rows.filter((e) => e.context_key === w.tag && e.purpose === 'GENERAL');
}

export function rankDresscode(context: RankingContext, catalogue: Catalogue, now = new Date()) {
  const warnings = new Set<string>([
    'EXPERIMENTAL_SCORING_NOT_PROBABILITY',
    'HEX_NOT_A_SAFETY_CERTIFICATION',
  ]);
  const missing = new Set<string>();
  const model = catalogue.model;
  if (
    !Number.isFinite(model.beta_d) ||
    !Number.isFinite(model.beta_w) ||
    model.beta_d <= 0 ||
    model.beta_w < 0 ||
    Math.abs(model.beta_d + model.beta_w - 1) > 0.00001
  )
    throw new Error('INVALID_SCORING_MODEL');
  const allColors = new Map(catalogue.colors.map((c) => [c.id, c]));
  const sources = new Map(catalogue.sources.map((s) => [s.id, s]));
  const contextEvidence = usableEvidence(catalogue.context_evidence, sources);
  const weatherEvidence = usableEvidence(catalogue.weather_evidence, sources);
  let activities = context.activities.filter((a) => !PASSIVE_TYPES.has(a.activity_type));
  if (activities.length !== context.activities.length) warnings.add('PASSIVE_ACTIVITIES_EXCLUDED');
  if (context.scope_type === 'ACTIVITY') {
    if (!context.target_id) throw new Error('VALIDATION_FAILED');
    activities = activities.filter((a) => a.id === context.target_id);
  }
  if ((context.scope_type === 'DAY' || context.scope_type === 'SESSION') && context.plan_date)
    activities = activities.filter((a) => a.plan_date === context.plan_date);
  const common = {
    scope_type: context.scope_type,
    ranking_version: RANKING_VERSION,
    model_version: model.model_version,
    model,
    colors: catalogue.colors,
    score_semantics: 'EXPERIMENTAL_RANKING_INDEX_NOT_PROBABILITY',
    duration_policy: 'DURATION_MINUTES; PARTIAL_MISSING_DEFAULT_60; ALL_MISSING_EQUAL',
    trip_day_policy: 'EQUAL_WEIGHT_PER_ACTIVE_DAY',
  };
  const empty = (status: 'NEED_ACTIVITIES' | 'REQUIRE_MANUAL_RESOLUTION') => ({
    ...common,
    status,
    primary_color: null,
    alternatives: [],
    ranking: [],
    per_activity_breakdown: [],
    per_day_breakdown: [],
    evidence_sources: [],
    missing_data: [...missing],
    warnings: [...warnings],
  });
  if (!activities.length) return empty('NEED_ACTIVITIES');
  const candidateIds = new Set<string>(
    ['cream', 'white', 'navy'].filter((id) => allColors.has(id)),
  );
  const categoryEvidence = new Map<string, Evidence[]>();
  const weatherByActivity = new Map<string, Evidence[]>();
  for (const a of activities) {
    const evidence = contextEvidence.filter(
      (e) =>
        e.context_key === a.category && (!e.activity_type || e.activity_type === a.activity_type),
    );
    categoryEvidence.set(a.id, evidence);
    for (const e of evidence) if (allColors.has(e.color_id)) candidateIds.add(e.color_id);
    if (!evidence.length) missing.add(`CATEGORY_EVIDENCE:${a.id}:${a.category}`);
    if (a.plan_date === 'UNDATED') {
      missing.add(`SCHEDULE:${a.id}`);
      warnings.add('UNDATED_ACTIVITIES_GROUPED');
    }
    if (evidence.some((e) => !sources.get(e.source_id)?.source_url))
      missing.add(`SOURCE_URL:${a.category}`);
    const weather = relevantWeather(a, weatherEvidence, now);
    weatherByActivity.set(a.id, weather);
    if (a.environment === 'UNKNOWN') missing.add(`ENVIRONMENT:${a.id}`);
    if (a.environment === 'OUTDOOR' && !weather.length) missing.add(`WEATHER:${a.id}`);
    if (a.weather?.is_mock) warnings.add('MOCK_WEATHER_NOT_SCORED');
    if (a.weather?.stale) warnings.add('STALE_WEATHER_NOT_SCORED');
    if (a.category === 'temple') warnings.add('VERIFY_VENUE_DRESS_RULES');
    if (['water_park', 'beach'].includes(a.category))
      warnings.add('WATER_VISIBILITY_REQUIRES_SUITABLE_EQUIPMENT');
    if (['trailhead', 'campground', 'nature_area'].includes(a.category))
      warnings.add('OUTDOOR_VISIBILITY_AND_PROTECTION_REVIEW');
  }
  const required = new Set<string>();
  const forbidden = new Set<string>();
  for (const c of context.constraints ?? []) {
    // A client/editor assertion without provenance is never advertised as verified.
    if (!c.verified || !c.source_url) {
      warnings.add('UNVERIFIED_CONSTRAINT_REQUIRES_REVIEW');
      return empty('REQUIRE_MANUAL_RESOLUTION');
    }
    if (c.type === 'GARMENT') {
      warnings.add('GARMENT_REQUIREMENT_CANNOT_BE_VALIDATED_BY_COLOR');
      return empty('REQUIRE_MANUAL_RESOLUTION');
    }
    if (!c.color_id || !allColors.has(c.color_id)) {
      warnings.add('CONSTRAINT_COLOR_NOT_IN_PALETTE');
      return empty('REQUIRE_MANUAL_RESOLUTION');
    }
    if (c.type === 'REQUIRED_COLOR') {
      required.add(c.color_id);
      candidateIds.add(c.color_id);
    } else forbidden.add(c.color_id);
  }
  if (required.size > 1 || [...required].some((c) => forbidden.has(c))) {
    warnings.add('CONFLICTING_HARD_CONSTRAINTS');
    return empty('REQUIRE_MANUAL_RESOLUTION');
  }
  const candidates = [...candidateIds].filter(
    (c) => !forbidden.has(c) && (!required.size || required.has(c)),
  );
  if (!candidates.length) {
    warnings.add('NO_COLOR_SATISFIES_HARD_CONSTRAINTS');
    return empty('REQUIRE_MANUAL_RESOLUTION');
  }
  const days = new Map<string, RankingActivity[]>();
  for (const a of activities) days.set(a.plan_date, [...(days.get(a.plan_date) ?? []), a]);
  const weights = new Map<string, number>();
  if (context.scope_type === 'TRIP') {
    warnings.add('TRIP_COLOR_IS_A_SHARED_ACCENT_NOT_IDENTICAL_OUTFITS');
    for (const group of days.values()) {
      const alpha = durationWeights(group, warnings);
      group.forEach((a, i) => weights.set(a.id, alpha[i]! / days.size));
    }
  } else {
    const alpha = durationWeights(activities, warnings);
    activities.forEach((a, i) => weights.set(a.id, alpha[i]!));
  }
  const usedEvidence = new Map<string, { evidence: Evidence; source: EvidenceSource }>();
  const ranking = candidates
    .map((id) => {
      let total = 0,
        coverage = 0,
        dFeature = 0,
        wFeature = 0,
        weatherCoverage = 0;
      const breakdown = activities.map((a) => {
        const d = evidenceScore(
          (categoryEvidence.get(a.id) ?? []).filter((e) => e.color_id === id),
        );
        const weatherRows = weatherByActivity.get(a.id) ?? [];
        const hasWeather = weatherRows.length > 0;
        const w = evidenceScore(weatherRows.filter((e) => e.color_id === id));
        const denominator = model.beta_d + (hasWeather ? model.beta_w : 0);
        const score =
          (model.beta_d * d.score + (hasWeather ? model.beta_w * w.score : 0)) / denominator;
        const alpha = weights.get(a.id)!;
        total += alpha * score;
        if (d.evidence) coverage += alpha;
        dFeature += alpha * d.score;
        if (hasWeather) {
          wFeature += alpha * w.score;
          weatherCoverage += alpha;
        }
        for (const evidence of [d.evidence, hasWeather ? w.evidence : null]) {
          if (!evidence) continue;
          const source = sources.get(evidence.source_id)!;
          const key = `${evidence.context_key}:${evidence.color_id}:${evidence.source_id}:${evidence.purpose}`;
          usedEvidence.set(key, { evidence, source });
          if (source.status === 'needs_review' || evidence.status === 'needs_review')
            warnings.add('SOURCE_EVIDENCE_NEEDS_REVIEW');
        }
        return {
          activity_id: a.id,
          plan_date: a.plan_date,
          category: a.category,
          environment: a.environment,
          alpha: rounded(alpha),
          d: rounded(d.score),
          w: hasWeather ? rounded(w.score) : null,
          weather_used: hasWeather,
          beta_d: hasWeather ? model.beta_d : 1,
          beta_w: hasWeather ? model.beta_w : 0,
          score_index: rounded(score * 100),
          evidence_found: !!d.evidence,
          category_source_id: d.evidence?.source_id ?? null,
          weather_source_id: hasWeather ? (w.evidence?.source_id ?? null) : null,
          weather_provenance: hasWeather ? a.weather : null,
        };
      });
      return {
        ...allColors.get(id)!,
        score_index: rounded(total * 100),
        coverage: rounded(coverage),
        features: {
          d: rounded(dFeature),
          w: weatherCoverage ? rounded(wFeature / weatherCoverage) : null,
          weather_coverage: rounded(weatherCoverage),
        },
        per_activity_breakdown: breakdown,
        per_day_breakdown: [...days.keys()].sort().map((plan_date) => {
          const group = breakdown.filter((a) => a.plan_date === plan_date);
          const dayWeight = group.reduce((sum, a) => sum + a.alpha, 0);
          return {
            plan_date,
            day_weight: rounded(dayWeight),
            score_index: rounded(
              group.reduce((sum, a) => sum + a.alpha * a.score_index, 0) / dayWeight,
            ),
            coverage: rounded(
              group.reduce((sum, a) => sum + a.alpha * Number(a.evidence_found), 0) / dayWeight,
            ),
          };
        }),
        reason: `Màu được xếp hạng theo ${activities.length} hoạt động; điểm chỉ là chỉ số thử nghiệm, không phải xác suất phù hợp.`,
      };
    })
    .sort(
      (a, b) =>
        b.score_index - a.score_index || b.coverage - a.coverage || a.id.localeCompare(b.id),
    );
  const first = ranking[0]!;
  if (first.coverage < 0.5 || (ranking[1] && first.score_index - ranking[1].score_index < 2))
    warnings.add('GROUP_REVIEW_RECOMMENDED');
  return {
    ...common,
    status: 'READY' as const,
    primary_color: first,
    alternatives: ranking.slice(1, 3),
    ranking,
    per_activity_breakdown: first.per_activity_breakdown,
    per_day_breakdown: first.per_day_breakdown,
    evidence_sources: [...usedEvidence.values()],
    missing_data: [...missing],
    warnings: [...warnings],
  };
}
