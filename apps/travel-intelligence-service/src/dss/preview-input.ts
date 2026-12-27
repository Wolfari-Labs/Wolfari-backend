import { createHash } from 'node:crypto';
import {
  DSS_POLICY,
  DSS_SCOPE,
  type DayScope,
  type EngineDay,
  type EngineVisit,
  type OccurrenceRef,
  type PlanningFacts,
  type PlanningProfile,
  type RouteOrderRequest,
  type VisitIdentity,
} from '@wolfari/dss-core';
import type { RouteNode } from '../dss-route';

export interface Activity {
  id: string;
  scheduled_date: string | null;
  effective_date: string | null;
  position: number;
  starts_at: string | null;
  ends_at: string | null;
  selected_location_id: string | null;
  activity_type: string;
  duration_minutes: number | null;
}
export interface Selection {
  id: string;
  name: string;
  taxonomy?: string | null;
  category?: string | null;
  planning_facts: PlanningFacts;
}
export interface Snapshot {
  trip_id: string;
  plan_version: number;
  timezone: string;
  activities: Activity[];
  selected_locations: Selection[];
  candidates: {
    candidate_visit_id: string;
    occurrence_key: string;
    selected_location_id: string;
    scheduled_date: string;
  }[];
}
export interface LocationFact {
  facts: PlanningFacts;
  region: string | null;
  taxonomy: string;
  name?: string;
  /** Reviewed travel knowledge and the team's approval, when the active release has them. */
  profile?: PlanningProfile | null;
  approved?: boolean;
}

export function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export class ScopeLimit extends Error {
  constructor(
    readonly actual: number,
    readonly limit: number,
  ) {
    super('DSS_SCOPE_TOO_LARGE');
  }
}
export function checkLimit(count: number, limit: number) {
  if (count > limit) throw new ScopeLimit(count, limit);
}

export function routeNode(location?: LocationFact): RouteNode {
  const point = location?.facts.coordinates.value;
  if (!point) return { latitude: null, longitude: null, quality: 'INVALID' };
  return {
    latitude: point.latitude,
    longitude: point.longitude,
    quality:
      point.pileup || point.quality === 'SUSPECT'
        ? 'SUSPECT'
        : point.quality === 'ENTRANCE'
          ? 'ENTRANCE'
          : 'PROVIDER_REPORTED',
  };
}

/** Activity types that are a meal wherever they take place. */
const MEAL_TYPES = new Set(['FOOD', 'MEAL', 'RESTAURANT']);
function identityKey(ref: OccurrenceRef | VisitIdentity) {
  return 'occurrence_key' in ref ? 'create:' + ref.occurrence_key : 'activity:' + ref.activity_id;
}

/** Distinct places a route can start or end at, numbered for the travel matrix. */
export class RouteNodes {
  readonly list: RouteNode[] = [];
  private readonly indexes = new Map<string, number>();
  constructor(private readonly locations: ReadonlyMap<string, LocationFact>) {}
  location(id: string | null) {
    return this.locations.get(id ?? '');
  }
  index(id: string | null): number | null {
    const node = routeNode(this.location(id));
    if (node.quality === 'INVALID' || node.quality === 'SUSPECT') return null;
    const key = JSON.stringify(node);
    const existing = this.indexes.get(key);
    if (existing !== undefined) return existing;
    this.indexes.set(key, this.list.length);
    this.list.push(node);
    return this.list.length - 1;
  }
}
export interface VisitOptions {
  requested: boolean;
  movable?: boolean;
  overrideMinutes?: number;
  regions?: RouteOrderRequest['region_codes'];
}
/** One place to visit, with everything known about it. */
export function engineVisit(
  nodes: RouteNodes,
  identity: VisitIdentity,
  selectedId: string | null,
  activity: Activity | undefined,
  { requested, movable = false, overrideMinutes, regions = DSS_SCOPE }: VisitOptions,
): EngineVisit {
  const location = nodes.location(selectedId);
  const facts = location?.facts;
  const node = nodes.index(selectedId);
  const conditionalReasons: string[] = [];
  const approved = location?.approved === true;
  if (!approved && facts?.coordinates.value?.quality !== 'ENTRANCE' && node !== null)
    conditionalReasons.push('ENTRANCE_UNVERIFIED');
  const region = location?.region;
  const unavailableReason = !region
    ? 'ADMIN_SCOPE_UNVERIFIED'
    : !regions.some((code) => code === region)
      ? 'OUTSIDE_SUPPORTED_REGION'
      : node === null
        ? facts?.coordinates.value
          ? 'SUSPECT_COORDINATE'
          : 'MISSING_COORDINATE'
        : undefined;
  let hours = facts?.hours;
  if (
    hours &&
    hours.evidence?.fetched_at &&
    Date.now() - Date.parse(hours.evidence.fetched_at) > DSS_POLICY.hoursRefreshMs
  )
    hours = { ...hours, stale: true };
  return {
    identity,
    requested,
    movable: requested && movable,
    node,
    ...(activity?.starts_at && activity.ends_at
      ? {
          interval: {
            startMs: Date.parse(activity.starts_at),
            endMs: Date.parse(activity.ends_at),
          },
        }
      : {}),
    taxonomy: location?.taxonomy ?? '',
    name: location?.name,
    overrideMinutes,
    savedMinutes: activity?.duration_minutes,
    poiMinutes: facts?.duration_minutes.value,
    hours,
    profile: location?.profile ?? null,
    approved,
    isMeal: activity !== undefined && MEAL_TYPES.has(activity.activity_type.toUpperCase()),
    unavailableReason: requested ? unavailableReason : undefined,
    conditionalReasons,
  };
}

/** Days of one trip can share their nodes; by default a day gets its own. */
export function prepareDay(
  snapshot: Snapshot,
  request: Pick<RouteOrderRequest, 'apply_mode' | 'meal_breaks' | 'region_codes'>,
  scope: DayScope,
  locations: ReadonlyMap<string, LocationFact>,
  nodes = new RouteNodes(locations),
) {
  const requested = new Set(scope.requested.map(identityKey));
  const movable = new Set(scope.movable_activity_ids);
  const overrides = new Map(
    scope.duration_overrides?.map((o) => [identityKey(o.occurrence), o.minutes]),
  );
  const windows = scope.available_windows.map((w) => ({
    startMs: Date.parse(w.starts_at),
    endMs: Date.parse(w.ends_at),
  }));
  const visit = (identity: VisitIdentity, selectedId: string | null, activity?: Activity) => {
    const key = identityKey(identity);
    return engineVisit(nodes, identity, selectedId, activity, {
      requested:
        requested.has(key) && (!activity || activity.effective_date === scope.scheduled_date),
      movable: !!activity && movable.has(activity.id),
      overrideMinutes: overrides.get(key),
      regions: request.region_codes,
    });
  };
  const localDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: snapshot.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const rows = snapshot.activities.filter(
    (a) =>
      a.effective_date === scope.scheduled_date ||
      (a.starts_at &&
        a.ends_at &&
        localDate.format(Date.parse(a.starts_at)) <= scope.scheduled_date &&
        localDate.format(Date.parse(a.ends_at) - 1) >= scope.scheduled_date),
  );
  const visits = rows.map((a) => visit({ activity_id: a.id }, a.selected_location_id, a));
  for (const c of snapshot.candidates.filter((c) => c.scheduled_date === scope.scheduled_date)) {
    visits.push(
      visit(
        {
          candidate_visit_id: c.candidate_visit_id,
          occurrence_key: c.occurrence_key,
          selected_location_id: c.selected_location_id,
        },
        c.selected_location_id,
      ),
    );
  }
  const anchor = (a: DayScope['start_anchor']) =>
    a ? (nodes.index(a.selected_location_id) ?? -1) : undefined;
  const day: Omit<EngineDay, 'matrix'> = {
    date: scope.scheduled_date,
    windows,
    visits,
    startAnchor: anchor(scope.start_anchor),
    endAnchor: anchor(scope.end_anchor),
    applyMode: request.apply_mode,
    mealBreaks: request.meal_breaks ?? true,
  };
  checkLimit(nodes.list.length, DSS_POLICY.nodesPerDay);
  return { nodes: nodes.list, day };
}
