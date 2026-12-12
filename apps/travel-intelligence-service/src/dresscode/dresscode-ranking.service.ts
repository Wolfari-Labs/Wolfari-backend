import { Injectable } from '@nestjs/common';
import { DatabaseProvider } from '@wolfari/database';
import { inForecastRange, normalizePoint, WeatherService } from '../weather.service';
import { parseRankingContext, rankDresscode, type Catalogue, type ScoringModel } from './ranking';
import { type Color, type Evidence, type EvidenceSource } from './palette';

type Poi = { wolfari_key: string; category: string; indoor: boolean | null };
const URBAN_CATEGORIES = new Set([
  'historic',
  'old_quarter',
  'market',
  'walking_street',
  'restaurant',
  'food_street',
  'cafe',
  'bar_nightlife',
  'shopping',
  'transport_hub',
  'traveler_service',
]);

@Injectable()
export class DresscodeRankingService {
  constructor(
    private readonly database: DatabaseProvider,
    private readonly weather: WeatherService,
  ) {}

  private catalogue(modelVersion?: string): Promise<Catalogue> {
    return this.database.withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const model = (
        await client.query<ScoringModel>(
          `SELECT model_version,beta_d::float8,beta_w::float8,method
         FROM dresscode_scoring_models
         WHERE status='approved' AND ($1::text IS NULL AND is_active OR model_version=$1)
         ORDER BY created_at DESC LIMIT 1`,
          [modelVersion ?? null],
        )
      ).rows[0];
      if (!model)
        throw new Error(modelVersion ? 'VALIDATION_FAILED' : 'DRESSCODE_MODEL_UNAVAILABLE');
      const colors = (
        await client.query<Color>(
          `SELECT id,name_vi,hex,hex_source_url,palette_version
         FROM dresscode_colors WHERE status<>'retired' ORDER BY id`,
        )
      ).rows;
      const sources = (
        await client.query<EvidenceSource>(
          `SELECT id,source_name,source_url,source_type,applicability,
         CASE WHEN reviewed_at IS NULL THEN NULL ELSE to_char(reviewed_at AT TIME ZONE 'UTC',
         'YYYY-MM-DD"T"HH24:MI:SS"Z"') END AS reviewed_at,status
         FROM dresscode_sources ORDER BY id`,
        )
      ).rows;
      const context_evidence = (
        await client.query<Evidence>(
          `SELECT category AS context_key,activity_type,color_id,priority,evidence_level,
         source_id,'GENERAL'::text AS purpose,status FROM dresscode_context_evidence
         ORDER BY category,color_id,source_id`,
        )
      ).rows;
      const weather_evidence = (
        await client.query<Evidence>(
          `SELECT weather_tag AS context_key,NULL::text AS activity_type,color_id,priority,
         evidence_level,source_id,purpose,status FROM dresscode_weather_evidence
         ORDER BY weather_tag,color_id,source_id`,
        )
      ).rows;
      if (!colors.length) throw new Error('DRESSCODE_PALETTE_UNAVAILABLE');
      return { model, colors, sources, context_evidence, weather_evidence };
    });
  }

  async rank(raw: Record<string, unknown>, now = new Date()) {
    if (!Array.isArray(raw.activities) || raw.activities.length > 500)
      throw new Error('VALIDATION_FAILED');
    const timezone = raw.timezone ?? 'Asia/Ho_Chi_Minh';
    let localClock: Intl.DateTimeFormat;
    if (typeof timezone !== 'string' || timezone.length > 100) throw new Error('VALIDATION_FAILED');
    try {
      localClock = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        hour: '2-digit',
        hourCycle: 'h23',
      });
    } catch {
      throw new Error('VALIDATION_FAILED');
    }
    const providerTimezone = 'Asia/Ho_Chi_Minh';
    const providerCalendar = new Intl.DateTimeFormat('en-CA', {
      timeZone: providerTimezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const providerClock = new Intl.DateTimeFormat('en-US', {
      timeZone: providerTimezone,
      hour: '2-digit',
      hourCycle: 'h23',
    });
    const activities: Record<string, unknown>[] = raw.activities.map(
      (a): Record<string, unknown> => {
        if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error('VALIDATION_FAILED');
        // Weather must come from the server provider, including when a direct internal caller sends it.
        return { ...(a as Record<string, unknown>), weather: undefined };
      },
    );
    const keys = [
      ...new Set(
        activities.flatMap((a) =>
          a.provider === 'WOLFARI' &&
          typeof a.provider_place_id === 'string' &&
          a.provider_place_id.length <= 120
            ? [a.provider_place_id]
            : [],
        ),
      ),
    ];
    const pois = keys.length
      ? (
          await this.database.query<Poi>(
            `SELECT p.wolfari_key,p.category,p.indoor FROM pois p
       JOIN poi_snapshots s ON s.id=p.snapshot_id AND s.is_active
       WHERE p.wolfari_key=ANY($1::text[])`,
            [keys],
          )
        ).rows
      : [];
    const byKey = new Map(pois.map((p) => [p.wolfari_key, p]));
    const resolvedPoiIds = new Set<string>();
    for (const a of activities) {
      const poi = a.provider === 'WOLFARI' ? byKey.get(String(a.provider_place_id)) : undefined;
      if (poi) {
        resolvedPoiIds.add(String(a.id));
        a.category = poi.category;
        if (poi.indoor !== null) a.environment = poi.indoor ? 'INDOOR' : 'OUTDOOR';
      }
    }
    const context = parseRankingContext({ ...raw, activities });
    const catalogue = await this.catalogue(context.model_version);
    const points = new Map<
      string,
      { point: { latitude: number; longitude: number }; ids: string[] }
    >();
    for (const a of context.activities) {
      if (a.environment !== 'OUTDOOR' || !inForecastRange(a.plan_date, now)) continue;
      const original = activities.find((item) => item.id === a.id)!;
      try {
        const point = normalizePoint({
          latitude: original.latitude,
          longitude: original.longitude,
        });
        const key = `${point.latitude},${point.longitude}`;
        const group = points.get(key) ?? { point, ids: [] };
        group.ids.push(a.id);
        points.set(key, group);
      } catch {
        // Missing/outside-provider coordinates retain missing weather; never assume a sunny day.
      }
    }
    const providerWarnings: string[] = [];
    if (points.size > 8) providerWarnings.push('WEATHER_POINT_LIMIT_8');
    // Four concurrent points and at most two batches bound provider work under the RPC budget.
    // Nearby activities share one cached series; a single provider failure keeps other points.
    const wantedPoints = [...points.values()].slice(0, 8);
    for (let offset = 0; offset < wantedPoints.length; offset += 4) {
      await Promise.all(
        wantedPoints.slice(offset, offset + 4).map(async ({ point, ids }) => {
          let found;
          try {
            found = await this.weather.lookup(point, now);
          } catch {
            providerWarnings.push('WEATHER_PROVIDER_UNAVAILABLE');
            return;
          }
          for (const id of ids) {
            const a = context.activities.find((entry) => entry.id === id)!;
            if (a.starts_at && providerCalendar.format(new Date(a.starts_at)) !== a.plan_date) {
              providerWarnings.push('FORECAST_DAY_TIMEZONE_MISMATCH');
              continue;
            }
            const day = found.days.get(a.plan_date);
            if (!day || !found.fetched_at) continue;
            let tag: string | undefined;
            const localHour = a.starts_at
              ? Number(localClock.format(new Date(a.starts_at)))
              : undefined;
            const providerHour = a.starts_at
              ? Number(providerClock.format(new Date(a.starts_at)))
              : undefined;
            const daytime =
              localHour !== undefined &&
              localHour >= 6 &&
              localHour < 18 &&
              providerHour !== undefined &&
              providerHour >= 6 &&
              providerHour < 18;
            // The daily API has no sky/fog/snow measurement: those tags are never inferred.
            if (day.temperature_max_c >= 30 && (day.uv_index ?? 0) >= 6 && daytime)
              tag = 'HOT_SUNNY';
            else if (day.temperature_min_c <= 18) tag = 'COLD';
            else if (day.rain_probability >= 0.6 && URBAN_CATEGORIES.has(a.category))
              tag = 'URBAN_RAIN';
            if (day.temperature_max_c >= 30 && (day.uv_index ?? 0) >= 6 && !daytime)
              providerWarnings.push('SUNSHINE_TIME_UNGROUNDED');
            if (!tag) {
              providerWarnings.push('WEATHER_NO_DISCRIMINATING_EVIDENCE');
              continue;
            }
            a.weather = {
              tag,
              source: found.provider,
              fetched_at: found.fetched_at.toISOString(),
              forecast_date: day.date,
              stale: found.stale,
              is_mock: found.is_mock,
            };
            providerWarnings.push('DAILY_FORECAST_PROXY');
          }
        }),
      );
    }
    const result = rankDresscode(context, catalogue, now);
    return {
      ...result,
      // Additive server-grounded facts for the style recommender. Color scoring remains independent.
      outfit_context: context.activities.map((activity) => ({
        activity_id: activity.id,
        category: activity.category,
        category_source: resolvedPoiIds.has(activity.id)
          ? 'POI'
          : activity.category === 'other' ? 'UNKNOWN' : 'SAVED',
        environment: activity.environment,
        weather: activity.weather ?? null,
      })),
      weather_policy: {
        provider: 'OPEN_METEO',
        freshness_max_hours: 3,
        max_points: 8,
        concurrent_points: 4,
        resolution: 'DAILY_FORECAST_PROXY',
        timezone,
        provider_timezone: providerTimezone,
        sunshine_daytime_policy: 'KNOWN_LOCAL_START_06:00_INCLUSIVE_TO_18:00_EXCLUSIVE',
        sunshine_provider_daytime_policy:
          'KNOWN_PROVIDER_LOCAL_START_06:00_INCLUSIVE_TO_18:00_EXCLUSIVE',
        hot_sunny_min_c: 30,
        hot_sunny_min_uv: 6,
        cold_min_c_lte: 18,
        urban_rain_probability_gte: 0.6,
      },
      warnings: [...new Set([...result.warnings, ...providerWarnings])],
    };
  }
}
