import { Injectable } from '@nestjs/common';
import { straightLineKm } from '@wolfari/common';
import type { TravelV1, TripV1 } from '@wolfari/contracts/grpc';
import { DatabaseProvider } from '@wolfari/database';
import { fail, MAX_INT32, uuid } from '../trip-common';
import { ACCESS_SQL } from './plan.projection';
import { TRANSFER_MODES, TravelClient, type TransferMode } from './travel.client';

const MAX_TRANSFERS = 40;
/** Only explains why a leg over the limit was left out; a long gap alone never skips a leg. */
const LONG_GAP_MS = 3 * 3600 * 1000;
const MAX_UNCHECKED = 50;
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
type UncheckedReason =
  'MISSING_LOCATION' | 'MISSING_COORDINATES' | 'ROUTE_UNAVAILABLE' | 'LEG_LIMIT' | 'LONG_GAP';
type Transfer = {
  from: Visit;
  to: Visit;
  gapMs: number;
  travelSeconds?: number;
  reason?: UncheckedReason;
};
/** Transfers between the same two points share one route; speed is the highest any of them needs. */
type Route = { leg: Required<TravelV1.TransferLeg>; transfers: Transfer[]; speed: number };
type Kind = 'OVERLAP' | 'TIGHT_TRANSFER' | 'PAST_MIDNIGHT' | 'LONG_DAY';
const priority: Record<Kind, number> = {
  OVERLAP: 0,
  TIGHT_TRANSFER: 1,
  PAST_MIDNIGHT: 2,
  LONG_DAY: 3,
};

function travelMode(value: string | undefined): TransferMode {
  if (!value) return 'DRIVING';
  return Object.hasOwn(TRANSFER_MODES, value)
    ? (value as TransferMode)
    : fail('VALIDATION_FAILED', 400);
}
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
    const mode = travelMode(request.travel_mode);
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
    const routes = new Map<string, Route>();
    const transfers: Transfer[] = [];
    // The visit that ends last so far: a short stop inside a longer one is not where the group leaves from.
    let leaving = visits[0]!;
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
      if (!next) continue;
      if (end >= leaving.ends_at.getTime()) leaving = visit;
      const gapMs = next.starts_at.getTime() - leaving.ends_at.getTime();
      // Overlaps are reported above, and staying at one place needs no transfer.
      if (
        gapMs < 0 ||
        (leaving.selected_location_id && leaving.selected_location_id === next.selected_location_id)
      )
        continue;
      const transfer: Transfer = { from: leaving, to: next, gapMs };
      transfers.push(transfer);
      if (!leaving.selected_location_id || !next.selected_location_id) {
        transfer.reason = 'MISSING_LOCATION';
        continue;
      }
      if (
        leaving.latitude == null ||
        leaving.longitude == null ||
        next.latitude == null ||
        next.longitude == null
      ) {
        transfer.reason = 'MISSING_COORDINATES';
        continue;
      }
      const from = { latitude: leaving.latitude, longitude: leaving.longitude };
      const to = { latitude: next.latitude, longitude: next.longitude };
      const key = [from.latitude, from.longitude, to.latitude, to.longitude].join(',');
      const route = routes.get(key) ?? { leg: { from, to }, transfers: [], speed: 0 };
      routes.set(key, route);
      route.transfers.push(transfer);
      route.speed = Math.max(route.speed, straightLineKm(from, to) / Math.max(gapMs, 1000));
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
    // The legs that need the highest speed go first: they are the likeliest to be missed, and
    // Travel answers in this order until its deadline.
    const ranked = [...routes.values()].sort((a, b) => b.speed - a.speed);
    const selected = ranked.slice(0, MAX_TRANSFERS);
    for (const transfer of ranked.slice(MAX_TRANSFERS).flatMap((route) => route.transfers))
      transfer.reason = transfer.gapMs >= LONG_GAP_MS ? 'LONG_GAP' : 'LEG_LIMIT';
    if (selected.length) {
      const durations = await this.travel
        .transferDurations(
          selected.map((route) => route.leg),
          correlation,
          deadline,
          signal,
          mode,
        )
        .catch(() => []);
      checkBudget();
      const complete = durations.length === selected.length;
      for (const [index, route] of selected.entries()) {
        const value = complete ? durations[index]?.duration_seconds : undefined;
        const usable =
          value !== undefined && Number.isInteger(value) && value >= 0 && value <= MAX_INT32;
        for (const transfer of route.transfers)
          if (usable) transfer.travelSeconds = value;
          else transfer.reason = 'ROUTE_UNAVAILABLE';
      }
      // Back in timeline order, whatever order the routes were asked in.
      for (const { from, to, gapMs, travelSeconds } of transfers) {
        const gap = seconds(gapMs);
        if (travelSeconds !== undefined && travelSeconds > gap)
          add({
            kind: 'TIGHT_TRANSFER',
            plan_date: to.plan_date,
            activity_ids: [from.id, to.id],
            gap_seconds: gap,
            travel_seconds: travelSeconds,
          });
      }
    }
    const unchecked = transfers.filter((transfer) => transfer.reason);
    items.sort(
      (a, b) =>
        a.plan_date!.localeCompare(b.plan_date!) ||
        priority[a.kind as Kind] - priority[b.kind as Kind],
    );
    return {
      plan_version: rows[0].plan_version,
      travel_checked: !unchecked.length,
      items,
      travel_coverage: {
        travel_mode: mode,
        total_legs: transfers.length,
        checked_legs: transfers.length - unchecked.length,
        unchecked_legs: unchecked.length,
        unchecked: unchecked.slice(0, MAX_UNCHECKED).map(({ from, to, gapMs, reason }) => ({
          from_activity_id: from.id,
          to_activity_id: to.id,
          plan_date: to.plan_date,
          gap_seconds: seconds(gapMs),
          reason,
        })),
      },
    };
  }
}
