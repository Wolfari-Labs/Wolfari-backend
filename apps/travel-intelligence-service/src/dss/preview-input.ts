import { createHash } from 'node:crypto';
import {
  DSS_POLICY,
  DSS_SCOPE,
  type DayScope,
  type EngineDay,
  type EngineVisit,
  type OccurrenceRef,
  type PlanningFacts,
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

function identityKey(ref: OccurrenceRef | VisitIdentity) {
  return 'occurrence_key' in ref ? 'create:' + ref.occurrence_key : 'activity:' + ref.activity_id;
}

export function prepareDay(
  snapshot: Snapshot,
  request: RouteOrderRequest,
  scope: DayScope,
  locations: ReadonlyMap<string, LocationFact>,
  allNodes: Set<string>,
) {
  const requested = new Set(scope.requested.map(identityKey));
  const movable = new Set(scope.movable_activity_ids);
  const overrides = new Map(
    scope.duration_overrides?.map((o) => [identityKey(o.occurrence), o.minutes]),
  );
  const nodes: RouteNode[] = [];
  const indexes = new Map<string, number>();
  const windows = scope.available_windows.map((w) => ({
    startMs: Date.parse(w.starts_at),
    endMs: Date.parse(w.ends_at),
  }));
  function nodeIndex(location?: LocationFact) {
    const node = routeNode(location);
    if (node.quality === 'INVALID' || node.quality === 'SUSPECT') return null;
    const key = JSON.stringify(node);
    const existing = indexes.get(key);
    if (existing !== undefined) return existing;
    allNodes.add(key);
    indexes.set(key, nodes.length);
    nodes.push(node);
    return nodes.length - 1;
  }
  function visit(
    identity: VisitIdentity,
    selectedId: string | null,
    activity?: Activity,
  ): EngineVisit {
    const key = identityKey(identity);
    const location = locations.get(selectedId ?? '');
    const facts = location?.facts;
    const node = nodeIndex(location);
    const conditionalReasons: string[] = [];
    if (facts?.coordinates.value?.quality !== 'ENTRANCE' && node !== null)
      conditionalReasons.push('ENTRANCE_UNVERIFIED');
    const region = location?.region;
    const unavailableReason = !region
      ? 'ADMIN_SCOPE_UNVERIFIED'
      : !(request.region_codes ?? DSS_SCOPE).some((code) => code === region)
        ? 'OUTSIDE_SUPPORTED_REGION'
        : node === null
          ? facts?.coordinates.value
            ? 'SUSPECT_COORDINATE'
            : 'MISSING_COORDINATE'
          : undefined;
    const isRequested =
      requested.has(key) && (!activity || activity.effective_date === scope.scheduled_date);
    let hours = facts?.hours;
    if (
      hours &&
      hours.evidence?.fetched_at &&
      Date.now() - Date.parse(hours.evidence.fetched_at) > DSS_POLICY.hoursRefreshMs
    )
      hours = { ...hours, stale: true };
    return {
      identity,
      requested: isRequested,
      movable: isRequested && !!activity && movable.has(activity.id),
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
      overrideMinutes: overrides.get(key),
      savedMinutes: activity?.duration_minutes,
      poiMinutes: facts?.duration_minutes.value,
      hours,
      unavailableReason: isRequested ? unavailableReason : undefined,
      conditionalReasons,
    };
  }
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
    a ? (nodeIndex(locations.get(a.selected_location_id)) ?? -1) : undefined;
  const day: Omit<EngineDay, 'matrix'> = {
    date: scope.scheduled_date,
    windows,
    visits,
    startAnchor: anchor(scope.start_anchor),
    endAnchor: anchor(scope.end_anchor),
    applyMode: request.apply_mode,
  };
  checkLimit(nodes.length, DSS_POLICY.nodesPerDay);
  checkLimit(allNodes.size, DSS_POLICY.nodesPerRequest);
  return { nodes, day };
}
