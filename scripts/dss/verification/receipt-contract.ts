// Compile this external P2 consumer against the built declarations.
import type {
  DayResult, PreviewReceipt, RouteOrderRequest, ScheduleValidationPage, VisitOutcome,
} from '@wolfari/dss-core';

export const regions: NonNullable<RouteOrderRequest['region_codes']> = ['01', '48'];
// @ts-expect-error Only the six supported scope codes are valid after boundary validation.
export const invalidRegions: NonNullable<RouteOrderRequest['region_codes']> = ['99'];

export const unplaced: VisitOutcome = {
  selected_location_id: 'sample-location',
  candidate_visit_id: 'visit-2',
  occurrence_key: 'second-visit',
  status: 'UNPLACED',
  reason: 'ADMIN_SCOPE_UNVERIFIED',
};
// @ts-expect-error An unplaced occurrence requires its own reason.
export const missingReason: VisitOutcome = { activity_id: 'visit-1', status: 'UNPLACED' };

export function previewDay(receipt: PreviewReceipt, index: number): DayResult {
  const day = receipt.day_results[index];
  if (!day) throw Error(receipt.search_stop_reason);
  if (receipt.applicable && !receipt.apply_groups.length) throw Error('MISSING_APPLY_GROUP');
  for (const occurrence of day.outcomes) {
    if (occurrence.status === 'UNPLACED') continue;
    if (occurrence.timing.duration_origin === 'POLICY_ESTIMATE' && !occurrence.timing.duration_policy_version)
      throw Error('MISSING_DURATION_POLICY');
  }
  return day;
}

export function validationTravelStatus(page: ScheduleValidationPage) {
  return { status: page.travel_check, unchecked: page.unchecked_legs };
}
