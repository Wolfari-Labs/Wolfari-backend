import { savedPlaceCategory } from '@wolfari/common';
import type { DatabaseProvider } from '@wolfari/database';
import {
  parseDssInstant,
  parseRouteOrderRequest,
  type AssignDaysRequest,
  type AssignDaysResult,
} from '@wolfari/dss-core';
import { fail, iso, type QueryClient } from '../trip-common';
import type { AutoRoute } from './dss-auto-input';
import { buildAutoPlan, cannotPlan, type AutoActivity, type AutoRows } from './dss-auto-plan';
import { check, fields, isList } from './dss-check';
import { checkQuality } from './dss-planner-fields';
import { dssAccess, readDssSnapshot } from './dss-snapshot';
import type { TravelClient } from './travel.client';

/** Choosing days comes first and may not use up the time the schedule itself needs. */
const ASSIGN_SHARE = 0.6;

async function readRows(client: QueryClient, tripId: string): Promise<AutoRows> {
  const activities = await client.query<AutoActivity>(
    `SELECT id,activity_type,status,selected_location_id,starts_at,ends_at,
      to_char(scheduled_date,'YYYY-MM-DD') AS scheduled_date
     FROM activities WHERE trip_id=$1 ORDER BY position,id`,
    [tripId],
  );
  const places = await client.query<{ id: string; located: boolean; categories: unknown }>(
    `SELECT id,latitude IS NOT NULL AND longitude IS NOT NULL AS located,
      metadata->'categories' AS categories
     FROM selected_locations WHERE trip_id=$1 ORDER BY created_at,id`,
    [tripId],
  );
  return {
    activities: activities.rows.map((a) => ({
      ...a,
      starts_at: a.starts_at && iso(a.starts_at),
      ends_at: a.ends_at && iso(a.ends_at),
    })),
    places: places.rows.map(({ id, located, categories }) => ({
      id,
      located,
      category: savedPlaceCategory(categories),
    })),
  };
}

export const visitKey = (item: { activity_id?: string; selected_location_id?: string }) =>
  item.activity_id ? 'activity:' + item.activity_id : 'place:' + item.selected_location_id;

function readUnassigned(value: unknown): AssignDaysResult['unassigned'] {
  check(isList(value));
  return value.map((item) => {
    const { selected_location_id, activity_id, reason } = fields(item);
    check(typeof reason === 'string' && /^[A-Z][A-Z0-9_]{2,63}$/.test(reason));
    check((typeof activity_id === 'string') !== (typeof selected_location_id === 'string'));
    return typeof activity_id === 'string'
      ? { activity_id, reason }
      : { selected_location_id: selected_location_id as string, reason };
  });
}
/** Every visit Trip asked about has one answer, on a day and in hours that Trip allowed. */
export function readAssignment(raw: unknown, request: AssignDaysRequest): AssignDaysResult {
  try {
    const answer = fields(raw);
    const proposed = fields(answer.scope);
    // The shared parser refuses a request without days, which here is a valid "nothing fits".
    const empty = isList(proposed.days) && !proposed.days.length;
    const scope = empty
      ? { ...(proposed as unknown as AssignDaysResult['scope']), days: [] }
      : parseRouteOrderRequest(proposed);
    check(
      scope.expected_plan_version === request.expected_plan_version &&
        scope.travel_mode === request.travel_mode &&
        scope.apply_mode === 'ORDER_AND_TIME' &&
        scope.region_codes === undefined &&
        (scope.meal_breaks ?? true) === request.meal_breaks,
    );
    const windows = new Map(request.days.map((day) => [day.date, day.window]));
    const keepsDay = new Map(request.fixed_day.map((item) => [visitKey(item), item]));
    const occurrence = new Map(
      request.pool.map((item) => [
        visitKey(item),
        'occurrence_key' in item ? item.occurrence_key : null,
      ]),
    );
    const answered: string[] = [];
    for (const day of scope.days) {
      const window = windows.get(day.scheduled_date);
      check(window);
      check(
        day.available_windows.every(
          (w) =>
            parseDssInstant(w.starts_at) >= parseDssInstant(window.starts_at) &&
            parseDssInstant(w.ends_at) <= parseDssInstant(window.ends_at),
        ),
      );
      for (const anchor of [day.start_anchor, day.end_anchor])
        check(!anchor || anchor.selected_location_id === request.base_location_id);
      for (const ref of day.requested) {
        const key = visitKey(ref);
        const fixed = keepsDay.get(key);
        check(
          fixed
            ? fixed.date === day.scheduled_date
            : occurrence.get(key) === ('occurrence_key' in ref ? ref.occurrence_key : null),
        );
        answered.push(key);
      }
      for (const activity_id of day.movable_activity_ids)
        check(keepsDay.get(visitKey({ activity_id }))?.movable !== false);
    }
    const unassigned = readUnassigned(answer.unassigned);
    answered.push(...unassigned.map(visitKey));
    check(new Set(answered).size === answered.length);
    check(answered.every((key) => keepsDay.has(key) || occurrence.has(key)));
    // An activity that cannot move may stay out: the schedule already treats it as busy time.
    const owed = [...occurrence.keys()].concat(
      request.fixed_day.filter((item) => item.movable).map(visitKey),
    );
    check(owed.every((key) => answered.includes(key)));
    check(isList(answer.areas));
    const areas = answer.areas.map((item) => {
      const { date, areas: names } = fields(item);
      check(typeof date === 'string' && windows.has(date) && isList(names));
      check(names.every((name) => typeof name === 'string'));
      return { date, areas: names as string[] };
    });
    return { scope, unassigned, before: checkQuality(answer.before), areas };
  } catch {
    return fail('SERVICE_UNAVAILABLE', 503, { reason: 'INVALID_DSS_PROPOSAL' });
  }
}

/** Reads the plan once, then asks Travel to give every loose visit a day. */
export async function assignDays(
  db: DatabaseProvider,
  travel: TravelClient,
  input: { actor: string; trip: string; route: AutoRoute },
  correlation: string,
  deadline: number,
  signal?: AbortSignal,
) {
  const { request, snapshot } = await db.withTransaction(async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const access = await dssAccess(
      client,
      input.trip,
      input.actor,
      input.route.expected_plan_version,
    );
    const plan = buildAutoPlan(input.route, access, await readRows(client, access.id), Date.now());
    const dates = plan.request.days.map((day) => day.date);
    return {
      request: plan.request,
      snapshot: await readDssSnapshot(client, access, dates, undefined, [], plan.extras),
    };
  });
  const started = Date.now();
  const raw = await travel.dss(
    'RecommendRouteOrder',
    snapshot,
    request,
    correlation,
    started + (deadline - started) * ASSIGN_SHARE,
    signal,
  );
  const assignment = readAssignment(raw, request);
  if (!assignment.scope.days.length) {
    const reasons = new Set(assignment.unassigned.map((item) => item.reason));
    return cannotPlan(reasons.size === 1 ? [...reasons][0]! : 'NO_PLACE_FITS');
  }
  return { request, assignment };
}
