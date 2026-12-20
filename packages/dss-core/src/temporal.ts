import type { EngineLeg, ScheduleValidationPage, TimeRange } from './index';
import { validInterval } from './engine-types';
import { DSS_POLICY } from './index';

export interface ValidationActivity {
  id: string;
  date: string;
  startMs: number | null;
  endMs: number | null;
}

type Pair = { from: number; to: number };
type Summary = Pick<
  ScheduleValidationPage,
  'warnings' | 'total_warnings' | 'unchecked_legs' | 'travel_check' | 'has_more'
>;
type Warning = Summary['warnings'][number];

export function overlaps(a: TimeRange, b: TimeRange): boolean {
  return a.startMs < b.endMs && b.startMs < a.endMs;
}

function validateActivities(rows: readonly ValidationActivity[]) {
  if (rows.length > DSS_POLICY.validationActivities) throw new RangeError('DSS_SCOPE_TOO_LARGE');
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row.id || ids.has(row.id)) throw new RangeError('DUPLICATE_ACTIVITY');
    ids.add(row.id);
    if (row.startMs === null && row.endMs === null) continue;
    if (
      row.startMs === null ||
      row.endMs === null ||
      !validInterval({ startMs: row.startMs, endMs: row.endMs })
    )
      throw new RangeError('INVALID_INTERVAL');
  }
}

function adjacency(rows: readonly ValidationActivity[]) {
  validateActivities(rows);
  const pairs: (Pair & { reason?: string })[] = [];
  // Positions are global and days can interleave. Keep each day's saved order and
  // the original indices so Trip and Travel address exactly the same occurrences.
  const days = new Map<string, number[]>();
  for (const [index, row] of rows.entries()) {
    const day = days.get(row.date);
    if (day) day.push(index);
    else days.set(row.date, [index]);
  }
  // A nonlocal inversion makes every intervening adjacency ambiguous, even when its
  // own two timestamps happen to be ordered. Overnight continuity is never implicit.
  for (const day of days.values()) {
    let maxBefore = -Infinity;
    const minAfter = Array<number>(day.length + 1).fill(Infinity);
    for (let i = day.length - 1; i >= 0; i--) {
      minAfter[i] = Math.min(rows[day[i]].startMs ?? Infinity, minAfter[i + 1]);
    }
    for (let i = 1; i < day.length; i++) {
      const from = day[i - 1],
        to = day[i],
        a = rows[from],
        b = rows[to];
      maxBefore = Math.max(maxBefore, a.startMs ?? -Infinity);
      let reason: string | undefined;
      if (maxBefore > minAfter[i]) reason = 'AMBIGUOUS_ORDER';
      else if (a.endMs === null || b.startMs === null) reason = 'MISSING_ACTIVITY_TIME';
      else if (a.endMs > b.startMs) continue; // The overlap scan already accounts for this pair.
      pairs.push({ from, to, reason });
    }
  }
  return pairs;
}

export function validationLegs(rows: readonly ValidationActivity[]): Pair[] {
  return adjacency(rows)
    .filter((p) => !p.reason)
    .map(({ from, to }) => ({ from, to }));
}

export function validateSchedulePage(
  rows: readonly ValidationActivity[],
  legs: readonly EngineLeg[],
  offset = 0,
  pageSize: number = DSS_POLICY.defaultPage,
  uncheckedReason?: string,
  onWarning?: (reason: string, from: number, to: number, missingMs?: number) => void,
): Summary {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > DSS_POLICY.maxPage
  )
    throw new RangeError('INVALID_PAGE');
  const pairs = adjacency(rows);
  const warnings: Warning[] = [];
  let count = 0,
    unchecked = 0,
    checked = 0;
  function emit(reason: string, i: number, j: number, missingMs?: number) {
    onWarning?.(reason, i, j, missingMs);
    if (count >= offset && count - offset < pageSize) {
      warnings.push({
        reason,
        activity_ids: [rows[i].id, rows[j].id],
        ...(missingMs !== undefined && { missing_ms: missingMs }),
      });
    }
    count++;
  }
  // Emit only page-sized objects. Counts include every pair, including nested and
  // cross-date overlaps. Persisting activities and legs suffices to reproduce pages.
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i];
    if (a.startMs === null || a.endMs === null) continue;
    for (let j = i + 1; j < rows.length; j++) {
      const b = rows[j];
      if (b.startMs !== null && b.endMs !== null && a.startMs < b.endMs && b.startMs < a.endMs)
        emit('OVERLAP', i, j);
    }
  }
  let index = 0;
  for (const { from, to, reason } of pairs) {
    const leg = reason ? undefined : legs[index++];
    if (reason === 'AMBIGUOUS_ORDER') emit('ORDER_TIME_MISMATCH', from, to);
    if (
      reason ||
      !leg ||
      leg.durationMs === null ||
      !Number.isSafeInteger(leg.durationMs) ||
      leg.durationMs < 0
    ) {
      unchecked++;
      emit(reason ?? leg?.reason ?? uncheckedReason ?? 'ROUTE_UNAVAILABLE', from, to);
      continue;
    }
    if (leg.stale || leg.isMock) {
      unchecked++;
      if (leg.stale) emit('STALE_ROUTE_EVIDENCE', from, to);
      if (leg.isMock) emit('MOCK_ROUTE_EVIDENCE', from, to);
    } else checked++;
    const deficit = leg.durationMs - (rows[to].startMs! - rows[from].endMs!);
    if (deficit > 0) emit('INSUFFICIENT_TRAVEL_TIME', from, to, deficit);
  }
  if (legs.length !== index && !(legs.length === 0 && uncheckedReason))
    throw new RangeError('LEG_COUNT_MISMATCH');
  return {
    warnings,
    total_warnings: count,
    has_more: offset + warnings.length < count,
    unchecked_legs: unchecked,
    travel_check: unchecked
      ? checked
        ? 'PARTIAL'
        : 'UNCHECKED'
      : uncheckedReason && !checked
        ? 'UNCHECKED'
        : 'CHECKED',
  };
}
