import { savedPlaceCategory } from '@wolfari/common';
import type { PlanningFacts, ProposedOperation, RouteOrderRequest } from '@wolfari/dss-core';
import { DSS_POLICY } from '@wolfari/dss-core';
import { fail, iso, type QueryClient } from '../trip-common';
import { ACCESS_SQL, type AccessRow, type LocationRow } from './plan.projection';
import { plannedType } from './dss-activity-type';
import { savedPlanningFacts } from './dss-selection';
import { canonicalHash, cap, invalid } from './dss-input';

export type DssActivity = {
  id: string;
  scheduled_date: string | null;
  effective_date?: string | null;
  position: number;
  starts_at: string | null;
  ends_at: string | null;
  selected_location_id: string | null;
  activity_type: string;
  duration_minutes: number | null;
};
export type DssCandidate = {
  candidate_visit_id: string;
  occurrence_key: string;
  selected_location_id: string;
  scheduled_date: string;
};
export type DssSnapshot = {
  trip_id: string;
  plan_version: number;
  timezone: string;
  activities: DssActivity[];
  selected_locations: {
    id: string;
    name: string;
    category?: string;
    planning_facts: PlanningFacts;
  }[];
  candidates: DssCandidate[];
};
export async function dssAccess(
  client: QueryClient,
  tripId: string,
  actor: string,
  expected?: number,
  lock = false,
) {
  if (lock)
    await client.query('SELECT id FROM trips WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [
      tripId,
    ]);
  const access =
    (await client.query<AccessRow>(ACCESS_SQL + (lock ? ' FOR UPDATE OF m' : ''), [tripId, actor]))
      .rows[0] ?? fail('RESOURCE_NOT_FOUND', 404);
  if (expected !== undefined && access.plan_version !== expected)
    fail('VERSION_CONFLICT', 409, { plan_version: access.plan_version });
  return access;
}
function candidateId(trip: string, version: number, key: string, selection: string, date: string) {
  const h = canonicalHash([trip, version, key, selection, date]);
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    '8' + h.slice(13, 16),
    'a' + h.slice(17, 20),
    h.slice(20, 32),
  ].join('-');
}
const dateFormatters = new Map<string, Intl.DateTimeFormat>();
export function localDay(value: string, zone: string) {
  let formatter = dateFormatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dateFormatters.set(zone, formatter);
  }
  return formatter.format(new Date(value));
}
export function crossesMidnight(a: Pick<DssActivity, 'starts_at' | 'ends_at'>, zone: string) {
  if (!a.starts_at || !a.ends_at) return false;
  const last = new Date(Date.parse(a.ends_at) - 1).toISOString();
  return localDay(a.starts_at, zone) !== localDay(last, zone);
}
export function activityDay(a: DssActivity, zone: string) {
  return a.scheduled_date ?? (a.starts_at ? localDay(a.starts_at, zone) : null);
}
/** Undated visits and the base, which neither the dates nor a route request names yet. */
export type SnapshotExtras = { activities: readonly string[]; locations: readonly string[] };
const LODGING = new Set(['STAY', 'HOTEL', 'ACCOMMODATION']);
export async function readDssSnapshot(
  client: QueryClient,
  access: AccessRow,
  dates: readonly string[],
  route?: RouteOrderRequest,
  draft: readonly ProposedOperation[] = [],
  extras?: SnapshotExtras,
) {
  const candidates: DssCandidate[] = [];
  const references: string[] = [...(extras?.activities ?? [])];
  const locationIds = new Set<string>(extras?.locations);
  for (const day of route?.days ?? []) {
    for (const ref of day.requested) {
      if ('activity_id' in ref) references.push(ref.activity_id);
      else {
        locationIds.add(ref.selected_location_id);
        candidates.push({
          candidate_visit_id: candidateId(
            access.id,
            access.plan_version,
            ref.occurrence_key,
            ref.selected_location_id,
            day.scheduled_date,
          ),
          occurrence_key: ref.occurrence_key,
          selected_location_id: ref.selected_location_id,
          scheduled_date: day.scheduled_date,
        });
      }
    }
    for (const anchor of [day.start_anchor, day.end_anchor])
      if (anchor) locationIds.add(anchor.selected_location_id);
  }
  for (const op of draft) {
    if (op.type === 'CREATE_ACTIVITY') locationIds.add(op.selected_location_id);
    if (op.type === 'SET_TIME') references.push(op.activity_id);
    if (op.type === 'REORDER') references.push(...op.activity_ids);
  }
  // A saved interval starting in scope may run past the requested day. Extend the
  // right edge only as far as that interval, excluding times replaced by the draft.
  // Use local midnights (including on DST changes) and half-open time ranges.
  const draftIntervals = draft.filter((o) => o.type === 'SET_TIME');
  const rows = await client.query<DssActivity & { title: string; inspected: number }>(
    `WITH days AS MATERIALIZED (
       SELECT d::timestamp AT TIME ZONE $3 AS lo, (d+1)::timestamp AT TIME ZONE $3 AS hi
       FROM unnest($2::date[]) AS scope(d)
     ), intervals AS MATERIALIZED (
       SELECT lo,hi FROM days
       UNION ALL SELECT * FROM unnest($5::timestamptz[], $6::timestamptz[])
       UNION ALL
       SELECT d.hi, max(saved.ends_at)
       FROM days d JOIN activities saved ON saved.trip_id=$1
         AND saved.starts_at >= d.lo AND saved.starts_at < d.hi AND saved.ends_at > d.hi
       WHERE $7::boolean AND NOT (saved.id=ANY($8::uuid[]))
       GROUP BY d.hi
     )
     SELECT id,to_char(scheduled_date,'YYYY-MM-DD') AS scheduled_date,position, starts_at,ends_at,selected_location_id,
       title,activity_type,duration_minutes::float8,count(*) OVER()::int AS inspected
     FROM activities a WHERE trip_id=$1 AND
       (COALESCE(scheduled_date,(starts_at AT TIME ZONE $3)::date)=ANY($2::date[]) OR id=ANY($4::uuid[])
        OR EXISTS(SELECT 1 FROM intervals i WHERE a.starts_at < i.hi AND a.ends_at > i.lo))
     ORDER BY position,id LIMIT 501`,
    [
      access.id,
      dates,
      access.timezone,
      references,
      draftIntervals.map((o) => o.starts_at),
      draftIntervals.map((o) => o.ends_at),
      !route && !extras,
      draftIntervals.map((o) => o.activity_id),
    ],
  );
  cap(
    (rows.rows[0]?.inspected ?? 0) +
      candidates.length +
      draft.filter((o) => o.type === 'CREATE_ACTIVITY').length,
    route ? DSS_POLICY.inspectedOccurrences : DSS_POLICY.validationActivities,
    'dates',
  );
  let activities: DssActivity[] = rows.rows.map((a) => ({
    id: a.id,
    scheduled_date: a.scheduled_date,
    position: a.position,
    activity_type: plannedType(a.title, a.activity_type),
    selected_location_id: a.selected_location_id,
    duration_minutes: a.duration_minutes,
    starts_at: a.starts_at ? iso(a.starts_at) : null,
    ends_at: a.ends_at ? iso(a.ends_at) : null,
  }));
  for (const d of route?.days ?? [])
    for (const w of d.available_windows) {
      if (
        localDay(w.starts_at, access.timezone) !== d.scheduled_date ||
        localDay(new Date(Date.parse(w.ends_at) - 1).toISOString(), access.timezone) !==
          d.scheduled_date
      )
        invalid('INVALID_AVAILABLE_WINDOWS');
    }
  const byId = new Map(activities.map((a) => [a.id, a]));
  for (const d of route?.days ?? []) {
    for (const ref of d.requested) {
      if ('activity_id' in ref) {
        const a = byId.get(ref.activity_id);
        if (
          !a ||
          (activityDay(a, access.timezone) !== null &&
            activityDay(a, access.timezone) !== d.scheduled_date)
        )
          invalid('INVALID_ACTIVITY_REFERENCE');
      }
    }
  }
  const requestedSelections = [...locationIds];
  for (const a of activities) if (a.selected_location_id) locationIds.add(a.selected_location_id);
  const locations = await client.query<LocationRow & { categories: unknown }>(
    `SELECT id, name,source,provider,provider_place_id,latitude::text,longitude::text,opening_hours,planning_facts,metadata->'categories' AS categories
     FROM selected_locations WHERE trip_id=$1 AND id=ANY($2::uuid[]) ORDER BY id`,
    [access.id, [...locationIds]],
  );
  const selected_locations = locations.rows.map((l) => {
    const raw = Array.isArray(l.categories) ? (l.categories as unknown[])[0] : undefined;
    const category = savedPlaceCategory(l.categories) ?? raw;
    return {
      id: l.id,
      name: l.name,
      planning_facts: savedPlanningFacts(l),
      ...(typeof category === 'string' ? { category } : {}),
    };
  });
  if (requestedSelections.some((id) => !selected_locations.some((l) => l.id === id)))
    invalid('INVALID_SELECTED_LOCATION');
  // A hotel stay that lasts overnight is where the group sleeps, not time spent at one stop.
  // Left in, it would cover the whole day and leave no room for any visit.
  if (route || extras) {
    const requested = new Set(references);
    const lodging = new Set<string | null>(
      selected_locations.filter((l) => l.category === 'accommodation').map((l) => l.id),
    );
    const lodges = (a: DssActivity) =>
      LODGING.has(a.activity_type.trim().toUpperCase()) || lodging.has(a.selected_location_id);
    activities = activities.filter(
      (a) => requested.has(a.id) || !lodges(a) || !crossesMidnight(a, access.timezone),
    );
  }
  const scoped = activities.map((a) => ({
    ...a,
    effective_date:
      activityDay(a, access.timezone) ??
      route?.days.find((d) => d.requested.some((r) => 'activity_id' in r && r.activity_id === a.id))
        ?.scheduled_date ??
      null,
  }));
  return {
    trip_id: access.id,
    plan_version: access.plan_version,
    timezone: access.timezone,
    activities: scoped,
    selected_locations,
    candidates,
  } satisfies DssSnapshot;
}
/** Replace the selected logical subsequence in its existing slots; new visits extend its final slot. */
export function replaceOrder(
  base: readonly string[],
  before: readonly string[],
  after: readonly string[],
) {
  const selected = new Set(before),
    last = before.at(-1);
  let i = 0;
  if (!last) return [...base, ...after];
  const order: string[] = [];
  for (const id of base) {
    if (!selected.has(id)) order.push(id);
    else if (id === last) {
      order.push(...after.slice(i));
      i = after.length;
    } else if (i < after.length) order.push(after[i++]!);
  }
  return order;
}
export function overlayDraft(
  snapshot: DssSnapshot,
  dates: readonly string[],
  changes: readonly ProposedOperation[],
) {
  const byId = new Map(snapshot.activities.map((a) => [a.id, { ...a }]));
  let order = [...byId.keys()];
  const timePatched = new Set<string>();
  const appended = new Set<string>();
  for (const op of changes) {
    if (op.type === 'CREATE_ACTIVITY') {
      if (
        byId.has(op.candidate_visit_id) ||
        !dates.includes(op.scheduled_date) ||
        !snapshot.selected_locations.some((l) => l.id === op.selected_location_id)
      )
        invalid('INVALID_CREATE_INTENT');
      byId.set(op.candidate_visit_id, {
        id: op.candidate_visit_id,
        starts_at: null,
        ends_at: null,
        activity_type: 'OTHER',
        position: order.length,
        scheduled_date: op.scheduled_date,
        selected_location_id: op.selected_location_id,
        duration_minutes: op.duration_minutes,
      });
      order.push(op.candidate_visit_id);
      appended.add(op.candidate_visit_id);
    } else if (op.type === 'SET_TIME') {
      const a = byId.get(op.activity_id);
      if (
        !a ||
        timePatched.has(op.activity_id) ||
        !dates.includes(localDay(op.starts_at, snapshot.timezone))
      )
        return invalid('INVALID_TIME_PATCH');
      timePatched.add(op.activity_id);
      a.starts_at = op.starts_at;
      a.ends_at = op.ends_at;
      a.scheduled_date = null;
    } else {
      if (op.activity_ids.some((id) => !byId.has(id))) invalid('INVALID_REORDER');
      // A new occurrence is appended only as a fallback. Its first explicit order
      // must extend the last selected saved slot, just like projectGroups on Apply.
      const selected = new Set(op.activity_ids);
      const slots = order.filter((id) => !appended.has(id) || !selected.has(id));
      order = replaceOrder(
        slots,
        slots.filter((id) => selected.has(id)),
        op.activity_ids,
      );
      for (const id of selected) appended.delete(id);
    }
  }
  return {
    ...snapshot,
    activities: order.map((id, position) => ({
      ...byId.get(id)!,
      position,
      effective_date: activityDay(byId.get(id)!, snapshot.timezone),
    })),
  };
}
