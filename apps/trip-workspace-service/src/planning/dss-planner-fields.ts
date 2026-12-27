import {
  parseDssInstant,
  type DayResult,
  type PlannedBreak,
  type PlanQuality,
  type VisitExplanation,
  type VisitReason,
} from '@wolfari/dss-core';
import { amount, check, fields, isList, wholeAmount } from './dss-check';
import { localDay } from './dss-snapshot';

const REASONS: readonly VisitReason[] = [
  'FIXED',
  'OPENS_LATE',
  'CLOSES_EARLY',
  'BEST_TIME',
  'MEAL_TIME',
  'WHOLE_DAY',
  'SAME_AREA',
  'NEAR_PREVIOUS',
];
// 24:00 is the end of a day, never the start of one.
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function checkTravel(value: unknown): { minutes: number; km: number } {
  const { minutes, km } = fields(value);
  check(amount(minutes) && amount(km));
  return { minutes, km };
}
export function checkQuality(value: unknown): PlanQuality {
  const { travel_minutes, travel_km, closed_visits, tight_transfers, overlaps } = fields(value);
  check(amount(travel_minutes) && amount(travel_km));
  check(wholeAmount(closed_visits) && wholeAmount(tight_transfers) && wholeAmount(overlaps));
  return { travel_minutes, travel_km, closed_visits, tight_transfers, overlaps };
}
function checkExplanation(value: unknown): VisitExplanation {
  const { reasons, travel_from_previous, open } = fields(value);
  check(isList(reasons) && new Set(reasons).size === reasons.length);
  check(reasons.every((r) => (REASONS as readonly unknown[]).includes(r)));
  let opening: VisitExplanation['open'] = null;
  if (open !== null) {
    const { start, end } = fields(open);
    check(typeof start === 'string' && CLOCK.test(start));
    check(typeof end === 'string' && (CLOCK.test(end) || end === '24:00'));
    opening = { start, end };
  }
  return {
    reasons: reasons as VisitReason[],
    travel_from_previous: travel_from_previous === null ? null : checkTravel(travel_from_previous),
    open: opening,
  };
}
function checkBreaks(value: unknown, date: string, timezone: string): PlannedBreak[] {
  check(isList(value));
  return value.map((item) => {
    const { kind, starts_at, ends_at } = fields(item);
    check(kind === 'LUNCH' || kind === 'DINNER');
    const start = parseDssInstant(starts_at),
      end = parseDssInstant(ends_at);
    check(end > start && localDay(new Date(start).toISOString(), timezone) === date);
    return {
      kind,
      starts_at: new Date(start).toISOString(),
      ends_at: new Date(end).toISOString(),
    };
  });
}

/** Checks what a day says beyond its visits. An older Travel release leaves all of it out. */
export function plannerDay(day: DayResult, timezone: string): DayResult {
  const { breaks, travel } = day;
  return {
    ...day,
    outcomes: day.outcomes.map((outcome) => {
      const { explanation } = outcome as { explanation?: unknown };
      if (explanation === undefined) return outcome;
      check(outcome.status !== 'UNPLACED');
      return { ...outcome, explanation: checkExplanation(explanation) };
    }),
    ...(breaks === undefined ? {} : { breaks: checkBreaks(breaks, day.scheduled_date, timezone) }),
    ...(travel === undefined ? {} : { travel: checkTravel(travel) }),
  };
}
