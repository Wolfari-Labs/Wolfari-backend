/**
 * Trip planner contract: docs/implementation/travel-dss/design/TRIP_PLANNER.md.
 *
 * `auto` asks the server to build the whole route-order request from the plan. The answer is an
 * ordinary route-order proposal, so preview, apply, expiry and permissions stay as they are.
 */
import type { RouteOrderRequest, TravelMode } from './index';

export const PACES = ['RELAXED', 'BALANCED', 'PACKED'] as const;
export type Pace = (typeof PACES)[number];
export const MEALS = ['BREAKFAST', 'LUNCH', 'DINNER', 'SNACK'] as const;
export type Meal = (typeof MEALS)[number];

/** Everything is optional: the server fills in what a traveller should not have to type. */
export interface AutoPlanRequest {
  /** Default: every day of the trip that is not over. */
  dates?: readonly string[];
  /** Saved places to schedule. Default: every saved place that no activity uses yet. */
  selected_location_ids?: readonly string[];
  /** Timed activities to keep as they are. Default: transport and accommodation. */
  locked_activity_ids?: readonly string[];
  /** Local wall clock, HH:mm. Defaults 08:00 and 22:00, cut to the trip's own start and end. */
  day_start?: string;
  day_end?: string;
  /** Default BALANCED. */
  pace?: Pace;
  /** Keep time free for lunch, and for dinner on a long day. Default true. */
  meal_breaks?: boolean;
  /** Where every day starts and ends. Default: the saved accommodation, when there is exactly one. */
  base_location_id?: string | null;
}
export interface AutoRouteRequest {
  expected_plan_version: number;
  /** Default DRIVING. */
  travel_mode?: TravelMode;
  auto: AutoPlanRequest;
}

/** Weekdays are 1 (Monday) to 7 (Sunday). An omitted list means every day. */
export interface PreferredTime {
  start_minute: number;
  end_minute: number;
  weekdays?: readonly number[];
}
/** Travel knowledge about one place, stored per curation release in `poi_planning`. */
export interface PlanningProfile {
  /** 5 is a must-see, 1 is a detour. */
  priority: 1 | 2 | 3 | 4 | 5;
  area: string | null;
  preferred: readonly PreferredTime[];
  /** Months 1-12 when the place is worth visiting. Null means all year. */
  season: readonly number[] | null;
  meals: readonly Meal[];
  indoor: boolean | null;
  ticket_vnd: { min: number; max: number } | null;
  tip: string | null;
}

/** Why a visit is where it is. Clients show at most two, in this order. */
export type VisitReason =
  | 'FIXED'
  | 'OPENS_LATE'
  | 'CLOSES_EARLY'
  | 'BEST_TIME'
  | 'MEAL_TIME'
  | 'WHOLE_DAY'
  | 'SAME_AREA'
  | 'NEAR_PREVIOUS';
/** Why a place is left out of every day, in addition to the existing engine reasons. */
export type UnassignedReason =
  | 'DAYS_FULL'
  | 'CLOSED_ON_THESE_DAYS'
  | 'OUT_OF_SEASON'
  | 'NO_ROAD_ACCESS'
  | 'OUTSIDE_SUPPORTED_REGION'
  | 'TOO_FAR'
  | 'NEEDS_LOCATION';

export interface VisitExplanation {
  reasons: readonly VisitReason[];
  /** Null for the first visit of a day without a base, or when the leg is unknown. */
  travel_from_previous: { minutes: number; km: number } | null;
  /** Opening interval used on that day, local HH:mm. Null when open all day or unknown. */
  open: { start: string; end: string } | null;
}
export interface PlannedBreak {
  kind: 'LUNCH' | 'DINNER';
  starts_at: string;
  ends_at: string;
}

export interface PlanQuality {
  travel_minutes: number;
  travel_km: number;
  /** Visits that fall outside opening hours. */
  closed_visits: number;
  /** Pairs of activities with too little time, or none, to get from one to the next. */
  tight_transfers: number;
  overlaps: number;
}
export interface PlanSummary {
  /** CURRENT_PLAN: the times saved now. SAVED_ORDER: the same places visited in the order they were added. */
  baseline: 'CURRENT_PLAN' | 'SAVED_ORDER';
  before: PlanQuality;
  after: PlanQuality;
  scheduled: number;
  requested: number;
  days: readonly {
    date: string;
    visits: number;
    areas: readonly string[];
    starts_at: string | null;
    ends_at: string | null;
    travel_minutes: number;
    travel_km: number;
  }[];
  unassigned: readonly { selected_location_id?: string; activity_id?: string; reason: string }[];
}

/** A place without a day yet, or an existing activity without one. */
export type PoolItem =
  { selected_location_id: string; occurrence_key: string } | { activity_id: string };
/** RPC RecommendRouteOrder with `kind`: choose a day for every pool item. */
export interface AssignDaysRequest {
  kind: 'ASSIGN_DAYS';
  expected_plan_version: number;
  travel_mode: TravelMode;
  pace: Pace;
  meal_breaks: boolean;
  base_location_id: string | null;
  baseline: { kind: PlanSummary['baseline'] };
  days: readonly { date: string; window: { starts_at: string; ends_at: string } }[];
  /** In the order the places were added. */
  pool: readonly PoolItem[];
  /** Activities that keep their day. Only `movable` ones may get another time. */
  fixed_day: readonly { activity_id: string; date: string; movable: boolean }[];
}
export interface AssignDaysResult {
  /** An ordinary ORDER_AND_TIME request; `days` is empty when nothing could be assigned. */
  scope: RouteOrderRequest;
  unassigned: PlanSummary['unassigned'];
  before: PlanQuality;
  areas: readonly { date: string; areas: readonly string[] }[];
}
