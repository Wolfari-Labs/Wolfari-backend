export * from './facts';
export * from './hours-estimate';
export * from './engine-types';
export * from './opening-hours';
export * from './request';
export * from './solve-day';
export * from './temporal';
export type * from './contracts';
export const DSS_SCOPE = Object.freeze(['01', '22', '31', '46', '48', '79'] as const);
export const DSS_ROUTE_POLICY = Object.freeze({
  routeBudgetMs: 4000,
  snapLimitMeters: 250,
  freshMs: 7 * 86400000,
  maxStaleMs: 30 * 86400000,
  maxMatrixNodes: 100,
  maxInspectedOccurrences: 500,
});
export const DSS_POLICY = Object.freeze({
  version: 'dss-policy-v1',
  scopeVersion: 'dss-regions-v1',
  timezone: 'Asia/Ho_Chi_Minh',
  requestedPerDay: 50,
  requestedPerRequest: 100,
  nodesPerDay: DSS_ROUTE_POLICY.maxMatrixNodes,
  nodesPerRequest: 200,
  inspectedOccurrences: DSS_ROUTE_POLICY.maxInspectedOccurrences,
  validationActivities: 500,
  defaultPage: 200,
  maxPage: 500,
  validationTtlMs: 600000,
  proposalTtlMs: 1800000,
  receiptRetentionMs: 30 * 86400000,
  hoursRefreshMs: 30 * 86400000,
  gatewayDeadlineMs: 9000,
  travelDeadlineMs: 8000,
  searchMs: 750,
  evaluations: 20000,
  workers: 1,
  queue: 16,
  queueWaitMs: 250,
  transferBufferMs: 0,
  enrichmentRetries: 3,
  perHostConcurrency: 1,
  perHostIntervalMs: 1000,
});
const estimates: Readonly<Record<string, number>> = Object.freeze({
  museum: 90,
  historic: 60,
  gallery: 45,
  temple: 45,
  viewpoint: 30,
  bridge: 20,
  market: 60,
  restaurant: 60,
  cafe: 45,
  shopping: 60,
  park: 60,
  beach: 90,
  old_quarter: 90,
  craft_village: 90,
  zoo: 120,
  theme_park: 180,
  water_park: 180,
  playground: 45,
  walking_street: 60,
  food_street: 60,
  attraction: 60,
  bar_nightlife: 90,
  entertainment: 90,
  sports_recreation: 60,
  wellness: 60,
});
export interface DurationInput {
  interval?: { startMs: number; endMs: number; movable: boolean };
  overrideMinutes?: number | null;
  savedMinutes?: number | null;
  poiMinutes?: number | null;
  taxonomy: string;
}
export function duration(input: DurationInput) {
  const { interval, overrideMinutes } = input;
  if (
    interval &&
    (!Number.isSafeInteger(interval.startMs) ||
      !Number.isSafeInteger(interval.endMs) ||
      interval.endMs <= interval.startMs)
  )
    throw new RangeError('INVALID_INTERVAL');
  const usableMinutes = (n: number) =>
    Number.isSafeInteger(Math.round(n * 60000)) && Math.round(n * 60000) > 0;
  if (overrideMinutes != null && !usableMinutes(overrideMinutes))
    throw new RangeError('INVALID_DURATION_OVERRIDE');
  if (interval && (!interval.movable || overrideMinutes == null))
    return { minutes: (interval.endMs - interval.startMs) / 60000, origin: 'INTERVAL' } as const;
  if (overrideMinutes != null)
    return { minutes: overrideMinutes, origin: 'USER_OVERRIDE' } as const;
  for (const [origin, minutes] of [
    ['SAVED', input.savedMinutes],
    ['POI_ESTIMATE', input.poiMinutes],
  ] as const) {
    if (minutes != null && usableMinutes(minutes)) return { minutes, origin };
  }
  if (Object.hasOwn(estimates, input.taxonomy))
    return {
      minutes: estimates[input.taxonomy]!,
      origin: 'POLICY_ESTIMATE',
      policy: 'dss-duration-v1',
    } as const;
  return { minutes: null, origin: 'NEEDS_DURATION' } as const;
}
export type TravelMode = 'DRIVING' | 'WALKING' | 'CYCLING';
export type OccurrenceRef =
  | { activity_id: string }
  | { selected_location_id: string; occurrence_key: string; intent: 'CREATE_ACTIVITY' };
export interface DayScope {
  scheduled_date: string;
  available_windows: readonly { starts_at: string; ends_at: string }[];
  requested: readonly OccurrenceRef[];
  movable_activity_ids: readonly string[];
  duration_overrides?: readonly { occurrence: OccurrenceRef; minutes: number }[];
  start_anchor?: { selected_location_id: string };
  end_anchor?: { selected_location_id: string };
}
export interface RouteOrderRequest {
  expected_plan_version: number;
  region_codes?: readonly (typeof DSS_SCOPE)[number][];
  travel_mode: TravelMode;
  apply_mode: 'ORDER_ONLY' | 'ORDER_AND_TIME';
  days: readonly DayScope[];
}
export interface Assessment {
  completeness: 'COMPLETE' | 'PARTIAL';
  feasibility: 'FEASIBLE' | 'INFEASIBLE' | 'INDETERMINATE';
  scheduled: number;
  retained_fixed: number;
  unplaced: number;
}
export interface ApplyRouteGroups {
  expected_plan_version: number;
  item_ids: readonly string[];
}
