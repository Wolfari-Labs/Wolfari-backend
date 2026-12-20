import type { DayScope, ProposedOperation } from '@wolfari/dss-core';
import { fail, type QueryClient } from '../trip-common';
import type { AccessRow } from './plan.projection';

type TripBounds = Pick<AccessRow, 'start_at' | 'end_at' | 'timezone'>;
type WindowScope = Pick<DayScope, 'scheduled_date' | 'available_windows'>;
type Interval = { starts_at: string; ends_at: string; date?: string };

/** Check only requested changes, never reject legacy context merely because it is out of range.
 * PostgreSQL evaluates all local dates in one pass, including skipped dates and DST transitions.
 */
export async function assertDssBounds(
  client: QueryClient,
  access: TripBounds,
  dates: readonly string[],
  operations: readonly ProposedOperation[] = [],
  options: { days?: readonly WindowScope[]; recheck?: boolean } = {},
) {
  const localDates = new Set(dates);
  const intervals: Interval[] = [];
  for (const day of options.days ?? []) {
    localDates.add(day.scheduled_date);
    for (const window of day.available_windows)
      intervals.push({ ...window, date: day.scheduled_date });
  }
  for (const op of operations) {
    if (op.type === 'CREATE_ACTIVITY') localDates.add(op.scheduled_date);
    if (op.type === 'SET_TIME') intervals.push(op);
  }
  if (!localDates.size && !intervals.length) return;
  const violation = (
    await client.query<{ reason: string }>(
      `WITH days AS (
         SELECT d::timestamp AT TIME ZONE $2 AS day_start,
                (d+1)::timestamp AT TIME ZONE $2 AS day_end
         FROM unnest($1::date[]) AS dates(d)
       ), spans AS (
         SELECT * FROM unnest($5::timestamptz[], $6::timestamptz[], $7::date[]) AS i(lo,hi,local_day)
       )
       SELECT 'INVALID_AVAILABLE_WINDOWS' AS reason FROM spans
         WHERE local_day IS NOT NULL AND ((lo AT TIME ZONE $2)::date <> local_day
           OR ((hi - interval '1 microsecond') AT TIME ZONE $2)::date <> local_day)
       UNION ALL
       SELECT 'OUTSIDE_TRIP' FROM days WHERE day_end <= day_start
         OR day_start >= $4::timestamptz OR day_end <= $3::timestamptz
       UNION ALL
       SELECT 'OUTSIDE_TRIP' FROM spans WHERE hi <= lo OR lo < $3::timestamptz OR hi > $4::timestamptz
       LIMIT 1`,
      [
        [...localDates],
        access.timezone,
        access.start_at,
        access.end_at,
        intervals.map((i) => i.starts_at),
        intervals.map((i) => i.ends_at),
        intervals.map((i) => i.date ?? null),
      ],
    )
  ).rows[0];
  if (!violation) return;
  if (options.recheck) return fail('STATE_CONFLICT', 409, { reason: 'NEW_PREVIEW_REQUIRED' });
  return fail('VALIDATION_FAILED', 400, { reason: violation.reason });
}
