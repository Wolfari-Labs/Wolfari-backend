import { Injectable } from '@nestjs/common';
import { isCalendarDate, isPoiCategory, StructuredLogger } from '@wolfari/common';
import { DatabaseProvider } from '@wolfari/database';
import { normalizePoint } from '../weather.service';
import { validStamp, type NoticeWarning, type ResolvedActivity } from './domain';
import {
  aggregateNotices,
  classifyExposure,
  evaluateActivity,
  resolvePlaceCategory,
} from './engine';
import { ClothingNoticesWeatherAdapter } from './weather.adapter';

type SnapshotActivity = {
  id: string;
  category_candidates: string[];
  plan_date: string | null;
  starts_at: string | null;
  ends_at: string | null;
  latitude: number | null;
  longitude: number | null;
  provider: string | null;
  provider_place_id: string | null;
};
type Context = { timezone: string; activities: SnapshotActivity[] };
type Poi = {
  wolfari_key: string;
  category: string;
  indoor: boolean | null;
  latitude: string | number;
  longitude: string | number;
  moved?: { latitude: number; longitude: number } | null;
  source_dataset: string;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIVITY_FIELDS = new Set([
  'id',
  'category_candidates',
  'plan_date',
  'starts_at',
  'ends_at',
  'latitude',
  'longitude',
  'provider',
  'provider_place_id',
]);
const invalid = (): never => {
  throw new Error('VALIDATION_FAILED');
};
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
const stamp = (value: unknown) => value === null || validStamp(value);

/** Validates only authoritative Trip context, never a client-authored activity model. */
export function parseClothingNoticesContext(raw: unknown): Context {
  const input = object(raw);
  if (Object.keys(input).some((key) => !['timezone', 'activities'].includes(key))) invalid();
  if (typeof input.timezone !== 'string' || input.timezone.length > 100) invalid();
  let calendar: Intl.DateTimeFormat;
  try {
    calendar = new Intl.DateTimeFormat('en-CA', {
      timeZone: input.timezone as string,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    return invalid();
  }
  if (!Array.isArray(input.activities) || input.activities.length > 200) invalid();
  const activities = (input.activities as unknown[]).map((value): SnapshotActivity => {
    const activity = object(value);
    if (Object.keys(activity).some((key) => !ACTIVITY_FIELDS.has(key))) invalid();
    if (typeof activity.id !== 'string' || !UUID.test(activity.id)) invalid();
    if (
      !Array.isArray(activity.category_candidates) ||
      activity.category_candidates.length > 35 ||
      activity.category_candidates.some((category) => !isPoiCategory(category))
    )
      invalid();
    if (activity.plan_date !== null && !isCalendarDate(activity.plan_date)) invalid();
    if (!stamp(activity.starts_at) || !stamp(activity.ends_at)) invalid();
    if (
      activity.starts_at !== null &&
      activity.ends_at !== null &&
      Date.parse(activity.ends_at as string) <= Date.parse(activity.starts_at as string)
    )
      invalid();
    for (const [field, maximum] of [
      ['latitude', 90],
      ['longitude', 180],
    ] as const) {
      const coordinate = activity[field];
      if (
        coordinate !== null &&
        (typeof coordinate !== 'number' ||
          !Number.isFinite(coordinate) ||
          Math.abs(coordinate) > maximum)
      )
        invalid();
    }
    for (const [field, maximum] of [
      ['provider', 50],
      ['provider_place_id', 2048],
    ] as const) {
      const text = activity[field];
      if (text !== null && (typeof text !== 'string' || !text.length || text.length > maximum))
        invalid();
    }
    if (activity.starts_at !== null) {
      const parts = calendar.formatToParts(new Date(activity.starts_at as string));
      const part = (type: Intl.DateTimeFormatPartTypes) =>
        parts.find((entry) => entry.type === type)!.value;
      if (`${part('year')}-${part('month')}-${part('day')}` !== activity.plan_date) invalid();
    }
    return {
      id: (activity.id as string).toLowerCase(),
      category_candidates: [...new Set(activity.category_candidates as string[])],
      plan_date: activity.plan_date as string | null,
      starts_at: activity.starts_at as string | null,
      ends_at: activity.ends_at as string | null,
      latitude: activity.latitude as number | null,
      longitude: activity.longitude as number | null,
      provider: activity.provider as string | null,
      provider_place_id: activity.provider_place_id as string | null,
    };
  });
  if (new Set(activities.map((activity) => activity.id)).size !== activities.length) invalid();
  return { timezone: input.timezone as string, activities };
}

function samePoint(activity: SnapshotActivity, poi: Poi) {
  try {
    const selected = normalizePoint(activity);
    const catalogue = normalizePoint({
      latitude: Number(poi.latitude),
      longitude: Number(poi.longitude),
    });
    return selected.latitude === catalogue.latitude && selected.longitude === catalogue.longitude;
  } catch {
    return false;
  }
}

export function mergeNoticeWarnings(warnings: NoticeWarning[]): NoticeWarning[] {
  const byCode = new Map<string, Set<string>>();
  for (const warning of warnings) {
    const ids = byCode.get(warning.code) ?? new Set<string>();
    for (const id of warning.activity_ids) ids.add(id);
    byCode.set(warning.code, ids);
  }
  return [...byCode]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, ids]) => ({ code, activity_ids: [...ids] }));
}

@Injectable()
export class ClothingNoticesService {
  private readonly logger = new StructuredLogger('travel-intelligence-service');

  constructor(
    private readonly database: DatabaseProvider,
    private readonly weather: ClothingNoticesWeatherAdapter,
  ) {}

  async evaluate(raw: unknown, now = new Date()) {
    const started = Date.now();
    const context = parseClothingNoticesContext(raw);
    const warnings: NoticeWarning[] = [];
    const keys = [
      ...new Set(
        context.activities.flatMap((activity) =>
          activity.provider === 'WOLFARI' &&
          activity.provider_place_id &&
          activity.provider_place_id.length <= 120
            ? [activity.provider_place_id]
            : [],
        ),
      ),
    ];
    const pois = keys.length
      ? (
          await this.database.query<Poi>(
            `SELECT p.wolfari_key,p.category,p.indoor,p.latitude::text,p.longitude::text,p.source_dataset,
              (SELECT jsonb_build_object('latitude',m->'latitude','longitude',m->'longitude')
               FROM poi_curation_releases r CROSS JOIN jsonb_array_elements(r.manifest->'moved') m
               WHERE r.snapshot_id=s.id AND r.is_active AND m->>'wolfari_key'=p.wolfari_key) AS moved
             FROM pois p JOIN poi_snapshots s ON s.id=p.snapshot_id AND s.is_active
             WHERE p.wolfari_key=ANY($1::text[])`,
            [keys],
          )
        ).rows
      : [];
    // A place whose source pin was wrong is saved in plans with the location its release gives it.
    const byKey = new Map(pois.map((poi) => [poi.wolfari_key, { ...poi, ...poi.moved }]));
    const activities: ResolvedActivity[] = context.activities.map((activity) => {
      const candidate =
        activity.provider === 'WOLFARI' ? byKey.get(activity.provider_place_id ?? '') : undefined;
      const poi = candidate && samePoint(activity, candidate) ? candidate : undefined;
      if (candidate && !poi)
        warnings.push({ code: 'POI_LOCATION_MISMATCH', activity_ids: [activity.id] });
      const resolved = resolvePlaceCategory(
        poi && isPoiCategory(poi.category) ? [poi.category] : activity.category_candidates,
      );
      if (resolved.warning) warnings.push({ code: resolved.warning, activity_ids: [activity.id] });
      // Only explicit curated data is accepted as additional exposure evidence.
      const curatedIndoor = poi?.source_dataset === 'golden' ? poi.indoor : null;
      return {
        id: activity.id,
        category: resolved.category,
        day_key: activity.plan_date,
        exposure: classifyExposure(resolved.category, curatedIndoor),
        starts_at: activity.starts_at,
        ends_at: activity.ends_at,
        latitude: activity.latitude,
        longitude: activity.longitude,
      };
    });
    const found = await this.weather.resolve(activities, context.timezone, now);
    const result = aggregateNotices(
      activities.map((activity) =>
        evaluateActivity(activity, found.evidence.get(activity.id), now),
      ),
    );
    const mergedWarnings = mergeNoticeWarnings([
      ...result.warnings,
      ...warnings,
      ...found.warnings,
    ]);
    this.logger.log({
      event: 'clothing_notices_preview',
      rule_version: '2.1',
      activity_count: activities.length,
      weather_point_count: found.point_count,
      notice_count: result.by_activity.reduce((count, activity) => count + activity.all.length, 0),
      warning_codes: mergedWarnings.map((warning) => warning.code),
      duration_ms: Date.now() - started,
    });
    return { ...result, rule_version: '2.1', warnings: mergedWarnings };
  }
}
