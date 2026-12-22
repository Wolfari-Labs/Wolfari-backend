export interface TripErrorDetails {
  invitation_version?: number;
  plan_version?: number;
  membership_revision?: number;
  export_revision?: number;
  current_version?: number;
  reason?: string;
  actual?: number;
  limit?: number;
  split_by?: string;
  activity_count?: number;
  dress_code_count?: number;
  scope_key?: string;
  existing_proposal_id?: string;
  existing_dress_code_id?: string;
  existing_poll_id?: string;
  existing_status?: string;
  missing_attributes?: string[];
  attribute_type?: string;
  decision_ids?: string[];
  /** Zero-based position of the first rejected item in a batch. */
  item_index?: number;
  field?: string;
  trip_id?: string;
}

export class TripError extends Error {
  constructor(
    public readonly code:
      | 'VALIDATION_FAILED'
      | 'RESOURCE_NOT_FOUND'
      | 'PERMISSION_DENIED'
      | 'VERSION_CONFLICT'
      | 'STATE_CONFLICT'
      | 'IDEMPOTENCY_CONFLICT'
      | 'FINANCE_OBLIGATION_BLOCKED'
      | 'DSS_SCOPE_TOO_LARGE'
      | 'UNSUPPORTED_DSS_SCOPE'
      | 'RESOURCE_EXHAUSTED'
      | 'SERVICE_UNAVAILABLE',
    public readonly status: number,
    public readonly details: TripErrorDetails | null = null,
  ) {
    super(code);
  }
}

export const fail = (
  code: TripError['code'],
  status: number,
  details: TripErrorDetails | null = null,
): never => {
  throw new TripError(code, status, details);
};
