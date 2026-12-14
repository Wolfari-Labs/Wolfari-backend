import { Injectable } from '@nestjs/common';
import type { TravelV1, TripV1 } from '@wolfari/contracts/grpc';
import { DatabaseProvider } from '@wolfari/database';
import { fail, MAX_INT32, uuid } from '../trip-common';
import { ACCESS_SQL } from './plan.projection';
import { TravelClient } from './travel.client';

const MAX_TRANSFERS = 40;
const MAX_GAP = 3 * 3600;
const LONG_DAY_MS = 12 * 3600 * 1000;
// Bound both the snapshot and worst-case pair output before building a large gRPC response.
const MAX_ROWS = 20_000;
const MAX_WARNINGS = 10_000;

type Visit = {
  id: string;
  plan_date: string;
  starts_at: Date;
  ends_at: Date;
  past_midnight: boolean;
  selected_location_id: string | null;
  latitude: number | null;
  longitude: number | null;
};
type Snapshot = { plan_version: number } & (Visit | { id: null });
type Transfer = { index: number; warning: TripV1.PlanConflict; gap: number };
type Kind = 'OVERLAP' | 'TIGHT_TRANSFER' | 'PAST_MIDNIGHT' | 'LONG_DAY';
const priority: Record<Kind, number> = {
  OVERLAP: 0,
  TIGHT_TRANSFER: 1,
  PAST_MIDNIGHT: 2,
  LONG_DAY: 3,
};

function seconds(milliseconds: number) {
  const result = Math.round(milliseconds / 1000);
  if (result > MAX_INT32) return fail('RESOURCE_EXHAUSTED', 429);
  return result;
}

@Injectable()
export class PlanConflictsService {
  constructor(
    private readonly database: DatabaseProvider,
    private readonly travel: TravelClient,
  ) {}

  async read(
    request: TripV1.GetPlanConflictsRequest,
    correlation: string,
    deadline: number,
    signal: AbortSignal,
  ): Promise<Required<TripV1.GetPlanConflictsResponse>> {
    const tripId = uuid(request.trip_id);
    const actor = uuid(request.actor_user_id);
    const checkBudget = () => {
      if (signal.aborted || deadline <= Date.now()) return fail('SERVICE_UNAVAILABLE', 503);
    };
    checkBudget();
    // One statement gives membership, revision and timed visits the same snapshot.
    // LEFT JOIN preserves an authorized empty Plan. No connection is held during routing.
    const { rows } = await this.database.query<Snapshot>(
      `SELECT t.plan_version, a.id, a.starts_at, a.ends_at, a.selected_location_id,
         COALESCE(to_char(a.scheduled_date,'YYYY-MM-DD'),
           to_char(a.starts_at AT TIME ZONE t.timezone,'YYYY-MM-DD')) AS plan_date,
         ((a.ends_at - interval '1 microsecond') AT TIME ZONE t.timezone)::date >
           (a.starts_at AT TIME ZONE t.timezone)::date AS past_midnight,
         l.latitude::float8 AS latitude, l.longitude::float8 AS longitude
       FROM (${ACCESS_SQL}) t
       LEFT JOIN activities a ON a.trip_id=t.id AND a.starts_at IS NOT NULL AND a.ends_at IS NOT NULL
       LEFT JOIN selected_locations l ON l.trip_id=t.id AND l.id=a.selected_location_id
       ORDER BY a.starts_at, a.position, a.id
       LIMIT $3`,
      [tripId, actor, MAX_ROWS + 1],
    );
    checkBudget();
    if (!rows.length) return fail('RESOURCE_NOT_FOUND', 404);
    if (rows.length > MAX_ROWS) return fail('RESOURCE_EXHAUSTED', 429);
    const visits = rows.filter((row) => row.id !== null);
    const days = new Map<string, { ids: string[]; planned: number; until: number }>();

    const items: TripV1.PlanConflict[] = [];
    const add = (item: TripV1.PlanConflict) => {
      if (items.length >= MAX_WARNINGS) return fail('RESOURCE_EXHAUSTED', 429);
      items.push(item);
    };
    const indices = new Map<string, number>();
    const legs: TravelV1.TransferLeg[] = [];
    const transfers: Transfer[] = [];
    let checked = true;
    // Compare the whole timeline before grouping by local date. The second activity
    // can start on the next calendar day and still overlap the first one.
    for (const [i, visit] of visits.entries()) {
      const date = visit.plan_date;
      const day = days.get(date) ?? { ids: [], planned: 0, until: -Infinity };
      days.set(date, day);
      day.ids.push(visit.id);
      const start = visit.starts_at.getTime(),
        end = visit.ends_at.getTime();
      day.planned += Math.max(0, end - Math.max(start, day.until));
      day.until = Math.max(day.until, end);
      if (visit.past_midnight)
        add({ kind: 'PAST_MIDNIGHT', plan_date: date, activity_ids: [visit.id] });

      // Rows are sorted by start. Stop at the first disjoint visit (O(n + output)).
      for (let j = i + 1; j < visits.length && visits[j].starts_at.getTime() < end; j++) {
        const other = visits[j];
        add({
          kind: 'OVERLAP',
          plan_date: other.plan_date,
          activity_ids: [visit.id, other.id],
          overlap_seconds: Math.max(
            1,
            seconds(Math.min(end, other.ends_at.getTime()) - other.starts_at.getTime()),
          ),
        });
      }
      const next = visits[i + 1];
      if (
        !next ||
        !visit.selected_location_id ||
        !next.selected_location_id ||
        next.selected_location_id === visit.selected_location_id
      )
        continue;
      const gapMs = next.starts_at.getTime() - end;
      if (gapMs < 0 || gapMs >= MAX_GAP * 1000) continue;
      if (
        visit.latitude == null ||
        visit.longitude == null ||
        next.latitude == null ||
        next.longitude == null
      ) {
        checked = false;
        continue;
      }
      const key = [visit.latitude, visit.longitude, next.latitude, next.longitude].join(',');
      let index = indices.get(key);
      if (index === undefined) {
        if (legs.length === MAX_TRANSFERS) {
          checked = false;
          continue;
        }
        index = legs.length;
        indices.set(key, index);
        legs.push({
          from: { latitude: visit.latitude, longitude: visit.longitude },
          to: { latitude: next.latitude, longitude: next.longitude },
        });
      }
      const gap = seconds(gapMs);
      transfers.push({
        index,
        gap,
        warning: {
          kind: 'TIGHT_TRANSFER',
          plan_date: next.plan_date,
          activity_ids: [visit.id, next.id],
          gap_seconds: gap,
        },
      });
    }
    for (const [date, { planned, ids }] of days) {
      if (planned > LONG_DAY_MS)
        add({
          kind: 'LONG_DAY',
          plan_date: date,
          activity_ids: ids,
          planned_seconds: seconds(planned),
        });
    }

    checkBudget();
    if (legs.length) {
      const durations = await this.travel
        .transferDurations(legs, correlation, deadline, signal)
        .catch(() => []);
      checkBudget();
      if (durations.length !== legs.length) checked = false;
      else
        for (const { index, gap, warning } of transfers) {
          const value = durations[index]?.duration_seconds;
          if (value === undefined || !Number.isInteger(value) || value < 0 || value > MAX_INT32)
            checked = false;
          else if (value > gap) add({ ...warning, travel_seconds: value });
        }
    }
    items.sort(
      (a, b) =>
        a.plan_date!.localeCompare(b.plan_date!) ||
        priority[a.kind as Kind] - priority[b.kind as Kind],
    );
    return { plan_version: rows[0].plan_version, travel_checked: checked, items };
  }
}
