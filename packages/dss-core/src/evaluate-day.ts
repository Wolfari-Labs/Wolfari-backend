import type { TimeRange } from './engine-types';
import { isTimed, timeDay, type Timeline } from './day-timing';
import { fitVisit, type Availability } from './opening-hours';
import type { Prepared, Sequence } from './prepare-day';

/** Checks one timed day and names everything that is wrong or could not be checked. */
export interface Note {
  reason: string;
  indices: number[];
  evidence?: string;
}
export interface Evaluation {
  verdict: 'PASS' | 'FAIL' | 'UNKNOWN';
  seq: Sequence;
  hard: Note[];
  unknown: Note[];
  timed: Map<number, { interval: TimeRange; conditional: boolean }>;
  timeline: Timeline | null;
}
function outsideEstimate({ preferredPeriods }: Availability, visit: TimeRange) {
  return (
    preferredPeriods !== undefined &&
    !preferredPeriods.some((p) => p.startMs <= visit.startMs && visit.endMs <= p.endMs)
  );
}
export function evaluate(input: Prepared, seq: Sequence): Evaluation {
  const timeline = timeDay(input, seq);
  if (isTimed(timeline)) return inspect(input, seq, timeline);
  return {
    verdict: 'FAIL',
    seq,
    hard: [{ reason: timeline.reason, indices: [timeline.index] }],
    unknown: [],
    timed: new Map(),
    timeline: null,
  };
}
export function inspect(input: Prepared, seq: Sequence, timeline: Timeline): Evaluation {
  const { day, visits, windows } = input;
  const hard: Note[] = [],
    unknown: Note[] = [];
  const timed: Evaluation['timed'] = new Map();
  let node: number | null | undefined;
  let previous: number | undefined;
  let latest: number | undefined;
  let barrier = false,
    entered = day.startAnchor === undefined,
    left = day.endAnchor === undefined;
  function leg(to: number | null, indices: number[]) {
    if (node === undefined) return null;
    const found = node !== null && to !== null ? day.matrix[node]?.[to] : undefined;
    const evidence = found?.evidenceId;
    if (found?.durationMs == null) {
      unknown.push({ reason: found?.reason ?? 'ROUTE_UNAVAILABLE', indices, evidence });
      return null;
    }
    if (found.stale) unknown.push({ reason: 'STALE_ROUTE_EVIDENCE', indices, evidence });
    if (found.isMock) unknown.push({ reason: 'MOCK_ROUTE_EVIDENCE', indices, evidence });
    return found.durationMs;
  }
  function leave() {
    if (left || previous === undefined || !entered) return;
    left = true;
    if (barrier) unknown.push({ reason: 'END_ANCHOR_UNCHECKED', indices: [previous] });
    leg(day.endAnchor!, [previous]);
    node = day.endAnchor;
  }
  for (const i of seq.order) {
    const { v, hours, durationMs } = visits[i];
    const placed = seq.active.has(i);
    if (!entered && (placed || !v.interval || v.interval.endMs > windows[0].startMs)) {
      entered = true;
      if (barrier) unknown.push({ reason: 'START_ANCHOR_UNCHECKED', indices: [i] });
      node = day.startAnchor;
    }
    if (!placed && v.interval && v.interval.startMs >= windows[windows.length - 1].endMs) leave();
    if (!placed && !v.interval) {
      unknown.push({ reason: 'UNTIMED_CONTEXT_BARRIER', indices: [i] });
      barrier = true;
      previous = i;
      node = v.node ?? node;
      continue;
    }
    const startMs = timeline.starts.get(i) ?? v.interval!.startMs;
    const interval = placed ? { startMs, endMs: startMs + durationMs } : v.interval!;
    const pair = previous === undefined ? [i] : [previous, i];
    if (v.node === null) unknown.push({ reason: 'MISSING_COORDINATE', indices: [i] });
    const drive = v.node === null ? null : leg(v.node, pair);
    for (const reason of [...hours.reasons, ...(v.conditionalReasons ?? [])])
      unknown.push({ reason, indices: [i] });
    if (!placed) {
      // Saved times are facts of the plan; report what is wrong with them, never change them.
      const before = previous === undefined ? undefined : timed.get(previous)?.interval;
      if (
        !barrier &&
        drive !== null &&
        before &&
        before.endMs <= interval.startMs &&
        before.endMs + drive > interval.startMs
      )
        hard.push({ reason: 'INSUFFICIENT_TRAVEL_TIME', indices: pair });
      const fit = fitVisit(
        interval.startMs,
        interval.endMs - interval.startMs,
        [interval],
        hours,
        v.lastAdmissionMs,
      );
      if ('reason' in fit) hard.push({ reason: fit.reason, indices: [i] });
      barrier = false;
    }
    if (outsideEstimate(hours, interval))
      unknown.push({ reason: 'OUTSIDE_ESTIMATED_HOURS', indices: [i] });
    const busy = latest === undefined ? undefined : timed.get(latest)!.interval;
    if (busy && interval.startMs < busy.endMs)
      hard.push({
        reason: busy.startMs < interval.endMs ? 'FIXED_INTERVAL_CONFLICT' : 'ORDER_TIME_MISMATCH',
        indices: [latest!, i],
      });
    timed.set(i, { interval, conditional: false });
    if (!busy || interval.endMs > busy.endMs) latest = i;
    previous = i;
    node = v.node ?? node;
  }
  leave();
  // A stale or unchecked leg affects the stop it leaves as well as the one it reaches.
  for (const { indices } of unknown)
    for (const i of indices) {
      const item = timed.get(i);
      if (item) item.conditional = true;
    }
  return {
    verdict: hard.length ? 'FAIL' : unknown.length ? 'UNKNOWN' : 'PASS',
    seq,
    hard,
    unknown,
    timed,
    timeline,
  };
}
