import type { Assessment, RouteOrderRequest, TravelMode } from './index';

export interface DecisionVersions {
  algorithm: string;
  policy: string;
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
