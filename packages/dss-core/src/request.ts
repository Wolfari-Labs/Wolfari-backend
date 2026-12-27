import { DSS_POLICY, DSS_SCOPE } from './index';
import type { DayScope, OccurrenceRef, RouteOrderRequest } from './index';

type ErrorCode = 'VALIDATION_FAILED' | 'UNSUPPORTED_DSS_SCOPE' | 'DSS_SCOPE_TOO_LARGE';
export class DssInputError extends RangeError {
  constructor(
    readonly code: ErrorCode,
    readonly reason: string,
    readonly actual?: number,
    readonly limit?: number,
  ) {
    super(reason);
    this.name = 'DssInputError';
  }
}
function invalid(reason = 'INVALID_DSS_REQUEST'): never {
  throw new DssInputError('VALIDATION_FAILED', reason);
}
function cap(n: number, limit: number) {
  if (n > limit) throw new DssInputError('DSS_SCOPE_TOO_LARGE', 'DSS_SCOPE_TOO_LARGE', n, limit);
}
function shape(v: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (
    v === null ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !allowed.includes(k))
  )
    return invalid();
  return v as Record<string, unknown>;
}
function array(v: unknown): unknown[] {
  return Array.isArray(v) ? v : invalid();
}
function unique(values: readonly string[]) {
  if (new Set(values).size !== values.length) invalid('DUPLICATE_REFERENCE');
}
function uuid(v: unknown): string {
  if (
    typeof v !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)
  )
    return invalid('INVALID_UUID');
  return v.toLowerCase();
}
function calendarDate(v: unknown): string {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(v) || v < '0001-01-01')
    return invalid('INVALID_DATE');
  const date = new Date(v + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== v)
    return invalid('INVALID_DATE');
  return v;
}
export function parseDssInstant(v: unknown): number {
  if (typeof v !== 'string') return invalid('INVALID_TIMESTAMP');
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d{1,9})?(?:Z|[+-](\d\d):(\d\d))$/.exec(v);
  if (!m || +m[2] > 23 || +m[3] > 59 || +m[4] > 59 || +(m[5] ?? 0) > 23 || +(m[6] ?? 0) > 59)
    return invalid('INVALID_TIMESTAMP');
  calendarDate(m[1]);
  const epoch = Date.parse(v);
  if (!Number.isFinite(epoch)) return invalid('INVALID_TIMESTAMP');
  return epoch;
}
function reference(v: unknown): OccurrenceRef {
  const r = shape(v, ['activity_id', 'selected_location_id', 'occurrence_key', 'intent']);
  if ('activity_id' in r && Object.keys(r).length === 1)
    return { activity_id: uuid(r.activity_id) };
  if (
    'activity_id' in r ||
    r.intent !== 'CREATE_ACTIVITY' ||
    typeof r.occurrence_key !== 'string' ||
    !r.occurrence_key.trim() ||
    r.occurrence_key.length > 200
  )
    return invalid('AMBIGUOUS_VISIT_REFERENCE');
  return {
    intent: 'CREATE_ACTIVITY',
    selected_location_id: uuid(r.selected_location_id),
    occurrence_key: r.occurrence_key,
  };
}
function key(r: OccurrenceRef) {
  return 'activity_id' in r ? 'activity:' + r.activity_id : 'visit:' + r.occurrence_key;
}
function anchor(v: unknown) {
  return { selected_location_id: uuid(shape(v, ['selected_location_id']).selected_location_id) };
}
function parseDay(value: unknown): DayScope {
  const d = shape(value, [
    'scheduled_date',
    'available_windows',
    'requested',
    'movable_activity_ids',
    'duration_overrides',
    'start_anchor',
    'end_anchor',
  ]);
  const refs = array(d.requested);
  cap(refs.length, DSS_POLICY.requestedPerDay);
  if (!refs.length) invalid('EMPTY_SCOPE');
  const requested = refs.map(reference);
  const movable = array(d.movable_activity_ids === undefined ? [] : d.movable_activity_ids).map(
    uuid,
  );
  unique(movable);
  if (movable.some((id) => !requested.some((r) => 'activity_id' in r && r.activity_id === id)))
    invalid('INVALID_MOVABLE_ACTIVITY');
  const windows = array(d.available_windows)
    .map((v) => {
      const w = shape(v, ['starts_at', 'ends_at']);
      const start = parseDssInstant(w.starts_at),
        end = parseDssInstant(w.ends_at);
      if (end <= start) invalid('INVALID_INTERVAL');
      return { starts_at: new Date(start).toISOString(), ends_at: new Date(end).toISOString() };
    })
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  if (!windows.length || windows.some((w, i) => i > 0 && windows[i - 1].ends_at > w.starts_at))
    invalid('INVALID_AVAILABLE_WINDOWS');
  const overrides = array(d.duration_overrides === undefined ? [] : d.duration_overrides).map(
    (v) => {
      const row = shape(v, ['occurrence', 'minutes']),
        occurrence = reference(row.occurrence);
      if (
        !requested.some(
          (r) =>
            key(r) === key(occurrence) &&
            ('activity_id' in r ||
              ('selected_location_id' in occurrence &&
                r.selected_location_id === occurrence.selected_location_id)),
        ) ||
        typeof row.minutes !== 'number' ||
        !Number.isSafeInteger(Math.round(row.minutes * 60000)) ||
        Math.round(row.minutes * 60000) < 1
      )
        return invalid('INVALID_DURATION_OVERRIDE');
      return { occurrence, minutes: row.minutes };
    },
  );
  unique(overrides.map((o) => key(o.occurrence)));
  return {
    scheduled_date: calendarDate(d.scheduled_date),
    requested,
    available_windows: windows,
    movable_activity_ids: movable,
    ...(d.duration_overrides === undefined ? {} : { duration_overrides: overrides }),
    ...(d.start_anchor === undefined ? {} : { start_anchor: anchor(d.start_anchor) }),
    ...(d.end_anchor === undefined ? {} : { end_anchor: anchor(d.end_anchor) }),
  };
}

export function parseRouteOrderRequest(v: unknown): RouteOrderRequest {
  const r = shape(v, [
    'expected_plan_version',
    'region_codes',
    'travel_mode',
    'apply_mode',
    'meal_breaks',
    'days',
  ]);
  if (
    typeof r.expected_plan_version !== 'number' ||
    !Number.isInteger(r.expected_plan_version) ||
    r.expected_plan_version < 1 ||
    r.expected_plan_version > 2147483647
  )
    return invalid('INVALID_PLAN_VERSION');
  if (r.travel_mode !== 'DRIVING' && r.travel_mode !== 'CYCLING' && r.travel_mode !== 'WALKING')
    return invalid('INVALID_TRAVEL_MODE');
  if (r.apply_mode !== 'ORDER_ONLY' && r.apply_mode !== 'ORDER_AND_TIME')
    return invalid('INVALID_APPLY_MODE');
  if (r.meal_breaks !== undefined && typeof r.meal_breaks !== 'boolean')
    return invalid('INVALID_MEAL_BREAKS');
  const regions =
    r.region_codes === undefined
      ? undefined
      : array(r.region_codes).map((code) => {
          const region = DSS_SCOPE.find((c) => c === code);
          if (!region) throw new DssInputError('UNSUPPORTED_DSS_SCOPE', 'UNSUPPORTED_DSS_SCOPE');
          return region;
        });
  if (regions) unique(regions);
  const days = array(r.days).map(parseDay);
  if (!days.length) invalid('EMPTY_SCOPE');
  cap(
    days.reduce((n, d) => n + d.requested.length, 0),
    DSS_POLICY.requestedPerRequest,
  );
  unique(days.map((d) => d.scheduled_date));
  unique(days.flatMap((d) => d.requested.map(key)));
  return {
    days,
    expected_plan_version: r.expected_plan_version,
    travel_mode: r.travel_mode,
    apply_mode: r.apply_mode,
    ...(r.meal_breaks === undefined ? {} : { meal_breaks: r.meal_breaks }),
    ...(regions === undefined ? {} : { region_codes: regions }),
  };
}

export function validateRouteOrderRequest(v: unknown): asserts v is RouteOrderRequest {
  parseRouteOrderRequest(v);
  // Raw trusted service input must have the required array. The HTTP parser above
  // materializes the empty default before constructing a snapshot.
  if (!(v as RouteOrderRequest).days.every((d) => Array.isArray(d.movable_activity_ids)))
    invalid('INVALID_MOVABLE_ACTIVITY');
}
