import type { Assessment, RouteOrderRequest, SourceEvidence, TravelMode, duration } from './index';
import type { PlannedBreak, PlanQuality, VisitExplanation } from './planner-contract';

export interface DecisionVersions {
  algorithm: string;
  policy: string;
  config: string;
  catalog: string;
  enrichment: string;
  graph: string | null;
  profile: string | null;
}
export interface RequestedCounts {
  requested: number;
  scheduled_checked: number;
  scheduled_conditional: number;
  retained_fixed: number;
  unplaced: number;
}
export type ProposedOperation =
  | { type: 'REORDER'; activity_ids: readonly string[] }
  | {
      type: 'CREATE_ACTIVITY';
      candidate_visit_id: string;
      selected_location_id: string;
      scheduled_date: string;
      duration_minutes: number;
    }
  | { type: 'SET_TIME'; activity_id: string; starts_at: string; ends_at: string };
export interface ApplyGroup {
  item_id: string;
  dates: readonly string[];
  before_order: readonly string[];
  resulting_order: readonly string[];
  operations: readonly ProposedOperation[];
}
export type VisitIdentity =
  | { activity_id: string; candidate_visit_id?: never }
  | { candidate_visit_id: string; occurrence_key: string; selected_location_id: string; activity_id?: never };

export interface AssessmentNote {
  reason: string;
  occurrence_ids: readonly string[];
  evidence_ids: readonly string[];
}
export interface VisitTiming {
  starts_at: string;
  ends_at: string;
  duration_minutes: number;
  duration_origin: Exclude<ReturnType<typeof duration>['origin'], 'NEEDS_DURATION'>;
  duration_policy_version: string | null;
}
export type VisitOutcome = VisitIdentity & (
  | { status: 'SCHEDULED_CHECKED' | 'SCHEDULED_CONDITIONAL' | 'RETAINED_FIXED'; timing: VisitTiming; explanation?: VisitExplanation }
  | { status: 'UNPLACED'; reason: string; timing?: never }
);
export interface DayResult {
  scheduled_date: string;
  scope_of_check: { requested_ids: readonly string[]; context_ids: readonly string[] };
  outcomes: readonly VisitOutcome[];
  ordered_occurrence_ids: readonly string[];
  /** Time kept free for a meal that no visit covers. Absent in proposals of older releases. */
  breaks?: readonly PlannedBreak[];
  /** Every leg of the day, including the way from and back to the base. */
  travel?: { minutes: number; km: number };
  counts: RequestedCounts;
  proposal_assessment: Assessment;
  resulting_plan_assessment: Assessment;
  assumptions: readonly AssessmentNote[];
  warnings: readonly AssessmentNote[];
  unchecked_constraints: readonly AssessmentNote[];
}
export interface DecisionEvidence extends SourceEvidence {
  id: string;
  stale: boolean | null;
  is_mock: boolean;
}
export interface PreviewReceipt {
  recommendation_id: string;
  input_plan_version: number;
  input_hash: string;
  evidence_hash: string;
  versions: DecisionVersions;
  generated_at: string;
  expires_at: string;
  scope: RouteOrderRequest;
  counts: RequestedCounts;
  day_results: readonly DayResult[];
  applicable: boolean;
  search_stop_reason: string;
  /** Quality of the whole proposal, measured like `PlanSummary.before`. */
  quality?: PlanQuality;
  provider_evidence: readonly DecisionEvidence[];
  apply_groups: readonly ApplyGroup[];
  proposal_assessment: Assessment;
  resulting_plan_assessment: Assessment;
}
export interface ScheduleValidationPage {
  validation_id: string;
  base_plan_version: number;
  candidate_hash: string;
  evidence_hash: string;
  result_hash: string;
  expires_at: string;
  total_warnings: number;
  unchecked_legs: number;
  travel_check: 'CHECKED' | 'PARTIAL' | 'UNCHECKED';
  has_more: boolean;
  next_cursor: string | null;
  warnings: readonly { reason: string; activity_ids: readonly string[]; missing_ms?: number }[];
}
export type ScheduleValidationRequest =
  | {
      expected_plan_version: number;
      dates: readonly string[];
      travel_mode?: TravelMode;
      proposed_changes?: readonly ProposedOperation[];
      page_size?: number;
    }
  | { validation_id: string; cursor: string; expected_plan_version: number };
