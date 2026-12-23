import type {
  AssessmentNote,
  DayResult,
  RequestedCounts,
  VisitOutcome,
  VisitTiming,
} from './contracts';
import type { Assessment } from './index';
import { duration, DSS_POLICY } from './index';
import { accessPeriods, fitVisit, type Availability } from './opening-hours';
import type { EngineDay, TimeRange } from './engine-types';
import { occurrenceId, validInterval } from './engine-types';

export interface Sequence {
  order: number[];
  active: Set<number>;
}
export function prepareDay(day: EngineDay) {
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
  if (!day.windows.length || day.windows.some((w) => !validInterval(w)))
    throw new RangeError('INVALID_WINDOW');
  const windows = [...day.windows].sort((a, b) => a.startMs - b.startMs);
  const visits = day.visits.map((v, i) => {
    if (v.interval && !validInterval(v.interval)) throw new RangeError('INVALID_INTERVAL');
    const d = duration({
      ...v,
      interval: v.interval && { ...v.interval, movable: v.requested && v.movable },
    });
    const fixed = v.interval && (!v.movable || !v.requested);
    const eligible =
      v.requested && !fixed && !v.unavailableReason && v.node !== null && d.minutes !== null;
    return {
      i,
      id: ids[i],
      v,
      fixed,
      d,
      eligible,
      hours: accessPeriods(v, v.interval ? [...windows, v.interval] : windows),
    };
  });
  return { day, visits, windows, ids };
}
export type Prepared = ReturnType<typeof prepareDay>;
export function baseSequence(input: Prepared): Sequence {
  return {
    order: input.visits.filter((o) => !o.v.requested || !!o.v.interval).map((o) => o.i),
    active: new Set(),
  };
}
function outsideEstimate({ preferredPeriods }: Availability, visit: TimeRange) {
  return (
    preferredPeriods !== undefined &&
    !preferredPeriods.some((p) => p.startMs <= visit.startMs && visit.endMs <= p.endMs)
  );
}
type Note = { reason: string; indices: number[]; evidence?: string };
type Timed = { interval: TimeRange; conditional: boolean; slack: number };
export interface Evaluation {
  verdict: 'PASS' | 'FAIL' | 'UNKNOWN';
  seq: Sequence;
  hard: Note[];
  unknown: Note[];
  timed: Map<number, Timed>;
  travel: number;
  waiting: number;
  /** Flexible visits placed outside their estimated opening hours. */
  outside: number;
  disruption: number;
  tie: string;
  slack: number;
}
/** Waits for estimated opening hours unless that wait would break the plan. */
export function evaluate(input: Prepared, seq: Sequence): Evaluation {
  const preferred = evaluateSequence(input, seq, true);
  const estimated =
    preferred.hard.length > 0 && seq.order.some((i) => input.visits[i].hours.preferredPeriods);
  return estimated ? evaluateSequence(input, seq, false) : preferred;
}
function evaluateSequence(input: Prepared, seq: Sequence, waitForEstimates: boolean): Evaluation {
  const { day, visits, windows, ids } = input;
  const hard: Note[] = [],
    unknown: Note[] = [];
  const timed = new Map<number, Timed>();
  let previousNode: number | null | undefined;
  let end = windows[0].startMs;
  let previous: number | undefined;
  let uncertainBarrier = false;
  let latestEnd = -Infinity;
  let latestIndex: number | undefined;
  let travel = 0,
    waiting = 0,
    outside = 0,
    disruption = 0,
    slack = Infinity;
  function transit(to: number | null, indices: number[], required: boolean) {
    if (previousNode === undefined) return 0;
    const leg = previousNode !== null && to !== null ? day.matrix[previousNode]?.[to] : undefined;
    const value = leg?.durationMs;
    if (value == null || !Number.isSafeInteger(value) || value < 0) {
      (required ? hard : unknown).push({
        reason: leg?.reason ?? 'ROUTE_UNAVAILABLE',
        indices,
        evidence: leg?.evidenceId,
      });
      return null;
    }
    travel += value;
    if (leg?.stale)
      unknown.push({ reason: 'STALE_ROUTE_EVIDENCE', indices, evidence: leg.evidenceId });
    if (leg?.isMock)
      unknown.push({ reason: 'MOCK_ROUTE_EVIDENCE', indices, evidence: leg.evidenceId });
    return value;
  }
  let startEntered = false,
    endEntered = false;
  function enterWindow(i: number) {
    if (startEntered) return;
    startEntered = true;
    if (day.startAnchor === undefined) return;
    if (uncertainBarrier) unknown.push({ reason: 'START_ANCHOR_UNCHECKED', indices: [i] });
    const before = transit(
      day.startAnchor,
      previous === undefined ? [i] : [previous, i],
      seq.active.size > 0,
    );
    end = Math.max(windows[0].startMs, end + (before ?? 0));
    previousNode = day.startAnchor;
  }
  function exitWindow() {
    if (endEntered || day.endAnchor === undefined || !startEntered || previous === undefined)
      return;
    endEntered = true;
    if (uncertainBarrier) unknown.push({ reason: 'END_ANCHOR_UNCHECKED', indices: [previous] });
    const last = transit(day.endAnchor, [previous], seq.active.size > 0);
    if (last !== null && !uncertainBarrier) {
      end += last;
      if (end > windows[windows.length - 1].endMs)
        hard.push({ reason: 'END_ANCHOR_UNREACHABLE', indices: [previous] });
    }
    previousNode = day.endAnchor;
  }
  for (const i of seq.order) {
    const { v, d, hours } = visits[i];
    const flexible = seq.active.has(i);
    if (flexible || !v.interval || v.interval.endMs > windows[0].startMs) enterWindow(i);
    if (!flexible && v.interval && v.interval.startMs >= windows[windows.length - 1].endMs)
      exitWindow();
    const pair = previous === undefined ? [i] : [previous, i];
    if (!v.interval && !flexible) {
      unknown.push({ reason: 'UNTIMED_CONTEXT_BARRIER', indices: [i] });
      uncertainBarrier = true;
      previous = i;
      previousNode = v.node;
      continue;
    }
    const edge = transit(
      v.node,
      pair,
      flexible || (previous !== undefined && seq.active.has(previous)),
    );
    const arrival = end + (edge ?? 0);
    const reason = (name: string) => unknown.push({ reason: name, indices: [i] });
    for (const r of [...hours.reasons, ...(v.conditionalReasons ?? [])]) reason(r);
    let interval: TimeRange,
      remaining = Infinity;
    if (flexible) {
      if (uncertainBarrier) {
        hard.push({ reason: 'UNTIMED_CONTEXT_BARRIER', indices: [i] });
        break;
      }
      const minutes = Math.round(d.minutes! * 60000);
      const place = (known: typeof hours) =>
        fitVisit(arrival, minutes, windows, known, v.lastAdmissionMs);
      let fit = place(hours);
      if (waitForEstimates && hours.preferredPeriods) {
        const inside = place({ ...hours, periods: hours.preferredPeriods });
        if (!('reason' in inside)) fit = inside;
      }
      if ('reason' in fit) {
        hard.push({ reason: fit.reason, indices: [i] });
        break;
      }
      interval = fit.interval;
      remaining = fit.slack;
      waiting += interval.startMs - arrival;
      if (outsideEstimate(hours, interval)) outside++;
    } else {
      interval = v.interval!;
      if (
        !uncertainBarrier &&
        edge !== null &&
        (previous !== undefined || (startEntered && day.startAnchor !== undefined)) &&
        latestEnd <= interval.startMs &&
        arrival > interval.startMs
      )
        hard.push({ reason: 'INSUFFICIENT_TRAVEL_TIME', indices: pair });
      // Fixed appointments need not be inside the request's available windows.
      const fit = fitVisit(
        interval.startMs,
        interval.endMs - interval.startMs,
        [interval],
        hours,
        v.lastAdmissionMs,
      );
      if ('reason' in fit) hard.push({ reason: fit.reason, indices: [i] });
      if (edge !== null && previous !== undefined && !uncertainBarrier)
        waiting += Math.max(0, interval.startMs - arrival);
      uncertainBarrier = false;
    }
    if (outsideEstimate(hours, interval)) reason('OUTSIDE_ESTIMATED_HOURS');
    // A missing leg or untimed barrier never erases a prior reservation.
    if (latestIndex !== undefined && interval.startMs < latestEnd) {
      const prior = timed.get(latestIndex)!.interval;
      hard.push({
        reason: prior.startMs < interval.endMs ? 'FIXED_INTERVAL_CONFLICT' : 'ORDER_TIME_MISMATCH',
        indices: [latestIndex, i],
      });
    }
    if (interval.endMs > latestEnd) {
      latestEnd = interval.endMs;
      latestIndex = i;
    }
    if (previous !== undefined && previous > i) disruption += previous - i;
    timed.set(i, { interval, conditional: false, slack: remaining });
    slack = Math.min(slack, remaining);
    end = interval.endMs;
    previous = i;
    previousNode = v.node;
  }
  exitWindow();
  // A later stale or unchecked leg affects its predecessor as well as its destination.
  for (const n of unknown)
    for (const i of n.indices) {
      const item = timed.get(i);
      if (item) item.conditional = true;
    }
  return {
    verdict: hard.length ? 'FAIL' : unknown.length ? 'UNKNOWN' : 'PASS',
    seq,
    hard,
    unknown,
    timed,
    travel,
    waiting,
    outside,
    disruption,
    slack,
    tie: seq.order.map((i) => ids[i]).join('\u0000'),
  };
}
export function compare(a: Evaluation, b: Evaluation): number {
  return (
    a.hard.length - b.hard.length ||
    b.seq.active.size - a.seq.active.size ||
    a.outside - b.outside ||
    a.travel - b.travel ||
    a.waiting - b.waiting ||
    a.disruption - b.disruption ||
    (a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0)
  );
}

export function renderDay(
  input: Prepared,
  best: Evaluation,
  reasons: Map<number, string>,
  stopped: boolean,
): DayResult {
  const { day, visits, ids } = input;
  const outcomes: VisitOutcome[] = [],
    assumptions: AssessmentNote[] = [];
  const note = (reason: string, indices: number[], evidence?: string): AssessmentNote => ({
    reason,
    occurrence_ids: indices.map((i) => ids[i]),
    evidence_ids: evidence ? [evidence] : [],
  });
  const counts: RequestedCounts = {
    requested: 0,
    scheduled_checked: 0,
    scheduled_conditional: 0,
    retained_fixed: 0,
    unplaced: 0,
  };
  if (day.startAnchor === undefined) assumptions.push(note('START_ORIGIN_NOT_PROVIDED', []));
  if (day.endAnchor === undefined) assumptions.push(note('END_DESTINATION_NOT_PROVIDED', []));
  for (const { i, v, d, fixed } of visits) {
    if (!v.requested) continue;
    counts.requested++;
    if ((!fixed && !best.seq.active.has(i)) || v.unavailableReason) {
      counts.unplaced++;
      const reason =
        v.unavailableReason ??
        (v.node === null
          ? 'MISSING_COORDINATES'
          : d.minutes === null
            ? 'NEEDS_DURATION'
            : stopped
              ? 'NOT_SELECTED_WITHIN_SEARCH_BUDGET'
              : (reasons.get(i) ?? 'NO_FEASIBLE_INSERTION_FOUND'));
      outcomes.push({ ...v.identity, status: 'UNPLACED', reason });
      continue;
    }
    const estimate = best.timed.get(i);
    const interval = fixed ? v.interval! : estimate!.interval;
    const timing: VisitTiming = {
      starts_at: new Date(interval.startMs).toISOString(),
      ends_at: new Date(interval.endMs).toISOString(),
      duration_minutes: (interval.endMs - interval.startMs) / 60000,
      duration_origin: d.origin as VisitTiming['duration_origin'],
      duration_policy_version: d.origin === 'POLICY_ESTIMATE' ? d.policy : null,
    };
    if (timing.duration_policy_version) assumptions.push(note('POLICY_ESTIMATE', [i]));
    const status = fixed
      ? 'RETAINED_FIXED'
      : estimate?.conditional
        ? 'SCHEDULED_CONDITIONAL'
        : 'SCHEDULED_CHECKED';
    if (fixed) counts.retained_fixed++;
    else if (estimate?.conditional) counts.scheduled_conditional++;
    else counts.scheduled_checked++;
    outcomes.push({ ...v.identity, status, timing });
  }
  const proposal: Assessment = {
    completeness: counts.unplaced ? 'PARTIAL' : 'COMPLETE',
    feasibility: best.hard.length
      ? 'INFEASIBLE'
      : best.unknown.length || (!counts.scheduled_checked && !counts.retained_fixed)
        ? 'INDETERMINATE'
        : 'FEASIBLE',
    scheduled: counts.scheduled_checked + counts.scheduled_conditional,
    retained_fixed: counts.retained_fixed,
    unplaced: counts.unplaced,
  };
  const order = [...best.seq.order];
  // A scheduled visit can move ahead of an earlier fixed appointment. Reinsert
  // missing rows only after the previous protected row, even across midnight.
  let firstSlot = 0;
  for (const { v, i } of visits) {
    if (!v.identity.activity_id || best.seq.active.has(i)) continue;
    const slot = order.indexOf(i, firstSlot);
    if (slot >= 0) {
      firstSlot = slot + 1;
      continue;
    }
    while (firstSlot < order.length && order[firstSlot] < i) firstSlot++;
    order.splice(firstSlot, 0, i);
    firstSlot++;
  }
  const warnings = best.hard.map((n) => note(n.reason, n.indices, n.evidence));
  const unchecked = best.unknown.map((n) => note(n.reason, n.indices, n.evidence));
  let resulting: Assessment = { ...proposal };
  if (day.applyMode === 'ORDER_ONLY' || order.length !== best.seq.order.length) {
    // Re-evaluate persisted instants, including unscheduled original reservations and
    // newly created untimed activities. Simulated time never becomes an ORDER_ONLY patch.
    const projected: EngineDay = {
      ...day,
      visits: order.map((i) => {
        const v = visits[i].v;
        const interval =
          day.applyMode === 'ORDER_AND_TIME' && best.seq.active.has(i)
            ? best.timed.get(i)?.interval
            : v.interval;
        return { ...v, interval, movable: false, requested: false };
      }),
    };
    const p = prepareDay(projected);
    const e = evaluate(p, baseSequence(p));
    resulting = {
      ...proposal,
      feasibility: e.hard.length
        ? 'INFEASIBLE'
        : e.unknown.length || !order.length
          ? 'INDETERMINATE'
          : 'FEASIBLE',
    };
    for (const n of e.hard)
      warnings.push(
        note(
          'RESULTING_PLAN_' + n.reason,
          n.indices.map((i) => order[i]),
          n.evidence,
        ),
      );
    for (const n of e.unknown)
      unchecked.push(
        note(
          'RESULTING_PLAN_' + n.reason,
          n.indices.map((i) => order[i]),
          n.evidence,
        ),
      );
  }
  return {
    scheduled_date: day.date,
    scope_of_check: {
      requested_ids: visits.filter((o) => o.v.requested).map((o) => o.id),
      context_ids: visits.filter((o) => !o.v.requested).map((o) => o.id),
    },
    outcomes,
    ordered_occurrence_ids: order.map((i) => ids[i]),
    counts,
    proposal_assessment: proposal,
    resulting_plan_assessment: resulting,
    assumptions,
    warnings,
    unchecked_constraints: unchecked,
  };
}
