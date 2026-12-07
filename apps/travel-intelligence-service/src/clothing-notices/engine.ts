import {
  RULES,
  RULE_VERSION,
  validDay,
  validStamp,
  type ActivityNotices,
  type AggregatedNotices,
  type Interval,
  type Notice,
  type NoticeWarning,
  type ResolvedActivity,
  type Rule,
  type SharedNotice,
  type WeatherEvidence,
  type WeatherSample,
} from './domain';

export { classifyExposure, resolvePlaceCategory, RULES, RULE_VERSION } from './domain';

type Span = { start: number; end: number };
type Candidate = { notice: Notice; rule: Rule; spans: Span[] };
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const compareNotices = (a: Notice, b: Notice) =>
  b.priority - a.priority || a.rule_id.localeCompare(b.rule_id, 'en');

function merge(spans: Span[]): Span[] {
  const sorted = spans
    .map((span) => ({ ...span }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const result: Span[] = [];
  for (const span of sorted) {
    const last = result.at(-1);
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else result.push(span);
  }
  return result;
}

function intersect(left: Span[], right: Span[]): Span[] {
  return merge(
    left.flatMap((a) =>
      right.flatMap((b) => {
        const start = Math.max(a.start, b.start);
        const end = Math.min(a.end, b.end);
        return start < end ? [{ start, end }] : [];
      }),
    ),
  );
}

function subtract(source: Span[], covered: Span[]): Span[] {
  let result = source;
  for (const cover of merge(covered))
    result = result.flatMap((span) => {
      if (cover.end <= span.start || cover.start >= span.end) return [span];
      return [
        ...(span.start < cover.start ? [{ start: span.start, end: cover.start }] : []),
        ...(span.end > cover.end ? [{ start: cover.end, end: span.end }] : []),
      ];
    });
  return result;
}

function intervals(spans: Span[]): Interval[] {
  return merge(spans).map((span) => ({
    start_at: new Date(span.start).toISOString(),
    end_at: new Date(span.end).toISOString(),
  }));
}

function localDay(stamp: string, timezone: string): string | null {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(stamp));
    const part = (type: string) => parts.find((entry) => entry.type === type)?.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  } catch {
    return null;
  }
}

function weatherRejection(
  activity: ResolvedActivity,
  evidence: WeatherEvidence,
  now: Date,
): string | null {
  if (
    activity.exposure !== 'OUTDOOR' ||
    (activity.category && RULES.categories[activity.category]?.exposure === 'INDOOR')
  )
    return 'WEATHER_EXPOSURE_UNVERIFIED';
  if (
    !validDay(activity.day_key) ||
    !validDay(evidence.day_key) ||
    activity.day_key !== evidence.day_key
  )
    return 'WEATHER_DAY_MISMATCH';
  if (
    typeof evidence.provider !== 'string' ||
    !evidence.provider.trim() ||
    evidence.provider.trim().toUpperCase() === 'MOCK' ||
    evidence.stale !== false ||
    evidence.is_mock !== false ||
    !validStamp(evidence.fetched_at) ||
    !finite(now.getTime()) ||
    Date.parse(evidence.fetched_at) > now.getTime() + RULES.thresholds.future_tolerance_ms ||
    now.getTime() - Date.parse(evidence.fetched_at) > RULES.thresholds.freshness_ms
  )
    return 'WEATHER_UNUSABLE';
  if (
    !evidence.point ||
    !finite(evidence.point.latitude) ||
    !finite(evidence.point.longitude) ||
    !finite(activity.latitude) ||
    !finite(activity.longitude) ||
    Math.abs(activity.latitude) > 90 ||
    Math.abs(activity.longitude) > 180 ||
    Number(activity.latitude.toFixed(2)) !== evidence.point.latitude ||
    Number(activity.longitude.toFixed(2)) !== evidence.point.longitude
  )
    return 'WEATHER_LOCATION_MISMATCH';
  if (
    typeof evidence.timezone !== 'string' ||
    !localDay(evidence.fetched_at, evidence.timezone) ||
    (activity.starts_at &&
      (!validStamp(activity.starts_at) ||
        localDay(activity.starts_at, evidence.timezone) !== activity.day_key))
  )
    return 'WEATHER_TIMEZONE_MISMATCH';
  if (
    !['DAY', 'HOURLY'].includes(evidence.scope) ||
    !Array.isArray(evidence.samples) ||
    !evidence.samples.length
  )
    return 'WEATHER_UNUSABLE';
  if (
    evidence.scope === 'HOURLY' &&
    (!validStamp(activity.starts_at) ||
      !validStamp(activity.ends_at) ||
      Date.parse(activity.starts_at) >= Date.parse(activity.ends_at))
  )
    return 'WEATHER_VISIT_TIME_UNAVAILABLE';
  return null;
}

function matches(ruleId: string, sample: WeatherSample, activity: ResolvedActivity): boolean {
  const thresholds = RULES.thresholds;
  switch (ruleId) {
    case 'W01_UV':
      return finite(sample.uv_index) && sample.uv_index >= thresholds.uv_min;
    case 'W02_HEAT':
      return (
        sample.heat_alert === true ||
        (finite(sample.feels_like_c) && sample.feels_like_c >= thresholds.heat_feels_like_c_min)
      );
    case 'W03_RAIN':
      return (
        sample.rain === true ||
        (finite(sample.rain_probability) &&
          sample.rain_probability >= thresholds.rain_probability_min &&
          sample.rain_probability <= 1)
      );
    case 'W04_COLD':
      return finite(sample.feels_like_c) && sample.feels_like_c <= thresholds.cold_feels_like_c_max;
    case 'W05_WIND':
      return finite(sample.wind_kmh) && sample.wind_kmh >= thresholds.wind_kmh_min;
    case 'W06_FOG':
      return (
        activity.category === 'trailhead' &&
        (sample.fog === true ||
          (finite(sample.visibility_m) &&
            sample.visibility_m >= 0 &&
            sample.visibility_m <= thresholds.visibility_m_max))
      );
    case 'W08_SNOW':
      return sample.snow_or_ice === true;
    default:
      return false;
  }
}

function sampleSpan(activity: ResolvedActivity, sample: WeatherSample): Span[] {
  if (
    !validStamp(sample.start_at) ||
    !validStamp(sample.end_at) ||
    Date.parse(sample.start_at) >= Date.parse(sample.end_at)
  )
    return [];
  return intersect(
    [{ start: Date.parse(sample.start_at), end: Date.parse(sample.end_at) }],
    [{ start: Date.parse(activity.starts_at!), end: Date.parse(activity.ends_at!) }],
  );
}

function candidate(
  rule: Rule,
  activity: ResolvedActivity,
  evidence?: WeatherEvidence,
  spans: Span[] = [],
  sourceRuleIds: string[] = [],
): Candidate {
  return {
    rule,
    spans: merge(spans),
    notice: {
      activity_id: activity.id,
      rule_id: rule.id,
      advice_type: rule.advice_type,
      requirement: 'RECOMMENDED',
      title: rule.title,
      message: evidence
        ? evidence.scope === 'DAY'
          ? rule.daily_message!
          : (rule.hourly_message ?? rule.message)
        : rule.message,
      priority: rule.priority,
      day_key: activity.day_key,
      weather_scope: evidence?.scope ?? null,
      source_rule_ids: [...new Set(sourceRuleIds)].sort(),
      ...(evidence
        ? {
            weather_evidence: {
              provider: evidence.provider,
              fetched_at: evidence.fetched_at,
              forecast_timezone: evidence.timezone,
              point: { ...evidence.point },
              intervals: intervals(spans),
            },
          }
        : {}),
    },
  };
}

/** Evaluate every source first. Suppression never changes the source predicate inputs. */
function weatherCandidates(activity: ResolvedActivity, evidence: WeatherEvidence): Candidate[] {
  const sources = new Map<string, Candidate>();
  for (const rule of RULES.base_rules.filter((entry) => entry.kind === 'WEATHER')) {
    if (rule.id === 'W07_WET_COLD') continue;
    const matching = evidence.samples.filter(
      (sample) => sample && typeof sample === 'object' && matches(rule.id, sample, activity),
    );
    const spans =
      evidence.scope === 'HOURLY'
        ? merge(matching.flatMap((sample) => sampleSpan(activity, sample)))
        : [];
    if (evidence.scope === 'HOURLY' ? spans.length > 0 : matching.length > 0)
      sources.set(rule.id, candidate(rule, activity, evidence, spans));
  }
  if (evidence.scope !== 'HOURLY') return [...sources.values()];
  const rain = sources.get('W03_RAIN');
  const cold = sources.get('W04_COLD');
  if (rain && cold) {
    const spans = intersect(rain.spans, cold.spans);
    if (spans.length) {
      const rule = RULES.base_rules.find((entry) => entry.id === 'W07_WET_COLD')!;
      sources.set(
        rule.id,
        candidate(rule, activity, evidence, spans, [rain.rule.id, cold.rule.id]),
      );
    }
  }
  const composites: Candidate[] = [];
  for (const rule of RULES.composite_rules) {
    const required = rule.requires!.map((id) => sources.get(id));
    if (required.some((entry) => !entry)) continue;
    const matched = required as Candidate[];
    const spans = matched
      .slice(1)
      .reduce((found, entry) => intersect(found, entry.spans), matched[0]!.spans);
    if (spans.length)
      composites.push(
        candidate(
          rule,
          activity,
          evidence,
          spans,
          matched.flatMap((entry) => [entry.rule.id, ...entry.notice.source_rule_ids]),
        ),
      );
  }
  return [...sources.values(), ...composites];
}

function applySupersedes(candidates: Candidate[]): Notice[] {
  const ordered = [...candidates].sort((a, b) => compareNotices(a.notice, b.notice));
  const byId = new Map(ordered.map((entry) => [entry.rule.id, entry]));
  for (const chosen of ordered) {
    if (chosen.notice.weather_scope !== 'HOURLY' || !chosen.spans.length) continue;
    for (const id of chosen.rule.supersedes) {
      const source = byId.get(id);
      if (source?.notice.weather_scope === 'HOURLY')
        source.spans = subtract(source.spans, chosen.spans);
    }
  }
  return ordered
    .filter((entry) => entry.notice.weather_scope !== 'HOURLY' || entry.spans.length)
    .map((entry) => ({
      ...entry.notice,
      ...(entry.notice.weather_evidence
        ? {
            weather_evidence: {
              ...entry.notice.weather_evidence,
              intervals: intervals(entry.spans),
            },
          }
        : {}),
    }));
}

export function evaluateActivity(
  activity: ResolvedActivity,
  evidence?: WeatherEvidence,
  now = new Date(),
): ActivityNotices {
  const category =
    activity.category && Object.hasOwn(RULES.categories, activity.category)
      ? activity.category
      : null;
  const normalized = {
    ...activity,
    category,
    day_key: validDay(activity.day_key) ? activity.day_key : null,
  };
  const categoryRules = new Set(category ? RULES.categories[category]!.rules : []);
  const candidates = RULES.base_rules
    .filter((rule) => categoryRules.has(rule.id))
    .map((rule) => candidate(rule, normalized));
  const warnings: NoticeWarning[] = [];
  if (evidence) {
    const rejection = weatherRejection(normalized, evidence, now);
    if (rejection) warnings.push({ code: rejection, activity_ids: [activity.id] });
    else candidates.push(...weatherCandidates(normalized, evidence));
  }
  const all = applySupersedes(candidates);
  return {
    activity_id: activity.id,
    category,
    day_key: normalized.day_key,
    exposure: activity.exposure,
    all,
    visible: all.slice(0, RULES.visible_limit),
    overflow: all.slice(RULES.visible_limit),
    warnings,
  };
}

export function aggregateNotices(results: ActivityNotices[]): AggregatedNotices {
  const groups = new Map<string, Notice[]>();
  const individual: AggregatedNotices['individual_notices'] = [];
  for (const activity of results)
    for (const notice of activity.all) {
      if (!activity.day_key) {
        individual.push({ activity_id: activity.activity_id, rule_id: notice.rule_id });
        continue;
      }
      const key = JSON.stringify([
        notice.rule_id,
        activity.day_key,
        notice.weather_scope,
        notice.message,
      ]);
      groups.set(key, [...(groups.get(key) ?? []), notice]);
    }
  const shared: SharedNotice[] = [];
  for (const notices of groups.values()) {
    const ids = [...new Set(notices.map((notice) => notice.activity_id))];
    if (ids.length < 2) {
      individual.push(
        ...notices.map((notice) => ({ activity_id: notice.activity_id, rule_id: notice.rule_id })),
      );
      continue;
    }
    const first = notices[0]!;
    const common: Omit<Notice, 'activity_id' | 'weather_evidence'> = {
      rule_id: first.rule_id,
      advice_type: first.advice_type,
      requirement: first.requirement,
      title: first.title,
      message: first.message,
      priority: first.priority,
      day_key: first.day_key,
      weather_scope: first.weather_scope,
      source_rule_ids: first.source_rule_ids,
    };
    shared.push({
      ...common,
      source_rule_ids: [...common.source_rule_ids],
      activity_ids: ids,
      contexts: notices.map((notice) => ({
        activity_id: notice.activity_id,
        weather_evidence: notice.weather_evidence ?? null,
      })),
    });
  }
  const byDay = new Map<string, ActivityNotices[]>();
  for (const activity of results)
    if (activity.day_key)
      byDay.set(activity.day_key, [...(byDay.get(activity.day_key) ?? []), activity]);
  const advisories: AggregatedNotices['advisories'] = [];
  const land = new Set(['temple', 'trailhead', 'nature_area']);
  const water = new Set(['beach', 'water_park']);
  for (const [day, activities] of byDay) {
    const landIds = activities
      .filter((a) => a.category && land.has(a.category))
      .map((a) => a.activity_id);
    const waterIds = activities
      .filter((a) => a.category && water.has(a.category))
      .map((a) => a.activity_id);
    if (landIds.some((id) => waterIds.some((other) => id !== other)))
      advisories.push({
        advisory_type: 'CHANGE_OF_CLOTHES',
        advice_type: 'CONDITIONAL',
        requirement: 'RECOMMENDED',
        day_key: day,
        activity_ids: [...new Set([...landIds, ...waterIds])],
        message:
          'Nếu dự định xuống nước trong ngày có nhiều điểm tham quan, nên chuẩn bị đồ bơi và quần áo khô để thay.',
      });
  }
  const warningIds = new Map<string, Set<string>>();
  for (const warning of results.flatMap((activity) => activity.warnings)) {
    const ids = warningIds.get(warning.code) ?? new Set<string>();
    for (const id of warning.activity_ids) ids.add(id);
    warningIds.set(warning.code, ids);
  }
  return {
    rule_version: RULE_VERSION,
    by_activity: results,
    shared_notices: shared,
    individual_notices: individual,
    advisories,
    warnings: [...warningIds].map(([code, ids]) => ({ code, activity_ids: [...ids] })),
  };
}
