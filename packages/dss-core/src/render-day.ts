import type {
  AssessmentNote,
  DayResult,
  RequestedCounts,
  VisitOutcome,
  VisitTiming,
} from './contracts';
import type { Timeline } from './day-timing';
import { inspect, type Evaluation, type Note } from './evaluate-day';
import { explainVisit } from './explain-visit';
import type { Assessment, EngineDay } from './index';
import { planQuality, travelOf } from './plan-quality';
import { baseSequence, prepareDay, type Prepared } from './prepare-day';

const noTimeline: Timeline = {
  cost: 0,
  travelMs: 0,
  waitingMs: 0,
  starts: new Map(),
  breaks: [],
  misfits: [],
};
const iso = (ms: number) => new Date(ms).toISOString();

/**
 * The saved list with the new visits in it. Kept and unplaced activities stay in their own saved
 * order, even where that order disagrees with their times.
 */
function savedListOrder({ visits }: Prepared, { seq }: Evaluation): number[] {
  const kept = seq.order.filter((i) => !seq.active.has(i)).sort((a, b) => a - b);
  let next = 0;
  const order = seq.order.map((i) => (seq.active.has(i) ? i : kept[next++]));
  let firstSlot = 0;
  for (const { v, i } of visits) {
    if (!v.identity.activity_id || seq.active.has(i)) continue;
    const slot = order.indexOf(i, firstSlot);
    if (slot >= 0) {
      firstSlot = slot + 1;
      continue;
    }
    while (firstSlot < order.length && order[firstSlot] < i) firstSlot++;
    order.splice(firstSlot, 0, i);
    firstSlot++;
  }
  return order;
}
const noteKey = ({ reason, indices }: Note, ids: readonly string[]) =>
  JSON.stringify([reason, indices.map((i) => ids[i])]);

export function renderDay(input: Prepared, best: Evaluation, reasons: ReadonlyMap<number, string>) {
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
    if (!fixed && !best.seq.active.has(i)) {
      counts.unplaced++;
      const reason =
        v.unavailableReason ??
        (v.node === null
          ? 'MISSING_COORDINATES'
          : d.minutes === null
            ? 'NEEDS_DURATION'
            : (reasons.get(i) ?? 'NO_FEASIBLE_INSERTION_FOUND'));
      outcomes.push({ ...v.identity, status: 'UNPLACED', reason });
      continue;
    }
    const { interval, conditional } = best.timed.get(i)!;
    const timing: VisitTiming = {
      starts_at: iso(interval.startMs),
      ends_at: iso(interval.endMs),
      duration_minutes: (interval.endMs - interval.startMs) / 60000,
      duration_origin: d.origin as VisitTiming['duration_origin'],
      duration_policy_version: d.origin === 'POLICY_ESTIMATE' ? d.policy : null,
    };
    if (timing.duration_policy_version) assumptions.push(note('POLICY_ESTIMATE', [i]));
    const status = fixed
      ? 'RETAINED_FIXED'
      : conditional
        ? 'SCHEDULED_CONDITIONAL'
        : 'SCHEDULED_CHECKED';
    if (fixed) counts.retained_fixed++;
    else if (conditional) counts.scheduled_conditional++;
    else counts.scheduled_checked++;
    outcomes.push({ ...v.identity, status, timing, explanation: explainVisit(input, best, i) });
  }
  const scheduled = counts.scheduled_checked + counts.scheduled_conditional;
  const proposal: Assessment = {
    completeness: counts.unplaced ? 'PARTIAL' : 'COMPLETE',
    // Only saved activities can conflict here. That is reported, but it does not spoil what is new.
    feasibility:
      best.hard.length && !scheduled
        ? 'INFEASIBLE'
        : best.hard.length || best.unknown.length || (!scheduled && !counts.retained_fixed)
          ? 'INDETERMINATE'
          : 'FEASIBLE',
    scheduled,
    retained_fixed: counts.retained_fixed,
    unplaced: counts.unplaced,
  };
  const order = savedListOrder(input, best);
  const warnings = best.hard.map((n) => note(n.reason, n.indices, n.evidence));
  const unchecked = best.unknown.map((n) => note(n.reason, n.indices, n.evidence));
  let resulting: Assessment = {
    ...proposal,
    feasibility: best.hard.length ? 'INFEASIBLE' : proposal.feasibility,
  };
  let newConflict = false;
  if (day.applyMode === 'ORDER_ONLY' || order.some((i, slot) => i !== best.seq.order[slot])) {
    // Check the times that will really be saved, including activities left as they were.
    // Simulated times never become part of an ORDER_ONLY change.
    const projected: EngineDay = {
      ...day,
      visits: order.map((i) => ({
        ...visits[i].v,
        interval:
          day.applyMode === 'ORDER_AND_TIME' && best.seq.active.has(i)
            ? best.timed.get(i)!.interval
            : visits[i].v.interval,
        movable: false,
        requested: false,
      })),
    };
    const p = prepareDay(projected);
    const seq = { order: p.visits.map((o) => o.i), active: new Set<number>() };
    const e = inspect(p, seq, noTimeline);
    const old = inspect(input, baseSequence(input), noTimeline);
    const known = new Set(old.hard.map((n) => noteKey(n, ids)));
    newConflict = e.hard.some((n) => !known.has(noteKey(n, p.ids)));
    resulting = {
      ...proposal,
      feasibility: e.hard.length
        ? 'INFEASIBLE'
        : e.unknown.length || !order.length
          ? 'INDETERMINATE'
          : 'FEASIBLE',
    };
    const report = (list: AssessmentNote[], notes: Note[]) => {
      for (const n of notes)
        list.push(
          note(
            'RESULTING_PLAN_' + n.reason,
            n.indices.map((i) => order[i]),
            n.evidence,
          ),
        );
    };
    report(warnings, e.hard);
    report(unchecked, e.unknown);
  }
  const stops = [...best.timed].map(([i, { interval }]) => ({
    interval,
    node: visits[i].v.node,
    open: visits[i].hours.periods ?? visits[i].hours.preferredPeriods ?? null,
  }));
  const travel = stops.length
    ? travelOf([day.startAnchor, ...stops.map((s) => s.node), day.endAnchor], day.matrix)
    : { durationMs: 0, distanceM: 0 };
  const result: DayResult = {
    scheduled_date: day.date,
    scope_of_check: {
      requested_ids: visits.filter((o) => o.v.requested).map((o) => o.id),
      context_ids: visits.filter((o) => !o.v.requested).map((o) => o.id),
    },
    outcomes,
    ordered_occurrence_ids: order.map((i) => ids[i]),
    breaks: (best.timeline?.breaks ?? []).map(({ kind, startMs, endMs }) => ({
      kind,
      starts_at: iso(startMs),
      ends_at: iso(endMs),
    })),
    travel: {
      minutes: Math.round(travel.durationMs / 60000),
      km: Math.round(travel.distanceM / 100) / 10,
    },
    counts,
    proposal_assessment: proposal,
    resulting_plan_assessment: resulting,
    assumptions,
    warnings,
    unchecked_constraints: unchecked,
  };
  return {
    result,
    newConflict,
    quality: planQuality(
      [{ stops, startAnchor: day.startAnchor, endAnchor: day.endAnchor }],
      day.matrix,
    ),
  };
}
