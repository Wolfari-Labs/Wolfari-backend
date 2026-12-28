import { describe, expect, it } from 'vitest';
import type { ExpenseState } from './expense-management';
import type { RefundState } from './refund-management';
import {
  canCreateContributionRequest,
  contributionActions,
  expenseActions,
  expenseFunding,
  fundSetup,
  refundViewerState,
  type ContributionFacts,
  type FundFacts,
} from './viewer-actions';

const id = (n: number) => `${n}0000000-0000-4000-8000-000000000001`;
const [fundId, O, A, B, C] = [id(1), id(2), id(3), id(4), id(5)] as const;
const fund: FundFacts = {
  id: fundId,
  holderUserId: B,
  status: 'OPEN',
  financeVersion: 7,
  currentBalance: 2_500_000n,
  reservedRefund: 300_000n,
  handoverAccepted: false,
};
const viewer = (actorUserId: string, members = [O, A, B, C]) => ({
  actorUserId,
  ownerUserId: O,
  activeMemberUserIds: new Set(members),
  tripArchived: false,
  closureLocked: false,
});

describe('refund: who paid and who confirms next (O Owner, A former Holder who paid, B new Holder, C member)', () => {
  const reported: RefundState = {
    memberUserId: C,
    status: 'HOLDER_REPORTED',
    version: 2,
    nonreceiptConfirmedAt: null,
    reversalRequestedAt: null,
    reversalConsentedAt: null,
    reversalReason: null,
    holderReportedByUserId: A,
  };
  it.each([
    ['A receives', A, O, 'OWNER'],
    ['B receives', B, B, 'RECIPIENT'],
    ['C receives', C, C, 'RECIPIENT'],
  ])('%s', (_name, recipient, confirmer, mode) => {
    const row = { ...reported, memberUserId: recipient };
    for (const actor of [O, A, B, C]) {
      const state = refundViewerState(row, fund, viewer(actor));
      expect(state).toMatchObject({
        payer_user_id: A,
        next_confirmer_user_id: confirmer,
        next_confirmation_mode: mode,
        verifier_required: false,
      });
      expect(state.available_actions?.items?.includes('CONFIRM_RECEIVED')).toBe(
        actor === confirmer,
      );
    }
  });
  it('asks the Owner who is also Holder and recipient to assign a verifier', () => {
    const own = { ...reported, memberUserId: O, holderReportedByUserId: O };
    const ownFund = { ...fund, holderUserId: O };
    const waiting = refundViewerState(own, ownFund, viewer(O));
    expect(waiting).toMatchObject({ payer_user_id: O, verifier_required: true });
    expect(waiting.next_confirmer_user_id).toBeUndefined();
    expect(waiting.available_actions?.items).toContain('ASSIGN_VERIFIER');
    expect(waiting.available_actions?.items).not.toContain('CONFIRM_RECEIVED');
    const assigned = {
      ...own,
      verifierUserId: C,
      verifierAssignedByUserId: O,
      verifierHolderUserId: O,
    };
    expect(refundViewerState(assigned, ownFund, viewer(C))).toMatchObject({
      next_confirmer_user_id: C,
      next_confirmation_mode: 'ASSIGNED_MEMBER',
      verifier_required: false,
      available_actions: { items: ['CONFIRM_RECEIVED'] },
    });
  });
  it('lets a single member confirm alone and says the result is unverified', () => {
    const state = refundViewerState(
      { ...reported, memberUserId: O, holderReportedByUserId: O },
      { ...fund, holderUserId: O },
      viewer(O, [O]),
    );
    expect(state).toMatchObject({
      next_confirmer_user_id: O,
      next_confirmation_mode: 'SELF_UNVERIFIED',
      verifier_required: false,
    });
    expect(state.available_actions?.items).toContain('CONFIRM_RECEIVED');
  });
  it('names the original payer of a finished refund, and no next confirmer', () => {
    const state = refundViewerState({ ...reported, status: 'CONFIRMED' }, fund, viewer(B));
    expect(state).toMatchObject({ payer_user_id: A, next_confirmer_user_id: undefined });
    expect(state).not.toHaveProperty('verifier_required');
    expect(state.available_actions).toEqual({ items: ['REQUEST_REVERSAL'] });
  });
  it('gives the cancel of money A kept to Holder B, and a waiting reversal a way out', () => {
    const kept = { ...reported, nonreceiptConfirmedAt: new Date() };
    const codes = (row: typeof kept, actor: string) =>
      refundViewerState(row, fund, viewer(actor)).available_actions?.items ?? [];
    expect(refundViewerState(kept, fund, viewer(B)).previous_holder_confirmation_required).toBe(
      true,
    );
    expect(codes(kept, B)).toContain('CANCEL');
    expect(codes(kept, O)).not.toContain('CANCEL');
    const asked = {
      ...reported,
      status: 'CONFIRMED' as const,
      reversalRequestedAt: new Date(),
      reversalReason: 'Nhầm',
    };
    expect(codes(asked as typeof kept, B)).toContain('CANCEL_REVERSAL');
    expect(codes(asked as typeof kept, asked.memberUserId)).toContain('CANCEL_REVERSAL');
  });
  it('leaves actions out when the roster is unknown instead of claiming there are none', () => {
    expect(refundViewerState(reported, fund)).toEqual({ payer_user_id: A });
  });
});

describe('contribution after a handover from A to B', () => {
  const snapshot = {
    schema_version: 1,
    fund_id: fundId,
    holder_user_id: A,
    destination_id: id(6),
    destination_version: 1,
    destination_type: 'VIETQR',
    confirmed_by_holder_at: '2026-11-12T00:00:00Z',
    recipient: { bank_code: 'VCB', account_number: '001', account_name: 'TEST' },
  };
  const row: ContributionFacts = {
    memberUserId: C,
    amount: 500_000n,
    status: 'PENDING',
    version: 1,
    requestStatus: 'OPEN',
    destinationSnapshot: snapshot,
    attempts: [],
    hasOriginalReceipt: false,
    destinationReady: true,
    instructionCurrent: false,
  };
  const items = (
    patch: Partial<ContributionFacts>,
    actor: string,
    change: Partial<FundFacts> = {},
  ) => contributionActions({ ...row, ...patch }, { ...fund, ...change }, viewer(actor)).items;
  it('gives every open contribution someone who can resolve it', () => {
    expect(items({}, O)).toEqual(['UPDATE_AMOUNT', 'WAIVE', 'CANCEL', 'REISSUE']);
    expect(items({}, C)).toEqual(['REPORT_TRANSFER']);
    expect(items({ status: 'TRANSFER_REPORTED' }, B)).toEqual([
      'CONFIRM_RECEIVED',
      'REJECT_TRANSFER',
    ]);
    expect(items({ status: 'TRANSFER_REPORTED' }, A)).toEqual([]);
  });
  it('hides reissue until the new Holder confirms a destination or while a payment is running', () => {
    expect(items({ destinationReady: false }, O)).not.toContain('REISSUE');
    expect(items({ instructionCurrent: true }, O)).not.toContain('REISSUE');
    expect(items({ attempts: [{ status: 'PENDING', needs_reconciliation: false }] }, O)).toEqual(
      [],
    );
  });
  it('offers a reversal only to the Holder and only while the balance covers it', () => {
    const confirmed = { status: 'CONFIRMED' as const, hasOriginalReceipt: true };
    expect(items(confirmed, B)).toEqual(['REVERSE']);
    expect(items(confirmed, O)).toEqual([]);
    expect(items(confirmed, B, { currentBalance: 700_000n })).toEqual([]);
  });
  it('offers nothing while Trip refuses all Finance commands', () => {
    for (const lock of [{ tripArchived: true }, { closureLocked: true }])
      expect(contributionActions(row, fund, { ...viewer(O), ...lock })).toEqual({ items: [] });
  });
});

describe('expense waiting for approval', () => {
  const row: ExpenseState = {
    id: id(7),
    createdByUserId: C,
    status: 'SUBMITTED',
    version: 1,
    title: 'Khách sạn',
    description: null,
    amount: 3_600_000n,
    category: null,
    receiptObjectKey: null,
    paidAt: null,
    paymentMethod: null,
  };
  it('states the shortfall and withholds approval: 2.2M available, 3.6M asked', () => {
    expect(expenseFunding(row, fund)).toEqual({
      available_balance_after: '0',
      shortfall_amount: '1400000',
    });
    expect(expenseActions(row, fund, viewer(B)).items).toEqual(['REJECT']);
  });
  it('states what is left when the Fund covers it', () => {
    const small = { ...row, amount: 200_000n };
    expect(expenseFunding(small, fund)).toEqual({
      available_balance_after: '2000000',
      shortfall_amount: '0',
    });
    expect(expenseActions(small, fund, viewer(B)).items).toEqual(['CONFIRM', 'REJECT']);
    expect(expenseActions(small, fund, viewer(C)).items).toEqual(['WITHDRAW']);
    expect(expenseFunding({ ...small, status: 'DRAFT' }, fund)).toEqual({});
  });
  it('does not offer submitting during an accepted handover', () => {
    const draft = { ...row, status: 'DRAFT' as const };
    expect(expenseActions(draft, fund, viewer(C)).items).toEqual(['UPDATE', 'DELETE', 'SUBMIT']);
    expect(
      expenseActions(draft, { ...fund, handoverAccepted: true }, viewer(C)).items,
    ).not.toContain('SUBMIT');
  });
});

describe('fund setup and next step', () => {
  const destination = (active: boolean, confirmed: boolean) => ({
    id: id(6),
    fundId,
    active,
    confirmedByHolderAt: confirmed ? '2026-11-12T00:00:00Z' : null,
  });
  it('names the missing step, the role and the person', () => {
    expect(fundSetup([destination(false, false)], fund, O)).toEqual({
      step: 'DESTINATION_REQUIRED',
      required_roles: ['OWNER'],
      required_user_id: O,
    });
    expect(fundSetup([destination(true, false)], fund, O)).toEqual({
      step: 'HOLDER_CONFIRMATION_REQUIRED',
      required_roles: ['HOLDER'],
      required_user_id: B,
    });
    expect(fundSetup([destination(true, true)], fund, O)).toEqual({
      step: 'READY',
      required_roles: [],
    });
  });
  it('keeps the permission model: only the Owner, only once setup is ready', () => {
    const ready = [destination(true, true)];
    expect(canCreateContributionRequest(ready, fund, viewer(O))).toBe(true);
    expect(canCreateContributionRequest(ready, fund, viewer(B))).toBe(false);
    expect(canCreateContributionRequest([destination(true, false)], fund, viewer(O))).toBe(false);
    expect(canCreateContributionRequest(ready, fund, { ...viewer(O), closureLocked: true })).toBe(
      false,
    );
    expect(
      canCreateContributionRequest(ready, { ...fund, handoverAccepted: true }, viewer(O)),
    ).toBe(false);
  });
});
