import { DSS_POLICY, duration } from './index';
import type { EngineDay, EngineVisit, TimeRange } from './engine-types';
import { occurrenceId, validInterval } from './engine-types';
import { MEAL_BIT, mealPlannedAt, mealStarts } from './meal-times';
import { accessPeriods } from './opening-hours';
import { dropCost, missedEventCost, PLAN_COST, WRONG_TIME_COST } from './plan-costs';
import { placeHabits, type Habits } from './place-habits';
import type { PreferredTime } from './planner-contract';

/** A place this long fills the day: Ba Na Hills, an island. After a five-hour cruise it does not. */
const WHOLE_DAY_MINUTES = 330;

/** Local midnight. Every supported place is in Vietnam, which has no daylight saving time. */
const midnightOf = (date: string) => Date.parse(date + 'T00:00:00+07:00');
const appliesOn = (time: PreferredTime, weekday: number) =>
  !time.weekdays?.length || time.weekdays.includes(weekday);
const lengthOf = ({ start_minute, end_minute }: PreferredTime) =>
  end_minute - start_minute + (end_minute <= start_minute ? 1440 : 0);

/** Good times on one date, and whether another weekday has a special event instead. */
function goodTimes(preferred: readonly PreferredTime[], midnight: number) {
  const weekday = new Date(midnight + 7 * 3600000).getUTCDay() || 7;
  const today = preferred.filter((time) => appliesOn(time, weekday));
  // Times that exist only on other weekdays still say when the place is at its best.
  const times = today.length ? today : preferred;
  const longest = Math.max(0, ...times.map(lengthOf));
  // A much narrower time on some weekdays marks an event, like a show at a fixed hour.
  const event = preferred.some((time) => time.weekdays?.length && lengthOf(time) * 2 <= longest);
  const isShow = (time: PreferredTime) => Boolean(time.weekdays?.length) && lengthOf(time) <= 60;
  return {
    ranges: times.map((time) => {
      const startMs = midnight + time.start_minute * 60000;
      return { startMs, endMs: startMs + lengthOf(time) * 60000, isShow: isShow(time) };
    }),
    eventElsewhere: event || !today.length,
  };
}

/**
 * The group's own lunch stays lunch, even on a beach, so the habits of the place do not apply. A
 * cafe keeps its habits, because a coffee is saved with the same activity type as a meal.
 */
function ownMeal(v: EngineVisit, habits: Habits, midnight: number): Habits {
  if (!v.isMeal || !v.interval || v.taxonomy === 'cafe') return habits;
  const planned = mealPlannedAt(v.interval.startMs - midnight);
  if (habits.isMeal) return planned === 'SNACK' ? habits : { ...habits, meals: [planned] };
  return { ...habits, isMeal: true, meals: [planned], preferred: [], reviewed: false };
}

function prepareVisit(v: EngineVisit, i: number, windows: readonly TimeRange[], midnight: number) {
  if (v.interval && !validInterval(v.interval)) throw new RangeError('INVALID_INTERVAL');
  const d = duration({
    ...v,
    interval: v.interval && { ...v.interval, movable: v.requested && v.movable },
  });
  const fixed = Boolean(v.interval && (!v.movable || !v.requested));
  const eligible =
    v.requested && !fixed && !v.unavailableReason && v.node !== null && d.minutes !== null;
  const hours = accessPeriods(v, v.interval ? [...windows, v.interval] : windows);
  const month = new Date(midnight + 7 * 3600000).getUTCMonth() + 1;
  const habits = ownMeal(v, placeHabits(v, month), midnight);
  const good = goodTimes(habits.preferred, midnight);
  return {
    i,
    id: occurrenceId(v),
    v,
    fixed,
    d,
    eligible,
    hours,
    durationMs: Math.round((d.minutes ?? 0) * 60000),
    wholeDay: (d.minutes ?? 0) >= WHOLE_DAY_MINUTES,
    area: habits.area,
    outOfSeason: habits.outOfSeason,
    meals: habits.meals,
    mealBits: habits.meals.reduce((bits, meal) => bits | MEAL_BIT[meal], 0),
    isMeal: habits.isMeal,
    goodTimes: good.ranges,
    // A saved meal is not one restaurant among many, so it is as hard to drop as any other stop.
    dropCost: dropCost(habits.priority, d.minutes ?? 0, habits.isMeal && !v.isMeal),
    wrongTimeCost: Math.round(
      (habits.reviewed ? WRONG_TIME_COST[habits.priority] : PLAN_COST.usualTime) *
        Math.min(2.5, Math.max(1, (d.minutes ?? 0) / 75)),
    ),
    dateCost: habits.preferred.length && good.eventElsewhere ? missedEventCost(habits.priority) : 0,
    /** Later starts worth waiting for, on top of the earliest possible one. */
    startTargets: [
      ...good.ranges.map((r) => r.startMs),
      ...(hours.preferredPeriods ?? []).map((r) => r.startMs),
      ...(habits.isMeal ? mealStarts(habits.meals).map((ms) => midnight + ms) : []),
      ...(v.isMeal && v.interval ? [v.interval.startMs] : []),
    ].sort((a, b) => a - b),
  };
}
export type PreparedVisit = ReturnType<typeof prepareVisit>;

/** Resolves hours, durations and habits once. The caller checks the size of the request. */
export function prepareVisits(day: EngineDay) {
  if (!day.windows.length || day.windows.some((w) => !validInterval(w)))
    throw new RangeError('INVALID_WINDOW');
  const midnight = midnightOf(day.date);
  const windows = [...day.windows].sort((a, b) => a.startMs - b.startMs);
  const visits = day.visits.map((v, i) => prepareVisit(v, i, windows, midnight));
  return {
    day,
    midnight,
    windows,
    visits,
    ids: visits.map((v) => v.id),
    mealBreaks: day.applyMode === 'ORDER_AND_TIME' && day.mealBreaks !== false,
    hasBarrier: visits.some((o) => !o.v.requested && !o.v.interval),
  };
}
export type Prepared = ReturnType<typeof prepareVisits>;

export function prepareDay(day: EngineDay): Prepared {
  const ids = day.visits.map(occurrenceId);
  if (new Set(ids).size !== ids.length || ids.some((id) => !id))
    throw new RangeError('DUPLICATE_OCCURRENCE');
  const nodes = new Set(
    [...day.visits.map((v) => v.node), day.startAnchor, day.endAnchor].filter(
      (n) => n != null && n >= 0,
    ),
  );
  if (
    nodes.size > DSS_POLICY.nodesPerDay ||
    day.visits.length > DSS_POLICY.inspectedOccurrences ||
    day.visits.filter((v) => v.requested).length > DSS_POLICY.requestedPerDay
  )
    throw new RangeError('DSS_SCOPE_TOO_LARGE');
  return prepareVisits(day);
}

export interface Sequence {
  order: readonly number[];
  /** Visits the engine may time. The others keep their saved time. */
  active: ReadonlySet<number>;
}
/** Timed activities can be saved out of order. The clock runs in time order, whatever the list says. */
export function inTimeOrder(
  input: Prepared,
  order: readonly number[],
  active?: ReadonlySet<number>,
) {
  const isTimed = (i: number) => !active?.has(i) && input.visits[i].v.interval !== undefined;
  const timed = order
    .filter(isTimed)
    .sort(
      (a, b) => input.visits[a].v.interval!.startMs - input.visits[b].v.interval!.startMs || a - b,
    );
  let next = 0;
  return order.map((i) => (isTimed(i) ? timed[next++] : i));
}
/**
 * What stands before anything is scheduled. The old time of a movable visit is only kept for the
 * ones in `reserved`, so that a faulty old plan does not stand in the way of a better one.
 */
export function baseSequence(input: Prepared, reserved?: ReadonlySet<number>): Sequence {
  const kept = input.visits.filter(
    (o) => !o.v.requested || (o.v.interval && (!reserved || !o.eligible || reserved.has(o.i))),
  );
  return {
    order: inTimeOrder(
      input,
      kept.map((o) => o.i),
    ),
    active: new Set(),
  };
}
