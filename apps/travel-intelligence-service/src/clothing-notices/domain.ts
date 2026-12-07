import { isCalendarDate, POI_CATEGORIES } from '@wolfari/common';
import rawRules from './rules.v2.1.json';

export type Exposure = 'OUTDOOR' | 'INDOOR' | 'MIXED' | 'UNKNOWN';
export type WeatherScope = 'DAY' | 'HOURLY';
export type NoticeWarning = { code: string; activity_ids: string[] };
export type Point = { latitude: number; longitude: number };
export type Interval = { start_at: string; end_at: string };
export type ResolvedActivity = {
  id: string;
  category: string | null;
  day_key: string | null;
  exposure: Exposure;
  starts_at?: string | null;
  ends_at?: string | null;
  latitude?: number | null;
  longitude?: number | null;
};
export type WeatherSample = {
  start_at?: string;
  end_at?: string;
  uv_index?: number;
  feels_like_c?: number;
  rain_probability?: number;
  rain?: boolean;
  wind_kmh?: number;
  visibility_m?: number;
  fog?: boolean;
  snow_or_ice?: boolean;
  heat_alert?: boolean;
};
export type WeatherEvidence = {
  scope: WeatherScope;
  provider: string;
  fetched_at: string;
  stale: boolean;
  is_mock: boolean;
  day_key: string;
  point: Point;
  timezone: string;
  samples: WeatherSample[];
};
export type Notice = {
  activity_id: string;
  rule_id: string;
  advice_type: 'DIRECT' | 'CONDITIONAL';
  requirement: 'RECOMMENDED';
  title: string;
  message: string;
  priority: number;
  day_key: string | null;
  weather_scope: WeatherScope | null;
  source_rule_ids: string[];
  weather_evidence?: {
    provider: string;
    fetched_at: string;
    forecast_timezone: string;
    point: Point;
    intervals: Interval[];
  };
};
export type ActivityNotices = {
  activity_id: string;
  category: string | null;
  day_key: string | null;
  exposure: Exposure;
  all: Notice[];
  visible: Notice[];
  overflow: Notice[];
  warnings: NoticeWarning[];
};
export type SharedNotice = Omit<Notice, 'activity_id' | 'weather_evidence'> & {
  activity_ids: string[];
  contexts: { activity_id: string; weather_evidence: Notice['weather_evidence'] | null }[];
};
export type Advisory = {
  advisory_type: 'CHANGE_OF_CLOTHES';
  advice_type: 'CONDITIONAL';
  requirement: 'RECOMMENDED';
  day_key: string;
  activity_ids: string[];
  message: string;
};
export type AggregatedNotices = {
  rule_version: string;
  by_activity: ActivityNotices[];
  shared_notices: SharedNotice[];
  individual_notices: { activity_id: string; rule_id: string }[];
  advisories: Advisory[];
  warnings: NoticeWarning[];
};
export type Rule = {
  id: string;
  kind: 'CATEGORY' | 'WEATHER' | 'COMPOSITE';
  title: string;
  message: string;
  advice_type: 'DIRECT' | 'CONDITIONAL';
  priority: number;
  supersedes: string[];
  requires?: string[];
  hourly_message?: string;
  daily_message?: string | null;
};
export type RuleConfiguration = {
  version: string;
  visible_limit: number;
  thresholds: {
    uv_min: number;
    heat_feels_like_c_min: number;
    cold_feels_like_c_max: number;
    rain_probability_min: number;
    wind_kmh_min: number;
    visibility_m_max: number;
    freshness_ms: number;
    future_tolerance_ms: number;
  };
  retired: string[];
  categories: Record<string, { rules: string[]; exposure: Exposure }>;
  base_rules: Rule[];
  composite_rules: Rule[];
};

export const ACTIVE_BASE_IDS = [
  'C01_TEMPLE',
  'A01_CAVE',
  'A02_WATER_PARK',
  'A03_SWIM',
  'A04_WET',
  'A05_TREK',
  'A06_TERRAIN',
  'A07_CAMP',
  'A08_INSECT',
  'A09_RIDE',
  'A10_CRAFT',
  'A11_SPORT',
  'A12_PLAY',
  'W01_UV',
  'W02_HEAT',
  'W03_RAIN',
  'W04_COLD',
  'W05_WIND',
  'W06_FOG',
  'W07_WET_COLD',
  'W08_SNOW',
] as const;
export const ACTIVE_COMPOSITE_IDS = ['X02_RAIN_COLD_WIND', 'X04_COLD_WIND', 'X06_HEAT_UV'] as const;
export const RETIRED_IDS = [
  'A13_WALK',
  'A14_SWIM_VIS',
  'X01_CAVE_TREK',
  'X03_HEAT_UV_INSECT',
  'X05_HEAT_INSECT',
] as const;
const EXPOSURES = new Set<Exposure>(['OUTDOOR', 'INDOOR', 'MIXED', 'UNKNOWN']);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const stringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');
const sameSet = (value: string[], expected: readonly string[]) =>
  value.length === expected.length &&
  new Set(value).size === value.length &&
  expected.every((item) => value.includes(item));
const invalid = (): never => {
  throw new Error('CLOTHING_NOTICE_RULES_INVALID');
};

/** Deployment configuration is validated before any request is served. */
export function validateRules(value: unknown): RuleConfiguration {
  if (
    !isRecord(value) ||
    value.version !== '2.1' ||
    value.visible_limit !== 3 ||
    !stringArray(value.retired) ||
    !sameSet(value.retired, RETIRED_IDS) ||
    !isRecord(value.thresholds) ||
    !isRecord(value.categories) ||
    !sameSet(Object.keys(value.categories), POI_CATEGORIES) ||
    !Array.isArray(value.base_rules) ||
    !Array.isArray(value.composite_rules)
  )
    return invalid();
  const thresholds = value.thresholds;
  const thresholdKeys = [
    'uv_min',
    'heat_feels_like_c_min',
    'cold_feels_like_c_max',
    'rain_probability_min',
    'wind_kmh_min',
    'visibility_m_max',
    'freshness_ms',
    'future_tolerance_ms',
  ];
  if (
    !sameSet(Object.keys(thresholds), thresholdKeys) ||
    thresholdKeys.some(
      (key) => typeof thresholds[key] !== 'number' || !Number.isFinite(thresholds[key]),
    ) ||
    Number(thresholds.uv_min) < 0 ||
    Number(thresholds.rain_probability_min) < 0 ||
    Number(thresholds.rain_probability_min) > 1 ||
    Number(thresholds.wind_kmh_min) < 0 ||
    Number(thresholds.visibility_m_max) < 0 ||
    Number(thresholds.freshness_ms) <= 0 ||
    Number(thresholds.future_tolerance_ms) < 0 ||
    Number(thresholds.cold_feels_like_c_max) >= Number(thresholds.heat_feels_like_c_min)
  )
    return invalid();
  const all = [...value.base_rules, ...value.composite_rules];
  const allowed = new Set<string>([...ACTIVE_BASE_IDS, ...ACTIVE_COMPOSITE_IDS]);
  for (const raw of all) {
    if (
      !isRecord(raw) ||
      typeof raw.id !== 'string' ||
      !allowed.has(raw.id) ||
      !['CATEGORY', 'WEATHER', 'COMPOSITE'].includes(String(raw.kind)) ||
      typeof raw.title !== 'string' ||
      !raw.title.trim() ||
      typeof raw.message !== 'string' ||
      !raw.message.trim() ||
      raw.advice_type !== (raw.id === 'C01_TEMPLE' ? 'DIRECT' : 'CONDITIONAL') ||
      !Number.isInteger(raw.priority) ||
      !stringArray(raw.supersedes) ||
      raw.supersedes.some((id) => !allowed.has(id) || id === raw.id)
    )
      return invalid();
    if (raw.id.startsWith('W')) {
      if (
        raw.kind !== 'WEATHER' ||
        typeof raw.hourly_message !== 'string' ||
        !raw.hourly_message.trim() ||
        (raw.id === 'W07_WET_COLD'
          ? raw.daily_message !== null
          : typeof raw.daily_message !== 'string' || !raw.daily_message.trim())
      )
        return invalid();
    } else if (raw.id.startsWith('X')) {
      if (
        raw.kind !== 'COMPOSITE' ||
        !stringArray(raw.requires) ||
        raw.requires.length !== 2 ||
        new Set(raw.requires).size !== 2 ||
        raw.requires.some((id) => !ACTIVE_BASE_IDS.includes(id as (typeof ACTIVE_BASE_IDS)[number]))
      )
        return invalid();
    } else if (raw.kind !== 'CATEGORY') return invalid();
  }
  if (
    !sameSet(
      value.base_rules.map((rule) => String(rule.id)),
      ACTIVE_BASE_IDS,
    ) ||
    !sameSet(
      value.composite_rules.map((rule) => String(rule.id)),
      ACTIVE_COMPOSITE_IDS,
    )
  )
    return invalid();
  for (const entry of Object.values(value.categories)) {
    if (
      !isRecord(entry) ||
      !EXPOSURES.has(entry.exposure as Exposure) ||
      !stringArray(entry.rules) ||
      new Set(entry.rules).size !== entry.rules.length ||
      entry.rules.some((id) => !allowed.has(id) || !/^[CA]/.test(id))
    )
      return invalid();
  }
  // A supersedes cycle would otherwise erase every candidate involved.
  const byId = new Map(all.map((rule) => [String(rule.id), rule]));
  function visit(id: string, path: Set<string>) {
    if (path.has(id)) return invalid();
    const next = new Set(path).add(id);
    for (const child of byId.get(id)!.supersedes as string[]) visit(child, next);
  }
  for (const id of allowed) visit(id, new Set());
  return value as unknown as RuleConfiguration;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export const RULES = deepFreeze(validateRules(rawRules));
export const RULE_VERSION = RULES.version;

/** Only canonical, server-held place categories are eligible; no name/type inference. */
export function resolvePlaceCategory(candidates: unknown): {
  category: string | null;
  warning?: string;
} {
  const known = new Set(
    (Array.isArray(candidates) ? candidates : [])
      .filter((value): value is string => typeof value === 'string')
      .map((value) => value.trim().toLowerCase())
      .filter((value) => Object.hasOwn(RULES.categories, value)),
  );
  if (known.size === 1) return { category: [...known][0]! };
  return {
    category: null,
    warning: known.size > 1 ? 'CATEGORY_AMBIGUOUS' : 'CATEGORY_UNAVAILABLE',
  };
}

/** curatedIndoor must be supplied only after the service has verified POI provenance. */
export function classifyExposure(
  category: string | null,
  curatedIndoor?: boolean | null,
): Exposure {
  const configured = category ? (RULES.categories[category]?.exposure ?? 'UNKNOWN') : 'UNKNOWN';
  if (configured === 'INDOOR' || curatedIndoor === true) return 'INDOOR';
  if (curatedIndoor === false) return 'OUTDOOR';
  return configured;
}

export function validDay(value: unknown): value is string {
  return isCalendarDate(value);
}

export function validStamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
      value,
    ) &&
    isCalendarDate(value.slice(0, 10)) &&
    Number.isFinite(Date.parse(value))
  );
}
