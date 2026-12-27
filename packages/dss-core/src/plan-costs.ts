import { DSS_POLICY } from './index';
import type { PlanningProfile } from './planner-contract';

/**
 * What makes one plan better than another, in seconds of waiting around. Everything is a whole
 * number, so comparing two plans never depends on rounding.
 *
 * Leaving a place out costs the most, and about twice as much from one priority to the next.
 */
const minutes = (n: number) => Math.round(n * 60);
type ByPriority = Readonly<Record<PlanningProfile['priority'], number>>;
const DROP_COST: ByPriority = {
  1: minutes(600),
  2: minutes(900),
  3: minutes(1400),
  4: minutes(2800),
  5: minutes(5600),
};
/**
 * A long visit is worth its share of the day. Otherwise a must-see that takes the whole day would
 * lose to a handful of short stops. Restaurants are easy to swap, so none is worth a long detour.
 */
export const dropCost = (
  priority: PlanningProfile['priority'],
  stayMinutes: number,
  isMeal: boolean,
) => Math.round(DROP_COST[priority] * (isMeal ? 0.35 : Math.min(4, Math.max(1, stayMinutes / 90))));
/** A visit entirely at the wrong time of day. A partial miss costs its share, a long visit more. */
export const WRONG_TIME_COST: ByPriority = {
  1: minutes(80),
  2: minutes(120),
  3: minutes(170),
  4: minutes(210),
  5: minutes(250),
};
/** Another weekday has the event, such as the weekend fire show of Dragon Bridge. */
export const missedEventCost = (priority: PlanningProfile['priority']) =>
  Math.round(WRONG_TIME_COST[priority] * 0.7);
export const PLAN_COST = Object.freeze({
  /** Category defaults are a weaker hint than a reviewed profile. */
  usualTime: minutes(150),
  /** Estimated hours may be wrong, so this stays below leaving out an ordinary place. */
  outsideEstimate: minutes(300),
  outsideEstimateShare: minutes(300),
  /** A meal without a restaurant. The group's own choice of restaurant always comes first. */
  openMeal: minutes(20),
  /** Skipping lunch to squeeze in one more ordinary place is not worth it. */
  missedLunch: minutes(2000),
  missedDinner: minutes(1500),
  /** Leaving a far-off area and coming back to it on the same day. */
  backAndForth: minutes(150),
  /** A place that takes the whole day comes first; stops can follow it, never delay it. */
  beforeWholeDay: minutes(300),
});

/**
 * Idle time before a stop: a short pause is free, a long hole in the day is not. People also rest
 * after lunch, and go back to the hotel before they head out for the evening.
 */
export const IDLE_FREE = Object.freeze({ usual: 10, afterLunch: 45, beforeEvening: 90 });
export function idleCost(idleMs: number, freeMinutes: number): number {
  const idle = idleMs / 60000 - freeMinutes;
  // An afternoon off before the evening is still a holiday; a hole between two sights is not.
  const steep = freeMinutes === IDLE_FREE.beforeEvening ? 0.4 : 1.2;
  if (idle <= 0) return 0;
  return minutes(idle * 0.3 + Math.max(0, idle - 50) * steep);
}
/** An hour on the road is worse than an hour of rest: nobody drives back and forth to skip a pause. */
export const travelCost = (travelMs: number) => Math.round((travelMs / 1000) * 1.5);
/** A long drive between two stops breaks the day, on top of the time it takes. */
export const longLegCost = (legMs: number) => minutes(Math.max(0, legMs / 60000 - 35) * 3);
/** Sleeping in is fine, giving away half a day is not. */
export const lateStartCost = (idleMs: number) =>
  minutes((idleMs / 60000) * 0.15 + Math.max(0, idleMs / 60000 - 90) * 2.2);
/** From the first visit to the last. Eleven hours is a full day; more is tiring. */
export const longDayCost = (lengthMs: number) => minutes(Math.max(0, lengthMs / 60000 - 660) * 0.4);
/** After 21:30 every extra minute counts a little, so nothing drifts into the night for free. */
export const lateFinishCost = (lateMs: number) => minutes(Math.max(0, lateMs / 60000) * 0.5);

/** Time kept between two places on top of the drive: parking, walking in, finding the group. */
export const transferBuffer = (legMs: number) =>
  Math.max(DSS_POLICY.transferBufferMs, Math.round(legMs * 0.3));
