import { PACES, type AutoPlanRequest, type Pace, type TravelMode } from '@wolfari/dss-core';
import { positiveRevision, uuid } from '../trip-common';
import { array, date, invalid, mode, shape, unique } from './dss-input';

/** The traveller's choices with the plain defaults filled in; the rest needs the plan itself. */
export type AutoOptions = Omit<
  AutoPlanRequest,
  'day_start' | 'day_end' | 'pace' | 'meal_breaks'
> & {
  day_start_minute: number;
  day_end_minute: number;
  pace: Pace;
  meal_breaks: boolean;
};
export type AutoRoute = {
  expected_plan_version: number;
  travel_mode: TravelMode;
  auto: AutoOptions;
};

function minuteOfDay(value: unknown): number {
  const match = typeof value === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value) : null;
  return match ? Number(match[1]) * 60 + Number(match[2]) : invalid('INVALID_AVAILABLE_WINDOWS');
}
function ids(value: unknown): string[] {
  const list = array(value).map(uuid);
  unique(list);
  return list;
}
export const isAutoRequest = (value: unknown): boolean =>
  !!value && typeof value === 'object' && 'auto' in value;

export function parseAutoRoute(value: unknown): AutoRoute {
  const r = shape(value, ['expected_plan_version', 'travel_mode', 'auto']);
  const a = shape(r.auto, [
    'dates',
    'selected_location_ids',
    'locked_activity_ids',
    'day_start',
    'day_end',
    'pace',
    'meal_breaks',
    'base_location_id',
  ]);
  const day_start_minute = minuteOfDay(a.day_start ?? '08:00');
  const day_end_minute = minuteOfDay(a.day_end ?? '22:00');
  if (day_end_minute <= day_start_minute) return invalid('INVALID_AVAILABLE_WINDOWS');
  const pace = (a.pace ?? 'BALANCED') as Pace;
  if (!PACES.includes(pace)) return invalid('INVALID_PACE');
  const meal_breaks = a.meal_breaks ?? true;
  if (typeof meal_breaks !== 'boolean') return invalid();
  const dates = a.dates === undefined ? undefined : array(a.dates).map(date);
  if (dates) {
    unique(dates);
    if (!dates.length) return invalid('EMPTY_SCOPE');
  }
  return {
    expected_plan_version: positiveRevision(r.expected_plan_version),
    travel_mode: r.travel_mode === undefined ? 'DRIVING' : mode(r.travel_mode),
    auto: {
      day_start_minute,
      day_end_minute,
      pace,
      meal_breaks,
      ...(dates ? { dates: dates.sort() } : {}),
      ...(a.selected_location_ids === undefined
        ? {}
        : { selected_location_ids: ids(a.selected_location_ids) }),
      ...(a.locked_activity_ids === undefined
        ? {}
        : { locked_activity_ids: ids(a.locked_activity_ids) }),
      // Null means "no fixed base"; leaving it out asks for the default.
      ...(a.base_location_id === undefined
        ? {}
        : { base_location_id: a.base_location_id === null ? null : uuid(a.base_location_id) }),
    },
  };
}
