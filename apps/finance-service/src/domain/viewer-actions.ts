import type { FinanceV1 } from '@wolfari/contracts/grpc';
import { FinanceReadError } from '../finance.errors';
import {
  ContributionManagementError,
  planContributionManagement,
  type ManagementState,
} from './contribution-management';
import { ContributionPermissionDeniedError } from './contribution-permissions';
import { InvalidContributionRequestError } from './contribution-request';
import {
  assertCanCreateContributionRequest,
  ContributionRequestCreationConflictError,
} from './contribution-request-creation';
import {
  assertContributionReversible,
  paymentInProgress,
  planContributionReview,
  type PaymentAttemptFact,
} from './contribution-review';
import {
  ContributionStateConflictError,
  ContributionVersionConflictError,
  type ContributionStatus,
} from './contribution-transition';
import {
  ExpenseRuleError,
  planExpenseMutation,
  planExpenseSettlement,
  type ExpenseState,
} from './expense-management';
import { assertCanSpend, InsufficientAvailableBalanceError } from './fund-balance';
import type { FundSetupContext } from './fund-setup';
import { calculateLedgerReversal, LedgerReversalNotAllowedError } from './ledger-reversal';
import {
  planRefundAction,
  refundConfirmer,
  refundHeldByFormerHolder,
  refundNeedsVerifier,
  refundPayerUserId,
  RefundRuleError,
  type RefundState,
} from './refund-management';

/**
 * available_actions asks the write rules themselves with the current versions. Nothing here decides
 * who may do what: a rule that changes for the command changes for the button in the same edit.
 */
export type FundFacts = Readonly<{
  id: string;
  holderUserId: string;
  status: 'OPEN' | 'CLOSING' | 'CLOSED';
  financeVersion: number;
  currentBalance: bigint;
  reservedRefund: bigint;
  handoverAccepted: boolean;
}>;
export type ViewerAuthority = FundSetupContext & Readonly<{ closureLocked: boolean }>;

const ruleErrors = [
  FinanceReadError,
  ContributionManagementError,
  ContributionPermissionDeniedError,
  ContributionStateConflictError,
  ContributionVersionConflictError,
  ContributionRequestCreationConflictError,
  InvalidContributionRequestError,
  ExpenseRuleError,
  RefundRuleError,
  InsufficientAvailableBalanceError,
  LedgerReversalNotAllowedError,
  RangeError,
];
/** The rule's own result, or undefined when the rule refuses. Unexpected errors still surface. */
function attempt<T>(rule: () => T): { value: T } | undefined {
  try {
    return { value: rule() };
  } catch (error) {
    if (ruleErrors.some((type) => error instanceof type)) return undefined;
    throw error;
  }
}
const allowed = (rule: () => unknown) => attempt(rule) !== undefined;
/** Trip refuses every Finance command of an archived or closing Trip before Finance sees it. */
const actions = (
  authority: ViewerAuthority,
  rules: readonly (readonly [string, () => unknown])[],
): FinanceV1.AvailableActions => ({
  items:
    authority.tripArchived || authority.closureLocked
      ? []
      : rules.filter(([, rule]) => allowed(rule)).map(([name]) => name),
});
const reservations = (fund: FundFacts) =>
  fund.reservedRefund > 0n ? [{ amount: fund.reservedRefund, status: 'PENDING' as const }] : [];
const probeReason = 'available-actions';

export type ContributionFacts = Readonly<{
  memberUserId: string;
  amount: bigint;
  status: ContributionStatus;
  version: number;
  requestStatus: string;
  destinationSnapshot: unknown;
  attempts: readonly PaymentAttemptFact[];
  hasOriginalReceipt: boolean;
  destinationReady: boolean;
  instructionCurrent: boolean;
}>;
export function contributionActions(
  row: ContributionFacts,
  fund: FundFacts,
  authority: ViewerAuthority,
) {
  const versions = {
    expectedVersion: row.version,
    expectedFinanceVersion: fund.financeVersion,
  };
  const context = {
    ...authority,
    fundId: fund.id,
    memberUserId: row.memberUserId,
    holderUserId: fund.holderUserId,
    requestStatus: row.requestStatus,
    destinationSnapshot: row.destinationSnapshot,
    paymentInProgress: paymentInProgress(row.attempts),
    status: row.status,
    amount: row.amount,
    version: row.version,
    fundStatus: fund.status,
    financeVersion: fund.financeVersion,
    currentBalance: fund.currentBalance,
    hasOriginalReceipt: row.hasOriginalReceipt,
  };
  const state: ManagementState = {
    owner:
      authority.actorUserId === authority.ownerUserId &&
      authority.activeMemberUserIds.has(authority.actorUserId),
    fundOpen: fund.status === 'OPEN' && !authority.tripArchived,
    requestOpen: row.requestStatus === 'OPEN',
    version: row.version,
    financeVersion: fund.financeVersion,
    title: '',
    note: null,
    dueAt: null,
    amount: row.amount.toString(),
    pending: row.status === 'PENDING',
    memberActive: authority.activeMemberUserIds.has(row.memberUserId),
    allPending: row.status === 'PENDING',
    blockedPayment: row.hasOriginalReceipt || paymentInProgress(row.attempts),
    destinationReady: row.destinationReady,
    instructionCurrent: row.instructionCurrent,
  };
  return actions(authority, [
    [
      'REPORT_TRANSFER',
      () => planContributionReview({ action: 'REPORT_TRANSFER', ...versions }, context),
    ],
    [
      // The extra acknowledgement is stated separately, it does not hide the action.
      'CONFIRM_RECEIVED',
      () =>
        planContributionReview(
          { action: 'CONFIRM_RECEIVED', previousHolderTransferConfirmed: true, ...versions },
          context,
        ),
    ],
    [
      'REJECT_TRANSFER',
      () =>
        planContributionReview(
          { action: 'REJECT_TRANSFER', reason: probeReason, ...versions },
          context,
        ),
    ],
    [
      'REVERSE',
      () => {
        assertContributionReversible(versions, { ...context, attempts: row.attempts });
        calculateLedgerReversal(
          { id: fund.id, direction: 'IN', amount: row.amount, reversalOfId: null },
          {
            currentBalance: fund.currentBalance,
            refunds: reservations(fund),
            hasExistingReversal: false,
          },
        );
      },
    ],
    [
      'UPDATE_AMOUNT',
      () =>
        planContributionManagement(
          'UPDATE_CONTRIBUTION_AMOUNT',
          { amount: row.amount, ...versions },
          state,
        ),
    ],
    ['WAIVE', () => planContributionManagement('WAIVE_CONTRIBUTION', versions, state)],
    ['CANCEL', () => planContributionManagement('CANCEL_CONTRIBUTION', versions, state)],
    ['REISSUE', () => planContributionManagement('REISSUE_CONTRIBUTION', versions, state)],
  ]);
}

export function expenseActions(row: ExpenseState, fund: FundFacts, authority: ViewerAuthority) {
  const versions = { expectedVersion: row.version, expectedFinanceVersion: fund.financeVersion };
  const context = {
    ...authority,
    financeVersion: fund.financeVersion,
    fundStatus: fund.status,
    holderUserId: fund.holderUserId,
  };
  const reason = { ...versions, reason: probeReason };
  return actions(authority, [
    ['UPDATE', () => planExpenseMutation('UPDATE_EXPENSE', versions, row, context)],
    ['DELETE', () => planExpenseMutation('DELETE_EXPENSE', versions, row, context)],
    [
      'SUBMIT',
      () => {
        if (fund.handoverAccepted)
          throw new FinanceReadError('STATE_CONFLICT', 'HANDOVER_IN_PROGRESS');
        planExpenseMutation('SUBMIT_EXPENSE', versions, row, context);
      },
    ],
    ['WITHDRAW', () => planExpenseMutation('WITHDRAW_EXPENSE', versions, row, context)],
    [
      'CONFIRM',
      () => {
        planExpenseSettlement('CONFIRM_EXPENSE', reason, row, context);
        assertCanSpend(fund.currentBalance, reservations(fund), row.amount);
      },
    ],
    ['REJECT', () => planExpenseSettlement('REJECT_EXPENSE', reason, row, context)],
    ['REVERSE', () => planExpenseSettlement('REVERSE_EXPENSE', reason, row, context)],
  ]);
}
/** What approving a waiting expense leaves, and what is missing when the Fund cannot cover it. */
export function expenseFunding(row: Pick<ExpenseState, 'status' | 'amount'>, fund: FundFacts) {
  if (row.status !== 'SUBMITTED') return {};
  const left = fund.currentBalance - fund.reservedRefund - row.amount;
  return {
    available_balance_after: (left > 0n ? left : 0n).toString(),
    shortfall_amount: (left < 0n ? -left : 0n).toString(),
  };
}

export function refundViewerState(row: RefundState, fund: FundFacts, authority?: ViewerAuthority) {
  const open = ['PENDING', 'HOLDER_REPORTED'].includes(row.status);
  // The payer of a finished refund is whoever reported it, not today's Holder.
  const payer = open
    ? refundPayerUserId(row, { holderUserId: fund.holderUserId })
    : (row.holderReportedByUserId ?? undefined);
  if (!authority) return { payer_user_id: payer };
  const context = {
    ...authority,
    holderUserId: fund.holderUserId,
    fundStatus: fund.status,
    financeVersion: fund.financeVersion,
  };
  const confirmer = open ? attempt(() => refundConfirmer(row, context))?.value : undefined;
  const versions = { expectedVersion: row.version, expectedFinanceVersion: fund.financeVersion };
  const reason = { ...versions, reason: probeReason };
  return {
    payer_user_id: payer,
    previous_holder_confirmation_required: refundHeldByFormerHolder(row, context),
    next_confirmer_user_id: confirmer?.userId,
    next_confirmation_mode: confirmer?.mode,
    ...(open ? { verifier_required: refundNeedsVerifier(row, context) } : {}),
    available_actions: actions(authority, [
      [
        'ASSIGN_VERIFIER',
        () => {
          if (
            ![...authority.activeMemberUserIds].some((verifierUserId) =>
              allowed(() =>
                planRefundAction(
                  'ASSIGN_REFUND_VERIFIER',
                  { ...versions, verifierUserId },
                  row,
                  context,
                ),
              ),
            )
          )
            throw new RefundRuleError('STATE_CONFLICT');
        },
      ],
      ['REPORT_PAID', () => planRefundAction('REPORT_REFUND_PAID', versions, row, context)],
      [
        'CONFIRM_RECEIVED',
        () => planRefundAction('CONFIRM_REFUND_RECEIVED', versions, row, context),
      ],
      [
        'CONFIRM_NONRECEIPT',
        () => planRefundAction('CONFIRM_REFUND_NONRECEIPT', reason, row, context),
      ],
      [
        // The extra acknowledgement is stated separately, it does not hide the action.
        'CANCEL',
        () =>
          planRefundAction(
            'CANCEL_REFUND',
            {
              ...reason,
              ...(refundHeldByFormerHolder(row, context)
                ? { previousHolderTransferConfirmed: true as const }
                : {}),
            },
            row,
            context,
          ),
      ],
      ['REQUEST_REVERSAL', () => planRefundAction('REQUEST_REFUND_REVERSAL', reason, row, context)],
      [
        'CONSENT_REVERSAL',
        () => planRefundAction('CONSENT_REFUND_REVERSAL', versions, row, context),
      ],
      ['CANCEL_REVERSAL', () => planRefundAction('CANCEL_REFUND_REVERSAL', reason, row, context)],
      [
        'REVERSE',
        () =>
          planRefundAction(
            'REVERSE_REFUND',
            { ...versions, reason: row.reversalReason ?? '' },
            row,
            context,
          ),
      ],
    ]),
  };
}

export type DestinationFact = Readonly<{
  id: string;
  fundId: string;
  active: boolean;
  confirmedByHolderAt: string | null;
}>;
/** First thing still missing before members can be asked for money, and who has to do it. */
export function fundSetup(
  destinations: readonly DestinationFact[],
  fund: FundFacts,
  ownerUserId?: string,
): FinanceV1.FundSetup {
  const active = destinations.filter((item) => item.active);
  if (!active.length)
    return {
      step: 'DESTINATION_REQUIRED',
      required_roles: ['OWNER'],
      required_user_id: ownerUserId,
    };
  if (!active.some((item) => item.confirmedByHolderAt !== null))
    return {
      step: 'HOLDER_CONFIRMATION_REQUIRED',
      required_roles: ['HOLDER'],
      required_user_id: fund.holderUserId,
    };
  return { step: 'READY', required_roles: [] };
}
/** True when a request created now would be accepted, so it is false until setup is READY. */
export function canCreateContributionRequest(
  destinations: readonly DestinationFact[],
  fund: FundFacts,
  authority: ViewerAuthority,
) {
  if (authority.tripArchived || authority.closureLocked || fund.handoverAccepted) return false;
  return destinations.some((destination) =>
    allowed(() =>
      assertCanCreateContributionRequest(
        {
          title: probeReason,
          note: null,
          dueAt: null,
          expectedFinanceVersion: fund.financeVersion,
          contributions: [
            { memberUserId: authority.actorUserId, amount: 1n, destinationId: destination.id },
          ],
        },
        {
          ...authority,
          fundId: fund.id,
          fundStatus: fund.status,
          financeVersion: fund.financeVersion,
          destinations,
        },
      ),
    ),
  );
}
