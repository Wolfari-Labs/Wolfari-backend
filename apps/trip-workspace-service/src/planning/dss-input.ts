import { isCalendarDate } from '@wolfari/common';
import {
  DSS_POLICY,
  parseRouteOrderRequest,
  DssInputError,
  type ProposedOperation,
  type RouteOrderRequest,
  type ScheduleValidationRequest,
  type TravelMode,
} from '@wolfari/dss-core';
import { digest, fail, instant, positiveRevision, uuid } from '../trip-common';

export const invalid = (reason = 'INVALID_DSS_REQUEST'): never =>
  fail('VALIDATION_FAILED', 400, { reason });
export function cap(actual: number, limit: number, splitBy: string) {
  if (actual > limit) fail('DSS_SCOPE_TOO_LARGE', 422, { actual, limit, split_by: splitBy });
}
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
export function shape(value: unknown, keys: string[]) {
  const r = record(value);
  if (Object.keys(r).some((k) => !keys.includes(k))) invalid();
  return r;
}
export function array(v: unknown): unknown[] {
  return Array.isArray(v) ? v : invalid();
}
export function unique<T>(values: readonly T[]) {
  if (new Set(values).size !== values.length) invalid('DUPLICATE_REFERENCE');
}
export const date = (v: unknown) => (typeof v === 'string' && isCalendarDate(v) ? v : invalid());
export function mode(v: unknown): TravelMode {
  if (v !== 'WALKING' && v !== 'DRIVING' && v !== 'CYCLING') return invalid();
  return v;
}
export function interval(v: unknown) {
  const r = shape(v, ['starts_at', 'ends_at']);
  const start = instant(r.starts_at),
    end = instant(r.ends_at);
  if (+start >= +end) invalid('INVALID_INTERVAL');
  return { starts_at: start.toISOString(), ends_at: end.toISOString() };
}
export function parseRoute(value: unknown): RouteOrderRequest {
  try {
    return parseRouteOrderRequest(value);
  } catch (error) {
    if (!(error instanceof DssInputError)) throw error;
    if (error.code === 'DSS_SCOPE_TOO_LARGE')
      return fail(error.code, 422, {
        reason: error.reason,
        actual: error.actual,
        limit: error.limit,
        split_by: 'day',
      });
    return fail(error.code, error.code === 'VALIDATION_FAILED' ? 400 : 422, {
      reason: error.reason,
    });
  }
}
function draftOperation(v: unknown): ProposedOperation {
  const r = record(v);
  if (r.type === 'REORDER') {
    shape(r, ['type', 'activity_ids']);
    const ids = array(r.activity_ids).map(uuid);
    unique(ids);
    if (!ids.length) invalid();
    return { type: r.type, activity_ids: ids };
  }
  if (r.type === 'SET_TIME') {
    shape(r, ['type', 'activity_id', 'starts_at', 'ends_at']);
    return {
      type: r.type,
      activity_id: uuid(r.activity_id),
      ...interval({ starts_at: r.starts_at, ends_at: r.ends_at }),
    };
  }
  if (r.type === 'CREATE_ACTIVITY') {
    shape(r, [
      'type',
      'candidate_visit_id',
      'selected_location_id',
      'scheduled_date',
      'duration_minutes',
    ]);
    if (
      typeof r.duration_minutes !== 'number' ||
      !Number.isFinite(r.duration_minutes) ||
      r.duration_minutes <= 0
    )
      return invalid();
    return {
      type: r.type,
      candidate_visit_id: uuid(r.candidate_visit_id),
      selected_location_id: uuid(r.selected_location_id),
      scheduled_date: date(r.scheduled_date),
      duration_minutes: r.duration_minutes,
    };
  }
  return invalid();
}
export function parseValidation(v: unknown): ScheduleValidationRequest {
  const r = record(v),
    expected_plan_version = positiveRevision(r.expected_plan_version);
  if ('validation_id' in r || 'cursor' in r) {
    shape(r, ['validation_id', 'cursor', 'expected_plan_version']);
    if (typeof r.cursor !== 'string' || r.cursor.length > 512) return invalid();
    return { expected_plan_version, validation_id: uuid(r.validation_id), cursor: r.cursor };
  }
  shape(r, ['expected_plan_version', 'dates', 'travel_mode', 'proposed_changes', 'page_size']);
  const dates = array(r.dates).map(date);
  unique(dates);
  if (!dates.length) invalid('EMPTY_SCOPE');
  const page_size = r.page_size ?? DSS_POLICY.defaultPage;
  if (
    typeof page_size !== 'number' ||
    !Number.isInteger(page_size) ||
    page_size < 1 ||
    page_size > DSS_POLICY.maxPage
  )
    return invalid();
  return {
    expected_plan_version,
    dates,
    page_size,
    proposed_changes: array(r.proposed_changes ?? []).map(draftOperation),
    ...(r.travel_mode === undefined ? {} : { travel_mode: mode(r.travel_mode) }),
  };
}
/** Hash the JSON decision independent of request key order and PostgreSQL jsonb ordering. */
export function canonicalHash(value: unknown): string {
  function canonical(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, x]) => [k, canonical(x)]),
      );
    return v;
  }
  return digest(canonical(value));
}
export function parseJson(s: unknown): unknown {
  if (typeof s !== 'string') return invalid();
  try {
    return JSON.parse(s);
  } catch {
    return invalid();
  }
}
