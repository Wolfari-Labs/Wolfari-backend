import {
  duration,
  occurrenceId,
  type AssignDaysRequest,
  type AssignDaysResult,
  type AssignInput,
  type AssignOutput,
  type DayScope,
  type OccurrenceRef,
  type PoolItem,
} from '@wolfari/dss-core';
import {
  engineVisit,
  prepareDay,
  RouteNodes,
  type LocationFact,
  type Snapshot,
} from './preview-input';

/** For a saved place of no particular kind, where the typical visit length is unknown. */
const DEFAULT_MINUTES = 60;

const keyOf = (item: PoolItem) => ('activity_id' in item ? item.activity_id : item.occurrence_key);
const refOf = (item: PoolItem): OccurrenceRef =>
  'activity_id' in item
    ? { activity_id: item.activity_id }
    : {
        selected_location_id: item.selected_location_id,
        occurrence_key: item.occurrence_key,
        intent: 'CREATE_ACTIVITY',
      };

/** The part of a day's request that does not depend on which loose places it gets. */
function dayShell(request: AssignDaysRequest, snapshot: Snapshot, d: number) {
  const { date, window } = request.days[d];
  const own = request.fixed_day.filter((item) => item.date === date);
  const timed = new Set(snapshot.activities.filter((a) => a.starts_at).map((a) => a.id));
  const base = request.base_location_id && { selected_location_id: request.base_location_id };
  return {
    scheduled_date: date,
    available_windows: [window],
    requested: own.map(({ activity_id }) => ({ activity_id })),
    movable_activity_ids: own
      .filter((item) => item.movable && timed.has(item.activity_id))
      .map((item) => item.activity_id),
    ...(base ? { start_anchor: base, end_anchor: base } : {}),
  } satisfies DayScope;
}

export function assignInput(
  snapshot: Snapshot,
  request: AssignDaysRequest,
  locations: ReadonlyMap<string, LocationFact>,
) {
  const nodes = new RouteNodes(locations);
  const mode = { apply_mode: 'ORDER_AND_TIME', meal_breaks: request.meal_breaks } as const;
  const activities = new Map(snapshot.activities.map((a) => [a.id, a]));
  const days = request.days.map(
    (_, d) => prepareDay(snapshot, mode, dayShell(request, snapshot, d), locations, nodes).day,
  );
  const pool = request.pool.map((item) => {
    const activity = 'activity_id' in item ? activities.get(item.activity_id) : undefined;
    const visit = engineVisit(
      nodes,
      'activity_id' in item
        ? { activity_id: item.activity_id }
        : { candidate_visit_id: item.occurrence_key, ...item },
      'activity_id' in item ? (activity?.selected_location_id ?? null) : item.selected_location_id,
      activity,
      { requested: true },
    );
    return duration({ ...visit, interval: undefined }).minutes === null
      ? { ...visit, overrideMinutes: DEFAULT_MINUTES }
      : visit;
  });
  const input: Omit<AssignInput, 'matrix'> = {
    days,
    pool,
    pace: request.pace,
    baseline: request.baseline.kind,
    savedOrder: snapshot.activities.map((a) => a.id),
  };
  return { nodes: nodes.list, input };
}

/** An ordinary route-order request that leads the next preview to the same days. */
export function assignResult(
  snapshot: Snapshot,
  request: AssignDaysRequest,
  { pool }: Omit<AssignInput, 'matrix'>,
  output: AssignOutput,
): AssignDaysResult {
  const items = new Map(request.pool.map((item) => [keyOf(item), item]));
  const defaulted = new Set(pool.filter((v) => v.overrideMinutes != null).map(occurrenceId));
  const days = output.days.flatMap(({ requested }, d): DayScope[] => {
    if (!requested.length) return [];
    const overrides = requested
      .filter((id) => defaulted.has(id))
      .map((id) => ({ occurrence: refOf(items.get(id)!), minutes: DEFAULT_MINUTES }));
    return [
      {
        ...dayShell(request, snapshot, d),
        requested: requested.map((id) => {
          const item = items.get(id);
          return item ? refOf(item) : { activity_id: id };
        }),
        ...(overrides.length ? { duration_overrides: overrides } : {}),
      },
    ];
  });
  return {
    scope: {
      expected_plan_version: request.expected_plan_version,
      travel_mode: request.travel_mode,
      apply_mode: 'ORDER_AND_TIME',
      meal_breaks: request.meal_breaks,
      days,
    },
    unassigned: output.unassigned.map(({ id, reason }) => {
      const item = items.get(id)!;
      return 'activity_id' in item
        ? { activity_id: item.activity_id, reason }
        : { selected_location_id: item.selected_location_id, reason };
    }),
    before: output.before,
    areas: output.days.map(({ date, areas }) => ({ date, areas })),
  };
}
