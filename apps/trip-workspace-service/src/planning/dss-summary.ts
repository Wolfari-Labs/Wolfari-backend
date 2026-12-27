import type {
  AssignDaysRequest,
  AssignDaysResult,
  PlanSummary,
  VisitOutcome,
} from '@wolfari/dss-core';
import { visitKey } from './dss-assign-days';
import { check } from './dss-check';
import type { Decision } from './dss-proposal';
import type { DssSnapshot } from './dss-snapshot';

export type AutoSummary = PlanSummary & {
  /**
   * True when `before` and `after` count the same visits. Otherwise a shorter drive may only mean
   * fewer stops, so clients must not present the difference as a saving.
   */
  comparable: boolean;
};

const leftOut = (outcome: VisitOutcome, reason: string) =>
  'selected_location_id' in outcome
    ? { selected_location_id: outcome.selected_location_id, reason }
    : { activity_id: outcome.activity_id, reason };

/** What the traveller gets out of the plan, in numbers that Travel measured on real roads. */
export function autoSummary(
  request: AssignDaysRequest,
  assignment: AssignDaysResult,
  snapshot: DssSnapshot,
  decision: Decision,
): AutoSummary {
  const { quality, day_results } = decision;
  check(quality);
  // Locked activities stay where they are: neither asked for nor left out.
  const locked = new Set(request.fixed_day.filter((item) => !item.movable).map(visitKey));
  // A day whose new times would clash with the plan has no group, so none of it can be saved.
  const saveable = new Set(decision.apply_groups.flatMap((group) => group.dates));
  const asked: VisitOutcome[] = [];
  const unassigned = [...assignment.unassigned];
  const scheduled = new Set<string>();
  for (const { scheduled_date, outcomes } of day_results)
    for (const outcome of outcomes) {
      const key = visitKey(outcome);
      if (locked.has(key)) continue;
      asked.push(outcome);
      if (outcome.status === 'UNPLACED') unassigned.push(leftOut(outcome, outcome.reason));
      else if (!saveable.has(scheduled_date))
        unassigned.push(leftOut(outcome, 'CONFLICTS_WITH_PLAN'));
      else scheduled.add(key);
    }

  const timed = new Set(snapshot.activities.filter((a) => a.starts_at).map((a) => a.id));
  const compared = new Set(
    request.baseline.kind === 'SAVED_ORDER'
      ? asked.map(visitKey)
      : request.fixed_day.filter((i) => i.movable && timed.has(i.activity_id)).map(visitKey),
  );
  const planned = new Set(day_results.map((day) => day.scheduled_date));
  const areas = new Map(assignment.areas.map((item) => [item.date, item.areas]));
  return {
    baseline: request.baseline.kind,
    before: assignment.before,
    after: quality,
    comparable:
      compared.size === scheduled.size &&
      [...compared].every((key) => scheduled.has(key)) &&
      // A day that only holds locked activities is measured before, but never planned.
      request.fixed_day.every((item) => planned.has(item.date)),
    scheduled: scheduled.size,
    requested: scheduled.size + unassigned.length,
    days: day_results.map((day) => {
      const times = day.outcomes.flatMap((o) => (o.status === 'UNPLACED' ? [] : [o.timing]));
      check(day.travel);
      return {
        date: day.scheduled_date,
        visits: times.length,
        areas: areas.get(day.scheduled_date) ?? [],
        starts_at: times.map((t) => t.starts_at).sort()[0] ?? null,
        ends_at:
          times
            .map((t) => t.ends_at)
            .sort()
            .at(-1) ?? null,
        travel_minutes: day.travel.minutes,
        travel_km: day.travel.km,
      };
    }),
    unassigned,
  };
}
