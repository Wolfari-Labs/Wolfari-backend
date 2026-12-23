import { FinanceReadError } from '../finance.errors';
import {
  assertContributionActionAllowed,
  type ContributionPermissionContext,
} from './contribution-permissions';
import {
  planManualContributionTransition,
  type ContributionTransitionContext,
  type ManualContributionCommand,
} from './contribution-transition';
import { destinationHolder, previousHolderReceiptAudit } from './destination-holder';

export type PaymentAttemptFact = Readonly<{ status: string; needs_reconciliation: boolean }>;
/** Money may still arrive, or already did, through a provider. */
export const paymentInProgress = (attempts: readonly PaymentAttemptFact[]) =>
  attempts.some(
    (a) => a.needs_reconciliation || ['CREATED', 'PENDING', 'SUCCEEDED'].includes(a.status),
  );

/**
 * Every rule of report/confirm/reject. The write command and available_actions both call this, so a
 * button can never be offered that the command would refuse.
 */
export function planContributionReview(
  command: ManualContributionCommand,
  context: ContributionTransitionContext &
    Readonly<{
      fundId: string;
      requestStatus: string;
      tripArchived: boolean;
      destinationSnapshot: unknown;
      paymentInProgress: boolean;
    }>,
) {
  assertContributionActionAllowed(command.action, context);
  if (context.requestStatus !== 'OPEN' || context.tripArchived)
    throw new FinanceReadError('STATE_CONFLICT');
  const previousHolderAudit =
    command.action === 'CONFIRM_RECEIVED'
      ? previousHolderReceiptAudit(
          destinationHolder(context.destinationSnapshot, context.fundId),
          context.holderUserId,
          command.previousHolderTransferConfirmed,
        )
      : {};
  if (context.paymentInProgress)
    throw new FinanceReadError('STATE_CONFLICT', 'PAYMENT_IN_PROGRESS');
  try {
    return { previousHolderAudit, effect: planManualContributionTransition(command, context) };
  } catch (error) {
    if (error instanceof RangeError) throw new FinanceReadError('STATE_CONFLICT');
    throw error;
  }
}

/** Every rule of a contribution reversal except the ledger arithmetic, which needs the entry. */
export function assertContributionReversible(
  body: Readonly<{ expectedVersion: number; expectedFinanceVersion: number }>,
  context: ContributionPermissionContext &
    Readonly<{
      status: string;
      version: number;
      fundStatus: string;
      requestStatus: string;
      tripArchived: boolean;
      financeVersion: number;
      attempts: readonly PaymentAttemptFact[];
    }>,
) {
  assertContributionActionAllowed('REVERSE_CONTRIBUTION', context);
  if (
    context.fundStatus !== 'OPEN' ||
    context.requestStatus !== 'OPEN' ||
    context.tripArchived ||
    context.status !== 'CONFIRMED'
  )
    throw new FinanceReadError('STATE_CONFLICT');
  if (
    context.version !== body.expectedVersion ||
    context.financeVersion !== body.expectedFinanceVersion
  )
    throw new FinanceReadError('VERSION_CONFLICT');
  if (context.version === 2147483647 || context.financeVersion === 2147483647)
    throw new FinanceReadError('STATE_CONFLICT');
  if (
    context.attempts.some(
      (attempt) => attempt.needs_reconciliation || ['CREATED', 'PENDING'].includes(attempt.status),
    ) ||
    context.attempts.filter((attempt) => attempt.status === 'SUCCEEDED').length > 1
  )
    throw new FinanceReadError('STATE_CONFLICT');
}
