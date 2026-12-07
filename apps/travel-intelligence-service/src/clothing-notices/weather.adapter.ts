import { Injectable } from '@nestjs/common';
import {
  inForecastRange,
  normalizePoint,
  WEATHER_TTL_MS,
  WeatherService,
  type WeatherLookup,
} from '../weather.service';
import { RULES, type NoticeWarning, type ResolvedActivity, type WeatherEvidence } from './domain';

const freshnessMs = Math.min(RULES.thresholds.freshness_ms, WEATHER_TTL_MS);

export const NOTICE_WEATHER_POLICY = Object.freeze({
  provider_timezone: 'Asia/Ho_Chi_Minh',
  resolution: 'DAILY',
  max_points: 8,
  concurrent_points: 4,
  freshness_max_hours: freshnessMs / 3600_000,
});

type Point = ReturnType<typeof normalizePoint>;
type PointGroup = { point: Point; activities: ResolvedActivity[] };

/** Uses the existing provider cache; never supplies missing weather measurements. */
@Injectable()
export class ClothingNoticesWeatherAdapter {
  private readonly inFlight = new Map<string, Promise<WeatherLookup>>();

  constructor(private readonly weather: WeatherService) {}

  private lookup(point: Point, now: Date): Promise<WeatherLookup> {
    const key = `${point.latitude},${point.longitude}`;
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const pending = this.weather.lookup(point, now).finally(() => {
      if (this.inFlight.get(key) === pending) this.inFlight.delete(key);
    });
    this.inFlight.set(key, pending);
    return pending;
  }

  async resolve(activities: ResolvedActivity[], timezone: string, now: Date) {
    const evidence = new Map<string, WeatherEvidence>();
    const warnings: NoticeWarning[] = [];
    const warn = (code: string, rows: ResolvedActivity[]) =>
      warnings.push({ code, activity_ids: rows.map((activity) => activity.id) });
    const points = new Map<string, PointGroup>();
    const providerTimezone = new Intl.DateTimeFormat('en', {
      timeZone: NOTICE_WEATHER_POLICY.provider_timezone,
    }).resolvedOptions().timeZone;
    const tripTimezone = new Intl.DateTimeFormat('en', { timeZone: timezone }).resolvedOptions()
      .timeZone;
    for (const activity of activities) {
      if (activity.exposure !== 'OUTDOOR') continue;
      if (tripTimezone !== providerTimezone) {
        warn('FORECAST_DAY_TIMEZONE_MISMATCH', [activity]);
        continue;
      }
      if (!activity.day_key) {
        warn('WEATHER_DAY_UNAVAILABLE', [activity]);
        continue;
      }
      if (!inForecastRange(activity.day_key, now)) {
        warn('FORECAST_OUT_OF_RANGE', [activity]);
        continue;
      }
      let point: Point;
      try {
        point = normalizePoint({
          latitude: activity.latitude,
          longitude: activity.longitude,
        });
      } catch {
        warn('WEATHER_LOCATION_UNAVAILABLE', [activity]);
        continue;
      }
      const key = `${point.latitude},${point.longitude}`;
      const group = points.get(key) ?? { point, activities: [] };
      group.activities.push(activity);
      points.set(key, group);
    }
    const allPoints = [...points.values()];
    for (const group of allPoints.slice(NOTICE_WEATHER_POLICY.max_points))
      warn('WEATHER_POINT_LIMIT_8', group.activities);
    const selected = allPoints.slice(0, NOTICE_WEATHER_POLICY.max_points);
    for (
      let offset = 0;
      offset < selected.length;
      offset += NOTICE_WEATHER_POLICY.concurrent_points
    ) {
      await Promise.all(
        selected
          .slice(offset, offset + NOTICE_WEATHER_POLICY.concurrent_points)
          .map(async ({ point, activities: groupActivities }) => {
            let found: WeatherLookup;
            try {
              found = await this.lookup(point, now);
            } catch {
              warn('WEATHER_PROVIDER_UNAVAILABLE', groupActivities);
              return;
            }
            const fetched =
              found.fetched_at instanceof Date ? found.fetched_at.getTime() : undefined;
            if (
              found.provider !== 'OPEN_METEO' ||
              found.stale !== false ||
              found.is_mock !== false ||
              fetched === undefined ||
              !Number.isFinite(fetched) ||
              fetched > now.getTime() + RULES.thresholds.future_tolerance_ms ||
              now.getTime() - fetched > freshnessMs
            ) {
              warn('WEATHER_EVIDENCE_REJECTED', groupActivities);
              return;
            }
            if (!(found.days instanceof Map)) {
              warn('WEATHER_EVIDENCE_REJECTED', groupActivities);
              return;
            }
            for (const activity of groupActivities) {
              const day = found.days.get(activity.day_key!);
              if (!day || day.date !== activity.day_key) {
                warn(found.error ? 'WEATHER_PROVIDER_UNAVAILABLE' : 'WEATHER_DAY_UNAVAILABLE', [
                  activity,
                ]);
                continue;
              }
              // Cache hits bypass the provider parser, so validate each field here as well.
              const uv =
                typeof day.uv_index === 'number' &&
                Number.isFinite(day.uv_index) &&
                day.uv_index >= 0
                  ? day.uv_index
                  : undefined;
              const rain =
                typeof day.rain_probability === 'number' &&
                Number.isFinite(day.rain_probability) &&
                day.rain_probability >= 0 &&
                day.rain_probability <= 1
                  ? day.rain_probability
                  : undefined;
              if (
                (day.uv_index !== undefined && uv === undefined) ||
                (day.rain_probability !== undefined && rain === undefined)
              )
                warn('WEATHER_FIELD_INVALID', [activity]);
              if (uv === undefined && rain === undefined) {
                warn('WEATHER_FIELDS_UNAVAILABLE', [activity]);
                continue;
              }
              evidence.set(activity.id, {
                scope: 'DAY',
                provider: found.provider,
                fetched_at: new Date(fetched).toISOString(),
                stale: false,
                is_mock: false,
                day_key: activity.day_key!,
                point,
                timezone: NOTICE_WEATHER_POLICY.provider_timezone,
                samples: [
                  {
                    ...(uv === undefined ? {} : { uv_index: uv }),
                    ...(rain === undefined ? {} : { rain_probability: rain }),
                  },
                ],
              });
            }
          }),
      );
    }
    return { evidence, warnings, point_count: selected.length };
  }
}
