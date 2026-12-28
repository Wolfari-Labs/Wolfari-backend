import { geoapifyDresscodeCategory } from './dresscode-v13-policy';
import { POI_CATEGORIES } from '@wolfari/common';
import type { TravelClient } from '../planning/travel.client';
import type { OutfitActivityContext, RecommendationScopeType } from './concept-recommendation';

const categories = new Set<string>(POI_CATEGORIES);
const environments = new Set(['INDOOR', 'OUTDOOR', 'UNKNOWN']);
const weatherTags = new Set(['HOT_SUNNY', 'COLD', 'URBAN_RAIN']);
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const validDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const timestamp = (value: unknown): string | null => {
  const parsed = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : null;
  return parsed && Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
};

function withoutVerifiedContext(activity: OutfitActivityContext): OutfitActivityContext {
  const clean = { ...activity };
  delete clean.verified_category;
  delete clean.verified_environment;
  delete clean.verified_weather;
  delete clean.verified_weather_band;
  return clean;
}

/** The internal RPC receives saved facts only; weather is fetched by Travel, never supplied by a client. */
export function v13WeatherRequest(
  activities: readonly OutfitActivityContext[],
  timezone: string,
  scopeType: RecommendationScopeType,
) {
  return {
    scope_type: scopeType,
    timezone,
    activities: activities
      .filter((activity) => activity.id)
      .map((activity) => {
        const category = geoapifyDresscodeCategory(activity) ?? activity.metadata?.category;
        const environment = activity.metadata?.environment;
        const latitude = activity.latitude == null ? NaN : Number(activity.latitude);
        const longitude = activity.longitude == null ? NaN : Number(activity.longitude);
        return {
          id: activity.id!,
          category: typeof category === 'string' && categories.has(category) ? category : 'other',
          activity_type: activity.activity_type,
          plan_date: validDate(activity.plan_date) ? activity.plan_date : 'UNDATED',
          starts_at: timestamp(activity.starts_at),
          ends_at: timestamp(activity.ends_at),
          environment:
            typeof environment === 'string' && environments.has(environment)
              ? environment
              : 'UNKNOWN',
          ...(activity.provider && activity.provider_place_id
            ? { provider: activity.provider, provider_place_id: activity.provider_place_id }
            : {}),
          ...(Number.isFinite(latitude) &&
          latitude >= -90 &&
          latitude <= 90 &&
          Number.isFinite(longitude) &&
          longitude >= -180 &&
          longitude <= 180
            ? { latitude, longitude }
            : {}),
        };
      }),
  };
}

/** Trust the authenticated Travel response only after checking its scope and forecast provenance. */
export function applyV13WeatherContext(
  activities: readonly OutfitActivityContext[],
  result: unknown,
  now = new Date(),
): OutfitActivityContext[] {
  const clean = activities.map(withoutVerifiedContext);
  const rows = record(result)?.outfit_context;
  if (!Array.isArray(rows) || rows.length > clean.length) return clean;
  const knownIds = new Set(clean.map((activity) => activity.id));
  const contexts = new Map<string, Record<string, unknown>>();
  for (const raw of rows) {
    const row = record(raw);
    if (
      !row ||
      typeof row.activity_id !== 'string' ||
      !knownIds.has(row.activity_id) ||
      contexts.has(row.activity_id)
    )
      return clean;
    contexts.set(row.activity_id, row);
  }
  return clean.map((activity) => {
    const context = activity.id ? contexts.get(activity.id) : undefined;
    if (
      !context ||
      typeof context.category !== 'string' ||
      !categories.has(context.category) ||
      typeof context.environment !== 'string' ||
      !environments.has(context.environment)
    )
      return activity;
    const enriched: OutfitActivityContext = {
      ...activity,
      verified_environment: context.environment as 'INDOOR' | 'OUTDOOR' | 'UNKNOWN',
    };
    if (
      context.category_source === 'POI' ||
      ((context.category_source === 'SAVED' || context.category_source === undefined) &&
        context.category !== 'other')
    )
      enriched.verified_category = context.category;
    const weather = record(context.weather);
    const fetchedAt = timestamp(weather?.fetched_at);
    if (
      context.environment !== 'OUTDOOR' ||
      !weather ||
      !fetchedAt ||
      typeof weather.tag !== 'string' ||
      !weatherTags.has(weather.tag) ||
      weather.source !== 'OPEN_METEO' ||
      !validDate(activity.plan_date) ||
      weather.forecast_date !== activity.plan_date ||
      (weather.stale !== undefined && weather.stale !== false) ||
      (weather.is_mock !== undefined && weather.is_mock !== false) ||
      Date.parse(fetchedAt) > now.getTime() + 60_000 ||
      now.getTime() - Date.parse(fetchedAt) > 3 * 3_600_000
    )
      return enriched;
    enriched.verified_weather = {
      tag: weather.tag,
      source: weather.source,
      fetched_at: fetchedAt,
      forecast_date: activity.plan_date,
      stale: false,
      is_mock: false,
    };
    return enriched;
  });
}

export async function enrichV13OutfitContext(
  activities: readonly OutfitActivityContext[],
  timezone: string,
  scopeType: RecommendationScopeType,
  travel: Pick<TravelClient, 'rankDresscode'> | undefined,
  correlationId: string,
  now = new Date(),
): Promise<OutfitActivityContext[]> {
  const clean = activities.map(withoutVerifiedContext);
  if (!travel || !clean.length) return clean;
  try {
    const response = await travel.rankDresscode(
      { context_json: JSON.stringify(v13WeatherRequest(clean, timezone, scopeType)) },
      correlationId,
    );
    return applyV13WeatherContext(clean, JSON.parse(response.result_json), now);
  } catch {
    // Catalog browsing remains available when Travel/provider or its additive context is unavailable.
    return clean;
  }
}
