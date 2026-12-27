import type { AssignDaysRequest, PoolItem } from './planner-contract';
import { PACES } from './planner-contract';
import { DssInputError, parseDssInstant } from './request';

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v);
const isPoolItem = (v: unknown): v is PoolItem =>
  isObject(v) &&
  isText(v.activity_id) !== (isText(v.selected_location_id) && isText(v.occurrence_key));

/** Trip has already checked access and references. This keeps a malformed call from being guessed at. */
export function parseAssignDaysRequest(v: unknown): AssignDaysRequest {
  const valid =
    isObject(v) &&
    v.kind === 'ASSIGN_DAYS' &&
    Number.isSafeInteger(v.expected_plan_version) &&
    ['DRIVING', 'WALKING', 'CYCLING'].includes(v.travel_mode as string) &&
    PACES.some((pace) => pace === v.pace) &&
    typeof v.meal_breaks === 'boolean' &&
    (v.base_location_id === null || isText(v.base_location_id)) &&
    isObject(v.baseline) &&
    ['CURRENT_PLAN', 'SAVED_ORDER'].includes(v.baseline.kind as string) &&
    Array.isArray(v.days) &&
    v.days.length > 0 &&
    v.days.every((d) => isObject(d) && isDate(d.date) && isObject(d.window)) &&
    new Set(v.days.map((d) => d.date)).size === v.days.length &&
    Array.isArray(v.pool) &&
    v.pool.every(isPoolItem) &&
    Array.isArray(v.fixed_day) &&
    v.fixed_day.every(
      (f) =>
        isObject(f) && isText(f.activity_id) && isDate(f.date) && typeof f.movable === 'boolean',
    );
  if (!valid) throw new DssInputError('VALIDATION_FAILED', 'INVALID_DSS_REQUEST');
  const request = v as unknown as AssignDaysRequest;
  for (const { window } of request.days)
    if (parseDssInstant(window.ends_at) <= parseDssInstant(window.starts_at))
      throw new DssInputError('VALIDATION_FAILED', 'INVALID_AVAILABLE_WINDOWS');
  return request;
}
