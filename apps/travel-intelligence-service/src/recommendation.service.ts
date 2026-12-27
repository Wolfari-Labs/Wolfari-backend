import { Injectable } from '@nestjs/common';
import { dayAnchors } from '@wolfari/common';
import { DatabaseProvider } from '@wolfari/database';
import { TravelV1, TripV1 } from '@wolfari/contracts/grpc';
import { createHash } from 'node:crypto';
import {
  DEFAULT_THRESHOLDS,
  recommend,
  RULE_VERSION,
  tripDates,
  type Proposal,
  type RecommendationType,
  type Thresholds,
} from './dss/rules';
import {
  inForecastRange,
  normalizePoint,
  WeatherService,
  type DailyWeather,
  type WeatherLookup,
} from './weather.service';

const TYPES: readonly RecommendationType[] = ['PACKING', 'DRESS_CODE', 'ALL'];
const MAX_ACTIVITIES = 500;
const MAX_POINTS = 8; // a long multi-city trip still costs at most 8 forecast lookups

/** Admin-tunable thresholds (provider_configs, provider/module DSS); bad values fall back. */
export function thresholdsFrom(config: unknown): Thresholds {
  const c = (config && typeof config === 'object' ? config : {}) as Record<string, unknown>;
  const pick = (key: keyof Thresholds, lo: number, hi: number) => {
    const v = c[key];
    return typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi
      ? v
      : DEFAULT_THRESHOLDS[key];
  };
  return {
    coldMaxC: pick('coldMaxC', -20, 35),
    uvMin: pick('uvMin', 1, 15),
    walkingPerDay: pick('walkingPerDay', 1, 20),
  };
}

/**
 * The point whose forecast stands for each day, by the same rule as the Plan's day_anchors.
 * A day without a known place has no weather; another day's city is never used in its stead.
 */
export function dayPoints(plan: TripV1.PlanSnapshot) {
  const out = new Map<string, { latitude: number; longitude: number }>();
  const millis = (ts: { seconds?: string | number } | undefined) =>
    ts?.seconds ? Number(ts.seconds) * 1000 : null;
  const starts_at = millis(plan.start_at);
  if (starts_at === null) return out;
  const locations = new Map((plan.selected_locations ?? []).map((l) => [l.id ?? '', l]));
  const anchors = dayAnchors({
    timezone: plan.timezone || 'Asia/Ho_Chi_Minh',
    starts_at,
    ends_at: millis(plan.end_at) ?? starts_at,
    activities: (plan.activities ?? []).map((a) => ({
      id: a.id ?? '',
      activity_type: a.activity_type ?? '',
      selected_location_id: a.selected_location_id ?? null,
      starts_at: millis(a.starts_at),
      ends_at: millis(a.ends_at),
      scheduled_date: a.scheduled_date ?? null,
      position: a.position ?? 0,
    })),
    locations: [...locations].map(([id, l]) => ({
      id,
      latitude: l.coordinates?.latitude ?? null,
      longitude: l.coordinates?.longitude ?? null,
      category: l.category ?? null,
    })),
  });
  for (const { plan_date, selected_location_id } of anchors) {
    const point = selected_location_id && locations.get(selected_location_id)?.coordinates;
    if (!point) continue;
    try {
      out.set(plan_date, normalizePoint(point));
    } catch {
      /* outside Vietnam: no forecast for that day */
    }
  }
  return out;
}

function toProto(p: Proposal): TravelV1.ProposalItem {
  return {
    id: p.id,
    ...(p.packing_item
      ? {
          packing_item: {
            id: '',
            ...p.packing_item,
            source: TripV1.EntitySource.ENTITY_SOURCE_DSS,
          },
        }
      : {}),
    ...(p.dress_code
      ? {
          dress_code: {
            id: '',
            ...p.dress_code,
            ...(p.date ? { plan_date: p.date } : {}),
            source: TripV1.EntitySource.ENTITY_SOURCE_DSS,
          },
        }
      : {}),
    reason: p.reasons.join('\n'),
    rule_ids: p.rule_ids,
    warnings: p.warnings,
    ...(p.condition ? { condition: p.condition } : {}),
  };
}

@Injectable()
export class RecommendationService {
  constructor(
    private readonly database: DatabaseProvider,
    private readonly weather: WeatherService,
  ) {}

  private async thresholds(): Promise<Thresholds> {
    const row = (
      await this.database.query<{ enabled: boolean; config: unknown }>(
        "SELECT enabled,config FROM provider_configs WHERE provider='DSS' AND module='DSS'",
      )
    ).rows[0];
    return thresholdsFrom(row?.enabled === false ? {} : row?.config);
  }

  async recommend(
    request: TravelV1.GetRecommendationRequest,
    now = new Date(),
  ): Promise<TravelV1.GetRecommendationResponse> {
    const plan = request.plan;
    const type = request.type as RecommendationType;
    if (!plan?.trip_id || !TYPES.includes(type) || (plan.activities?.length ?? 0) > MAX_ACTIVITIES)
      throw new Error('VALIDATION_FAILED');
    const scope = {
      ...(request.scope?.date ? { date: request.scope.date } : {}),
      activity_ids: request.scope?.activity_ids ?? [],
    };
    const thresholds = await this.thresholds();

    // One forecast per distinct point, only for days the provider covers.
    const points = dayPoints(plan);
    const wanted = [...points].filter(
      ([date]) => (!scope.date || date === scope.date) && inForecastRange(date, now),
    );
    const byPoint = new Map<
      string,
      { point: { latitude: number; longitude: number }; dates: string[] }
    >();
    for (const [date, point] of wanted) {
      const key = `${point.latitude},${point.longitude}`;
      const entry = byPoint.get(key) ?? { point, dates: [] };
      entry.dates.push(date);
      byPoint.set(key, entry);
    }
    const weather = new Map<string, DailyWeather>();
    const lookups: WeatherLookup[] = [];
    for (const { point, dates } of [...byPoint.values()].slice(0, MAX_POINTS)) {
      const found = await this.weather.lookup(point, now);
      lookups.push(found);
      for (const date of dates) {
        const day = found.days.get(date);
        // The rules read the daily numbers only, so hours must not change their input hash.
        if (day) weather.set(date, { ...day, hours: undefined });
      }
    }

    const result = recommend({ plan, weather, type, scope, thresholds });
    const warnings = [...result.warnings];
    if (
      tripDates(plan).some(
        (d) => (!scope.date || d === scope.date) && inForecastRange(d, now) && !points.has(d),
      )
    )
      warnings.push('DAY_LOCATION_UNKNOWN');
    // Days past the 16-day window get no weather rules; say so rather than guess.
    if (tripDates(plan).some((d) => !inForecastRange(d, now)))
      warnings.push('FORECAST_OUT_OF_RANGE');
    const input_hash = createHash('sha256')
      .update(
        JSON.stringify({
          rule: RULE_VERSION,
          plan_version: plan.plan_version,
          type,
          scope,
          thresholds,
          weather: [...weather.values()].sort((a, b) => a.date.localeCompare(b.date)),
        }),
      )
      .digest('hex');
    return {
      proposal: result.proposals.map(toProto),
      rule_version: RULE_VERSION,
      input_hash,
      warnings,
      provider_sources: lookups.map((l) =>
        this.weather.meta(
          l,
          l.days.size
            ? TravelV1.ProviderStatus.PROVIDER_STATUS_SUCCESS
            : TravelV1.ProviderStatus.PROVIDER_STATUS_ERROR,
        ),
      ),
    };
  }
}
