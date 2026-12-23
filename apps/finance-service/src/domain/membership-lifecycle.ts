const int32Max = 2_147_483_647;

export type MembershipLifecycleFacts = Readonly<{
  fundStatus: string;
  targetIsHolder: boolean;
  closurePending: boolean;
  handoverPending?: boolean;
  hasTransferReported: boolean;
  hasBlockingPayment: boolean;
  hasBlockingRefund: boolean;
  hasInconsistentLedger: boolean;
  financeVersion: number;
  pendingContributionVersions: readonly number[];
}>;

export type MembershipLifecycleBlocker =
  | 'FUND_HOLDER'
  | 'CLOSURE_PENDING'
  | 'HOLDER_HANDOVER_OPEN'
  | 'TRANSFER_REPORTED'
  | 'PAYMENTS_OPEN'
  | 'REFUNDS_OPEN'
  | 'FINANCE_REVIEW_REQUIRED';
export type MembershipLifecyclePlan = Readonly<{
  blocked: boolean;
  blockers: readonly MembershipLifecycleBlocker[];
  waivePending: boolean;
  financeVersion: number;
}>;

/**
 * Plans only from facts read under the Fund lock. A lifecycle command must inspect
 * every blocker before it waives any contribution, so callers can commit all
 * effects and the terminal receipt in one transaction.
 */
export function planMembershipLifecycle(facts: MembershipLifecycleFacts): MembershipLifecyclePlan {
  const knownFundStatus = ['OPEN', 'CLOSING', 'CLOSED'].includes(facts.fundStatus);
  const hasPending = facts.pendingContributionVersions.length > 0;
  const canAdvanceVersions =
    facts.financeVersion < int32Max &&
    facts.pendingContributionVersions.every(
      (version) => Number.isInteger(version) && version > 0 && version < int32Max,
    );
  const rules: [MembershipLifecycleBlocker, boolean][] = [
    ['FUND_HOLDER', facts.targetIsHolder && facts.fundStatus !== 'CLOSED'],
    ['CLOSURE_PENDING', facts.fundStatus === 'CLOSING' || facts.closurePending],
    ['HOLDER_HANDOVER_OPEN', Boolean(facts.handoverPending)],
    ['TRANSFER_REPORTED', facts.hasTransferReported],
    ['PAYMENTS_OPEN', facts.hasBlockingPayment],
    ['REFUNDS_OPEN', facts.hasBlockingRefund],
    // Stored data the member cannot fix: someone has to look at the Fund first.
    [
      'FINANCE_REVIEW_REQUIRED',
      !knownFundStatus ||
        facts.hasInconsistentLedger ||
        (facts.fundStatus === 'CLOSED' && hasPending) ||
        (hasPending && !canAdvanceVersions),
    ],
  ];
  const blockers = rules.filter(([, applies]) => applies).map(([kind]) => kind);
  const blocked = blockers.length > 0;

  const waivePending = !blocked && facts.fundStatus === 'OPEN' && hasPending;
  return {
    blocked,
    blockers,
    waivePending,
    financeVersion: facts.financeVersion + Number(waivePending),
  };
}
