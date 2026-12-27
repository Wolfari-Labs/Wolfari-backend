import type { EngineVisit, TimeRange } from './engine-types';
import type { Hours } from './facts';

const DAY = 86400000;
const MINUTE = 60000;
type Period = TimeRange & { lastAdmissionMs?: number };
export interface Availability {
  periods: readonly Period[] | null;
  /** Entry is allowed inside these intervals. They do not constrain departure. */
  admissionPeriods?: readonly TimeRange[];
  /** Estimated opening intervals, used as a preference only. */
  preferredPeriods?: readonly TimeRange[];
  reasons: readonly string[];
}
const formatters = new Map<string, Intl.DateTimeFormat>();
function localTime(ms: number, zone: string): number {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    if (formatters.size < 256) formatters.set(zone, formatter);
  }
  const parts = Object.fromEntries(formatter.formatToParts(ms).map((p) => [p.type, p.value]));
  return Date.UTC(
    +parts.year,
    +parts.month - 1,
    +parts.day,
    +parts.hour,
    +parts.minute,
    +parts.second,
  );
}

function toInstant(wall: number, zone: string): number | null {
  const matches = new Set<number>();
  for (const guess of [wall - DAY, wall + DAY]) {
    const candidate = wall - (localTime(guess, zone) - guess);
    if (localTime(candidate, zone) === wall) matches.add(candidate);
  }
  // Ambiguous or nonexistent local time cannot provide verified opening evidence.
  return matches.size === 1 ? [...matches][0] : null;
}

function periodsFor(hours: Hours, bounds: readonly TimeRange[]): TimeRange[] | null {
  const zone = hours.timezone || 'Asia/Ho_Chi_Minh';
  const days = new Set<number>();
  for (const { startMs, endMs } of bounds) {
    const first = Math.floor(localTime(startMs, zone) / DAY) * DAY;
    const last = Math.floor(localTime(endMs - 1, zone) / DAY) * DAY;
    // Daily search is bounded even if a legacy appointment spans years.
    // Unknown venue coverage is preferable to expanding unbounded calendar data.
    if (last - first > 7 * DAY) return null;
    for (let day = first - DAY; day <= last; day += DAY) days.add(day);
  }
  const periods: TimeRange[] = [];
  for (const day of days) {
    const d = new Date(day),
      date = d.toISOString().slice(0, 10);
    const weekday = d.getUTCDay() || 7;
    const exceptions = hours.exceptions.filter((e) => e.date === date);
    if (exceptions.length > 1) return null;
    const openings = exceptions[0]?.windows ?? hours.windows.filter((w) => w.weekday === weekday);
    for (const { start_minute: open, end_minute: close } of openings) {
      if (
        !Number.isInteger(open) ||
        !Number.isInteger(close) ||
        open < 0 ||
        open >= 1440 ||
        close < 0 ||
        close > 1440 ||
        open === close
      )
        return null;
      const startMs = toInstant(day + open * MINUTE, zone);
      const endMs = toInstant(day + close * MINUTE + (close < open ? DAY : 0), zone);
      if (startMs === null || endMs === null || endMs <= startMs) return null;
      if (bounds.some((b) => startMs < b.endMs && b.startMs < endMs))
        periods.push({ startMs, endMs });
    }
  }
  periods.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  // P1 splits overnight hours into touching windows at midnight.
  const merged: TimeRange[] = [];
  for (const p of periods) {
    const last = merged[merged.length - 1];
    if (last && p.startMs <= last.endMs) last.endMs = Math.max(last.endMs, p.endMs);
    else merged.push(p);
  }
  return merged;
}

/** What is known about access in these hours. The team's approval settles what was unverified. */
export function accessPeriods(visit: EngineVisit, bounds: readonly TimeRange[]): Availability {
  const access = recordedAccess(visit, bounds);
  return visit.approved
    ? { ...access, reasons: access.reasons.filter((r) => !APPROVAL_SETTLES.has(r)) }
    : access;
}
const APPROVAL_SETTLES = new Set(['OPENING_HOURS_UNVERIFIED', 'STALE_OPENING_HOURS']);
function recordedAccess(visit: EngineVisit, bounds: readonly TimeRange[]): Availability {
  const unknown = { periods: null, reasons: ['OPENING_HOURS_UNVERIFIED'] };
  const field = visit.hours;
  if (
    !field ||
    !field.value ||
    !Array.isArray(field.value.windows) ||
    !Array.isArray(field.value.exceptions) ||
    !['ACCESS', 'LAST_ADMISSION'].includes(field.value.kind) ||
    field.status !== 'SOURCE_SUPPORTED' ||
    !field.value.parser_version
  )
    return unknown;
  try {
    const periods = periodsFor(field.value, bounds);
    if (!periods) return unknown;
    if (field.value.estimated)
      return {
        periods: null,
        reasons: unknown.reasons,
        ...(field.value.kind === 'ACCESS' ? { preferredPeriods: periods } : {}),
      };
    const reasons: string[] = [];
    if (field.stale) reasons.push('STALE_OPENING_HOURS');
    if (field.stale === null || field.origin === 'LEGACY_UNVERIFIED')
      reasons.push('OPENING_HOURS_UNVERIFIED');
    if (field.value.kind === 'LAST_ADMISSION') {
      // Last entry can be known independently of the site's access/closing time.
      return {
        periods: null,
        admissionPeriods: periods,
        reasons: [...new Set([...reasons, 'OPENING_HOURS_UNVERIFIED'])],
      };
    }
    const admission = visit.lastAdmissionMs;
    if (
      admission &&
      (admission.length !== periods.length || admission.some((t) => !Number.isSafeInteger(t)))
    ) {
      reasons.push('LAST_ADMISSION_UNVERIFIED');
      return { periods, reasons };
    }
    return { periods: periods.map((p, i) => ({ ...p, lastAdmissionMs: admission?.[i] })), reasons };
  } catch (e) {
    if (e instanceof RangeError) return unknown;
    throw e;
  }
}

export function fitVisit(
  arrival: number,
  durationMs: number,
  windows: readonly TimeRange[],
  hours: Availability,
  lastAdmission?: readonly number[],
): { interval: TimeRange; slack: number } | { reason: string } {
  if (hours.periods?.length === 0) return { reason: 'CLOSED_FOR_DATE' };
  let reason = 'NO_AVAILABLE_WINDOW';
  for (const window of windows) {
    if (Math.max(arrival, window.startMs) + durationMs > window.endMs) continue;
    for (const period of hours.periods ?? [window]) {
      let startMs = Math.max(arrival, window.startMs, period.startMs);
      if (hours.admissionPeriods) {
        const admission = hours.admissionPeriods.find((a) => a.endMs >= startMs);
        if (!admission) {
          reason = 'LAST_ADMISSION_PASSED';
          continue;
        }
        startMs = Math.max(startMs, admission.startMs);
      }
      const endMs = startMs + durationMs;
      if (endMs > Math.min(period.endMs, window.endMs)) {
        if (reason !== 'LAST_ADMISSION_PASSED') reason = 'NO_OPEN_INTERVAL_LONG_ENOUGH';
        continue;
      }
      const deadline = 'lastAdmissionMs' in period ? period.lastAdmissionMs : undefined;
      if (
        (typeof deadline === 'number' && startMs > deadline) ||
        (!hours.periods && lastAdmission?.length === 1 && startMs > lastAdmission[0])
      ) {
        reason = 'LAST_ADMISSION_PASSED';
        continue;
      }
      return { interval: { startMs, endMs }, slack: Math.min(period.endMs, window.endMs) - endMs };
    }
  }
  return { reason };
}
