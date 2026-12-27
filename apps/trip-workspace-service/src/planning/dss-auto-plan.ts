import type { PoiCategory } from '@wolfari/common';
import { DSS_POLICY, type AssignDaysRequest } from '@wolfari/dss-core';
import { fail } from '../trip-common';
import { LOGISTICS_PLACES, LOGISTICS_TYPES } from './dss-activity-type';
import type { AutoRoute } from './dss-auto-input';
import { dayWindows, tripDates, type DayWindow } from './dss-day-windows';
import { cap, invalid } from './dss-input';
import { crossesMidnight, localDay, type SnapshotExtras } from './dss-snapshot';
import type { AccessRow } from './plan.projection';

export interface AutoActivity {
  id: string;
  activity_type: string;
  status: string;
  selected_location_id: string | null;
  starts_at: string | null;
  ends_at: string | null;
  scheduled_date: string | null;
}
export interface AutoPlace {
  id: string;
  category: PoiCategory | null;
  located: boolean;
}
export interface AutoRows {
  activities: readonly AutoActivity[];
  /** In the order they were added to the trip. */
  places: readonly AutoPlace[];
}
export interface AutoPlan {
  request: AssignDaysRequest;
  extras: SnapshotExtras;
}
/** One request plans at most a month. */
const MAX_DAYS = 31;

/** 422 with a reason the client can explain; the plan itself is fine. */
export const cannotPlan = (reason: string): never => fail('UNSUPPORTED_DSS_SCOPE', 422, { reason });

function chooseDays(route: AutoRoute, trip: AccessRow, now: number): DayWindow[] {
  const { dates, day_start_minute: start, day_end_minute: end } = route.auto;
  const all = tripDates(trip);
  if (dates?.some((date) => !all.includes(date))) return invalid('OUTSIDE_TRIP');
  const today = localDay(new Date(now).toISOString(), trip.timezone);
  const open = (dates ?? all).filter((date) => date >= today);
  if (!open.length) return cannotPlan('TRIP_OVER');
  cap(open.length, MAX_DAYS, 'days');
  const windows = dayWindows(trip, open, { start, end }, now);
  return windows.length ? windows : cannotPlan('NO_TIME_LEFT');
}
function chooseBase(route: AutoRoute, places: ReadonlyMap<string, AutoPlace>): string | null {
  const wanted = route.auto.base_location_id;
  if (wanted === null) return null;
  if (wanted !== undefined) {
    const place = places.get(wanted) ?? invalid('INVALID_SELECTED_LOCATION');
    return place.located ? place.id : invalid('BASE_NEEDS_LOCATION');
  }
  const stays = [...places.values()].filter((p) => p.category === 'accommodation');
  return stays.length === 1 && stays[0]!.located ? stays[0]!.id : null;
}

/**
 * Turns "plan my trip" into the question Travel answers: which visits still need a day, which keep
 * theirs, and which must not move at all. Everything the traveller left out is decided here.
 */
export function buildAutoPlan(
  route: AutoRoute,
  trip: AccessRow,
  rows: AutoRows,
  now: number,
): AutoPlan {
  const { auto } = route;
  const windows = chooseDays(route, trip, now);
  const places = new Map(rows.places.map((place) => [place.id, place]));
  const known = new Set(rows.activities.map((a) => a.id));
  if (auto.locked_activity_ids?.some((id) => !known.has(id))) invalid('INVALID_ACTIVITY_REFERENCE');
  if (auto.selected_location_ids?.some((id) => !places.has(id)))
    invalid('INVALID_SELECTED_LOCATION');
  const base_location_id = chooseBase(route, places);

  const placeOf = (a: AutoActivity) => places.get(a.selected_location_id ?? '');
  const logistics = (a: AutoActivity) =>
    LOGISTICS_TYPES.has(a.activity_type.trim().toUpperCase()) ||
    LOGISTICS_PLACES.has(placeOf(a)?.category ?? '');
  // The traveller's list only adds locks: leaving a flight out of it must not move the flight.
  const chosen = new Set(auto.locked_activity_ids);
  const locked = (a: AutoActivity) => a.status === 'COMPLETED' || logistics(a) || chosen.has(a.id);

  const byDate = new Map(windows.map((window) => [window.date, window]));
  const pool: AssignDaysRequest['pool'][number][] = [];
  const fixed_day: AssignDaysRequest['fixed_day'][number][] = [];
  let retimed = false;
  for (const a of rows.activities) {
    const date = a.scheduled_date ?? (a.starts_at && localDay(a.starts_at, trip.timezone));
    if (!date) {
      if (!locked(a)) pool.push({ activity_id: a.id });
      continue;
    }
    const window = byDate.get(date);
    if (!window) continue;
    if (!a.starts_at || !a.ends_at) {
      if (!locked(a)) fixed_day.push({ activity_id: a.id, date, movable: true });
      continue;
    }
    // The snapshot leaves an overnight stay out, and shows a stop without a place as busy time.
    if ((logistics(a) && crossesMidnight(a, trip.timezone)) || !placeOf(a)?.located) continue;
    // Outside the planned hours on purpose: an early breakfast, a late bar, or already past.
    const outside =
      Date.parse(a.starts_at) < window.startMs || Date.parse(a.ends_at) > window.endMs;
    const movable = !locked(a) && !outside;
    retimed ||= movable;
    fixed_day.push({ activity_id: a.id, date, movable });
  }
  const used = new Set(rows.activities.map((a) => a.selected_location_id));
  const wanted = auto.selected_location_ids && new Set(auto.selected_location_ids);
  for (const place of rows.places) {
    const visit = wanted
      ? wanted.has(place.id)
      : !used.has(place.id) &&
        place.id !== base_location_id &&
        !LOGISTICS_PLACES.has(place.category ?? '');
    if (visit) pool.push({ selected_location_id: place.id, occurrence_key: 'auto:' + place.id });
  }
  if (!pool.length && !fixed_day.some((item) => item.movable))
    return cannotPlan('NOTHING_TO_SCHEDULE');
  cap(pool.length + fixed_day.length, DSS_POLICY.requestedPerRequest, 'requested');
  return {
    request: {
      kind: 'ASSIGN_DAYS',
      expected_plan_version: route.expected_plan_version,
      travel_mode: route.travel_mode,
      pace: auto.pace,
      meal_breaks: auto.meal_breaks,
      base_location_id,
      // A plan with times is compared with itself; loose places with visiting them as listed.
      baseline: { kind: retimed ? 'CURRENT_PLAN' : 'SAVED_ORDER' },
      days: windows.map(({ date, startMs, endMs }) => ({
        date,
        window: {
          starts_at: new Date(startMs).toISOString(),
          ends_at: new Date(endMs).toISOString(),
        },
      })),
      pool,
      fixed_day,
    },
    extras: {
      activities: pool.flatMap((item) => ('activity_id' in item ? [item.activity_id] : [])),
      locations: [
        ...pool.flatMap((item) =>
          'selected_location_id' in item ? [item.selected_location_id] : [],
        ),
        ...(base_location_id ? [base_location_id] : []),
      ],
    },
  };
}
