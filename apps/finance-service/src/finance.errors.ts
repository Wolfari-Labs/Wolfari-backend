export type FinanceReadErrorCode =
  | 'VALIDATION_FAILED'
  | 'RESOURCE_NOT_FOUND'
  | 'PERMISSION_DENIED'
  | 'SERVICE_UNAVAILABLE'
  | 'PAYMENT_PROVIDER_NOT_CONFIGURED'
  | 'STATE_CONFLICT'
  | 'VERSION_CONFLICT'
  | 'IDEMPOTENCY_CONFLICT'
  | 'FINANCE_OBLIGATION_BLOCKED';
/**
 * Machine-readable sub-reason for a 409 STATE_CONFLICT, returned as error.details.reason.
 * The HTTP status and top-level code stay unchanged; clients may branch on the reason
 * and must treat an absent or unknown reason as a generic conflict.
 */
export const FINANCE_CONFLICT_REASONS = [
  'FUND_NOT_OPEN',
  'CLOSURE_PENDING',
  'FUND_ALREADY_EXISTS',
  'HOLDER_NOT_ACTIVE',
  'MEMBER_NOT_ACTIVE',
  'TRIP_ARCHIVED',
  'INSUFFICIENT_AVAILABLE_BALANCE',
  'HANDOVER_IN_PROGRESS',
  /** A party already confirmed handing over or receiving the money; dispute it before cancelling. */
  'HANDOVER_CONFIRMED',
  'INVALID_TRANSITION',
  'CONTRIBUTION_DUE_DATE_LOCKED',
  /** payOS would pay into an account other than this contribution's destination. */
  'PAYMENT_PROVIDER_ACCOUNT_MISMATCH',
  /** Money went to a former Holder: confirm again with previous_holder_transfer_confirmed. */
  'PREVIOUS_HOLDER_CONFIRMATION_REQUIRED',
  /** The contribution still names a former Holder's account; the Owner has to reissue it. */
  'DESTINATION_HOLDER_CHANGED',
  'DESTINATION_UNSUPPORTED',
  'DEFAULT_DESTINATION_NOT_READY',
  /** Reissue would send the member to the very account they already have. */
  'INSTRUCTION_STILL_VALID',
  'PAYMENT_IN_PROGRESS',
  'REQUEST_NOT_OPEN',
  'CONTRIBUTION_NOT_PENDING',
  /** The Trip guard is held by another command that is still finishing: wait, then retry. */
  'OPERATION_IN_PROGRESS',
  /** An earlier command is stuck until an operator resolves it. */
  'OPERATION_NEEDS_REVIEW',
] as const;
export type FinanceConflictReason = (typeof FINANCE_CONFLICT_REASONS)[number];
export function isFinanceConflictReason(value: unknown): value is FinanceConflictReason {
  return FINANCE_CONFLICT_REASONS.includes(value as FinanceConflictReason);
}
/** A Fund that is not OPEN is either waiting for closure confirmations or already closed. */
export function fundNotOpenReason(status: string): FinanceConflictReason {
  return status === 'CLOSING' ? 'CLOSURE_PENDING' : 'FUND_NOT_OPEN';
}
export class FinanceReadError extends Error {
  constructor(
    public readonly code: FinanceReadErrorCode,
    public readonly reason?: FinanceConflictReason | 'CONTRIBUTION_DUE_AT_PAST',
  ) {
    super(code);
    this.name = 'FinanceReadError';
  }
}
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function readUuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value))
    throw new FinanceReadError('VALIDATION_FAILED');
  return value.toLowerCase();
}
