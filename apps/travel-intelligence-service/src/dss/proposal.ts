import type {
  ApplyGroup,
  Assessment,
  DayResult,
  ProposedOperation,
  RequestedCounts,
  RouteOrderRequest,
} from '@wolfari/dss-core';
import { hash, type Snapshot } from './preview-input';

export function dayGroup(
  snapshot: Snapshot,
  scope: RouteOrderRequest,
  result: DayResult,
  /** The change itself would clash with times that stay as they are. */
  newConflict: boolean,
): ApplyGroup | null {
  const date = result.scheduled_date;
  if (
    newConflict ||
    result.proposal_assessment.feasibility === 'INFEASIBLE' ||
    (!result.counts.scheduled_checked && !result.counts.scheduled_conditional)
  )
    return null;
  const existing = snapshot.activities.filter((a) => a.effective_date === date);
  const before = existing.map((a) => a.id);
  const operations: ProposedOperation[] = [];
  const allowed = new Set(before);
  for (const visit of result.outcomes) {
    if (visit.status === 'UNPLACED' || visit.status === 'RETAINED_FIXED') continue;
    const id = visit.activity_id ?? visit.candidate_visit_id;
    if (visit.candidate_visit_id && visit.selected_location_id) {
      operations.push({
        type: 'CREATE_ACTIVITY',
        candidate_visit_id: id,
        selected_location_id: visit.selected_location_id,
        scheduled_date: date,
        duration_minutes: visit.timing.duration_minutes,
      });
      allowed.add(id);
    }
    const prior = existing.find((a) => a.id === id);
    if (
      scope.apply_mode === 'ORDER_AND_TIME' &&
      (Date.parse(prior?.starts_at ?? '') !== Date.parse(visit.timing.starts_at) ||
        Date.parse(prior?.ends_at ?? '') !== Date.parse(visit.timing.ends_at))
    ) {
      operations.push({
        type: 'SET_TIME',
        activity_id: id,
        starts_at: visit.timing.starts_at,
        ends_at: visit.timing.ends_at,
      });
    }
  }
  const after = result.ordered_occurrence_ids.filter((id) => allowed.has(id));
  if (new Set(after).size !== allowed.size || after.length !== allowed.size)
    throw Error('INVALID_ENGINE_PROJECTION');
  operations.push({ type: 'REORDER', activity_ids: after });
  return {
    item_id: hash([date, before, after, operations]).slice(0, 24),
    dates: [date],
    before_order: before,
    resulting_order: after,
    operations,
  };
}

export function aggregate(
  days: DayResult[],
  key: 'proposal_assessment' | 'resulting_plan_assessment',
): Assessment {
  const parts = days.map((d) => d[key]);
  return {
    completeness: parts.some((p) => p.completeness === 'PARTIAL') ? 'PARTIAL' : 'COMPLETE',
    feasibility: parts.some((p) => p.feasibility === 'INFEASIBLE')
      ? 'INFEASIBLE'
      : parts.some((p) => p.feasibility === 'INDETERMINATE')
        ? 'INDETERMINATE'
        : 'FEASIBLE',
    scheduled: parts.reduce((n, p) => n + p.scheduled, 0),
    retained_fixed: parts.reduce((n, p) => n + p.retained_fixed, 0),
    unplaced: parts.reduce((n, p) => n + p.unplaced, 0),
  };
}
export function totalCounts(days: DayResult[]): RequestedCounts {
  const counts: RequestedCounts = {
    requested: 0,
    scheduled_checked: 0,
    scheduled_conditional: 0,
    retained_fixed: 0,
    unplaced: 0,
  };
  for (const day of days)
    for (const key of Object.keys(counts) as (keyof RequestedCounts)[])
      counts[key] += day.counts[key];
  return counts;
}
