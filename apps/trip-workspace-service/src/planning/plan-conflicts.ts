/**
 * Advisory schedule checks over one Plan snapshot. Nothing here blocks a write: a group may
 * split up on purpose, so the client shows these as warnings.
 */

export type ConflictKind = 'OVERLAP' | 'TIGHT_TRANSFER' | 'LONG_DAY' | 'PAST_MIDNIGHT';

export interface PlanConflictView {
  kind: ConflictKind;
  plan_date: string;
  activity_ids: string[];
  overlap_seconds?: number;
  gap_seconds?: number;
  travel_seconds?: number;
  planned_seconds?: number;
}

export interface ConflictActivity {
  id: string;
  starts_at: string | null;
  ends_at: string | null;
  scheduled_date: string | null;
  selected_location_id: string | null;
  position: number;
}

export interface ConflictLocation {
  id: string;
  latitude: string | null;
  longitude: string | null;
}

export interface Transfer {
  from: string;
  to: string;
  date: string;
  gapSeconds: number;
  fromPoint: { latitude: number; longitude: number };
  toPoint: { latitude: number; longitude: number };
}

/** More planned time than this in a day is flagged as a long day. */
export const LONG_DAY_SECONDS = 12 * 3600;
/** Gaps at least this long are never checked against a drive time. */
export const TRANSFER_CHECK_SECONDS = 3 * 3600;
/** At most this many drive times are looked up for one Plan. */
export const MAX_TRANSFER_LOOKUPS = 40;

const localDate = (instant: string, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(instant));

interface Timed {
  id: string;
  start: number;
  end: number;
  date: string;
  location: string | null;
  position: number;
}

/** Activities with both times, ordered by start, then plan order. */
function timedActivities(activities: ConflictActivity[], timeZone: string): Timed[] {
  return activities
    .filter((activity) => activity.starts_at !== null && activity.ends_at !== null)
    .map((activity) => ({
      id: activity.id,
      start: Date.parse(activity.starts_at!),
      end: Date.parse(activity.ends_at!),
      date: activity.scheduled_date ?? localDate(activity.starts_at!, timeZone),
      location: activity.selected_location_id,
      position: activity.position,
    }))
    .filter((activity) => activity.end >= activity.start)
    .sort((first, second) => first.start - second.start || first.position - second.position);
}

function byDate(items: Timed[]) {
  const days = new Map<string, Timed[]>();
  for (const item of items) days.set(item.date, [...(days.get(item.date) ?? []), item]);
  return days;
}

function point(location: ConflictLocation | undefined) {
  if (!location || location.latitude === null || location.longitude === null) return null;
  const latitude = Number(location.latitude),
    longitude = Number(location.longitude);
  return Number.isFinite(latitude) && Number.isFinite(longitude) ? { latitude, longitude } : null;
}

/**
 * Back-to-back activities at two different places with a short gap: the transfers worth a
 * drive-time lookup. Overlapping pairs are left to the overlap check.
 */
export function transfersToCheck(
  activities: ConflictActivity[],
  locations: ConflictLocation[],
  timeZone: string,
): Transfer[] {
  const places = new Map(locations.map((location) => [location.id, location]));
  const transfers: Transfer[] = [];
  for (const [date, day] of byDate(timedActivities(activities, timeZone))) {
    for (let index = 1; index < day.length; index += 1) {
      const before = day[index - 1]!,
        after = day[index]!;
      if (!before.location || !after.location || before.location === after.location) continue;
      const gapSeconds = Math.round((after.start - before.end) / 1000);
      if (gapSeconds < 0 || gapSeconds >= TRANSFER_CHECK_SECONDS) continue;
      const fromPoint = point(places.get(before.location)),
        toPoint = point(places.get(after.location));
      if (!fromPoint || !toPoint) continue;
      if (fromPoint.latitude === toPoint.latitude && fromPoint.longitude === toPoint.longitude)
        continue;
      transfers.push({ from: before.id, to: after.id, date, gapSeconds, fromPoint, toPoint });
    }
  }
  return transfers.slice(0, MAX_TRANSFER_LOOKUPS);
}

/** Key for a drive-time lookup between two activities. */
export const transferKey = (from: string, to: string) => `${from}>${to}`;

/**
 * Every conflict in the Plan. `travel` holds the drive time in seconds for each looked-up
 * transfer (by `transferKey`); a missing entry means the transfer was not checked.
 */
export function findConflicts(
  activities: ConflictActivity[],
  locations: ConflictLocation[],
  timeZone: string,
  travel: ReadonlyMap<string, number>,
): PlanConflictView[] {
  const conflicts: PlanConflictView[] = [];
  const timed = timedActivities(activities, timeZone);

  for (const [date, day] of byDate(timed)) {
    for (let first = 0; first < day.length; first += 1) {
      for (let second = first + 1; second < day.length; second += 1) {
        const a = day[first]!,
          b = day[second]!;
        if (b.start >= a.end) break;
        const overlap = Math.min(a.end, b.end) - b.start;
        if (overlap <= 0) continue;
        conflicts.push({
          kind: 'OVERLAP',
          plan_date: date,
          activity_ids: [a.id, b.id],
          overlap_seconds: Math.round(overlap / 1000),
        });
      }
    }

    // Planned time is the union of the day's intervals, so overlaps are not counted twice.
    let planned = 0;
    let run: { start: number; end: number } | null = null;
    for (const item of day) {
      if (run && item.start <= run.end) run.end = Math.max(run.end, item.end);
      else {
        if (run) planned += run.end - run.start;
        run = { start: item.start, end: item.end };
      }
    }
    if (run) planned += run.end - run.start;
    const plannedSeconds = Math.round(planned / 1000);
    if (plannedSeconds > LONG_DAY_SECONDS)
      conflicts.push({
        kind: 'LONG_DAY',
        plan_date: date,
        activity_ids: day.map((item) => item.id),
        planned_seconds: plannedSeconds,
      });
  }

  for (const transfer of transfersToCheck(activities, locations, timeZone)) {
    const seconds = travel.get(transferKey(transfer.from, transfer.to));
    if (seconds === undefined || seconds <= transfer.gapSeconds) continue;
    conflicts.push({
      kind: 'TIGHT_TRANSFER',
      plan_date: transfer.date,
      activity_ids: [transfer.from, transfer.to],
      gap_seconds: transfer.gapSeconds,
      travel_seconds: Math.round(seconds),
    });
  }

  for (const item of timed) {
    const endDate = localDate(new Date(item.end).toISOString(), timeZone);
    const startDate = localDate(new Date(item.start).toISOString(), timeZone);
    // Ending exactly at midnight still belongs to the day it started.
    const endsAtMidnight = localDate(new Date(item.end - 1).toISOString(), timeZone) === startDate;
    if (endDate > startDate && !endsAtMidnight)
      conflicts.push({ kind: 'PAST_MIDNIGHT', plan_date: item.date, activity_ids: [item.id] });
  }

  const order: Record<ConflictKind, number> = {
    OVERLAP: 0,
    TIGHT_TRANSFER: 1,
    PAST_MIDNIGHT: 2,
    LONG_DAY: 3,
  };
  return conflicts.sort(
    (first, second) =>
      first.plan_date.localeCompare(second.plan_date) || order[first.kind] - order[second.kind],
  );
}
