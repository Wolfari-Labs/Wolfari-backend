import { iso } from '../trip-common';
import type { AccessRow } from './plan.projection';
import { localDay } from './dss-snapshot';

export type DayWindow = { date: string; startMs: number; endMs: number };
type TripTime = Pick<AccessRow, 'start_at' | 'end_at' | 'timezone'>;

const MINUTE = 60_000;
const DAY = 86_400_000;
/** Less than this is not a day to plan, only the trip's edge. */
const SHORTEST_DAY_MS = 60 * MINUTE;

function wallClock(ms: number, zone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(ms)
      .map((part) => [part.type, Number(part.value)]),
  ) as Record<string, number>;
  return Date.UTC(parts.year!, parts.month! - 1, parts.day, parts.hour, parts.minute, parts.second);
}
/** The instant a local clock shows this minute. The second pass settles a change of offset. */
export function zonedInstant(date: string, minute: number, zone: string): number {
  const wall = Date.parse(date + 'T00:00:00Z') + minute * MINUTE;
  let instant = wall;
  for (let pass = 0; pass < 2; pass++) instant += wall - wallClock(instant, zone);
  return instant;
}

/** Every local date the trip touches; its end is exclusive. */
export function tripDates(trip: TripTime): string[] {
  const last = localDay(new Date(Date.parse(iso(trip.end_at)) - 1).toISOString(), trip.timezone);
  const dates: string[] = [];
  let day = Date.parse(localDay(iso(trip.start_at), trip.timezone) + 'T00:00:00Z');
  for (; day <= Date.parse(last + 'T00:00:00Z'); day += DAY)
    dates.push(new Date(day).toISOString().slice(0, 10));
  return dates;
}

/**
 * The hours the group can use on each date: its own day, cut to the trip and to what is left of
 * today. A date with no usable hour is left out.
 */
export function dayWindows(
  trip: TripTime,
  dates: readonly string[],
  hours: { start: number; end: number },
  now: number,
): DayWindow[] {
  const from = Math.max(
    Date.parse(iso(trip.start_at)),
    // Nobody leaves this very minute, so today continues at the next quarter of an hour.
    Math.ceil(now / (15 * MINUTE)) * 15 * MINUTE,
  );
  const until = Date.parse(iso(trip.end_at));
  return dates
    .map((date) => ({
      date,
      startMs: Math.max(from, zonedInstant(date, hours.start, trip.timezone)),
      endMs: Math.min(until, zonedInstant(date, hours.end, trip.timezone)),
    }))
    .filter((day) => day.endMs - day.startMs >= SHORTEST_DAY_MS);
}
