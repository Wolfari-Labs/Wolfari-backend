import type { DatabaseProvider } from '@wolfari/database';
import type { FinanceV1 } from '@wolfari/contracts/grpc';
import {
  refundConfirmer,
  refundHeldByFormerHolder,
  refundNeedsVerifier,
} from '../domain/refund-management';
import type { RefundRow } from '../projections/refund-response';
import { issuedBeforeHandoverSql } from './handover-guards';
import { refundColumns, refundState } from './refund.repository';

type Client = Pick<DatabaseProvider, 'query'>;

/** Each kind is one rule the closure writer enforces; the readiness API reports the same counts. */
export const CLOSURE_BLOCKER_KINDS = [
  'BALANCE_NOT_ZERO',
  'CONTRIBUTIONS_OPEN',
  'EXPENSES_OPEN',
  'REFUNDS_OPEN',
  'PAYMENTS_OPEN',
  'PAYMENT_WEBHOOKS_OPEN',
  'BANK_TRANSFERS_REVIEW',
  'HOLDER_HANDOVER_OPEN',
] as const;
export type ClosureBlockerKind = (typeof CLOSURE_BLOCKER_KINDS)[number];

/** What is still open, once: the counts that reject a closure and the items that explain it. */
const open = {
  CONTRIBUTIONS_OPEN: `contributions c WHERE c.fund_id=$1 AND c.status IN ('PENDING','TRANSFER_REPORTED')`,
  EXPENSES_OPEN: `fund_expenses e WHERE e.fund_id=$1 AND e.deleted_at IS NULL AND e.status IN ('DRAFT','SUBMITTED')`,
  REFUNDS_OPEN: `fund_refunds WHERE fund_id=$1 AND
         (status IN ('PENDING','HOLDER_REPORTED') OR (status='CONFIRMED' AND reversal_requested_at IS NOT NULL))`,
  PAYMENTS_OPEN: `payment_attempts p JOIN contributions c ON c.id=p.contribution_id
         WHERE c.fund_id=$1 AND (p.needs_reconciliation OR p.status IN ('CREATED','PENDING') OR
           (p.status='SUCCEEDED' AND (c.status NOT IN ('CONFIRMED','REVERSED') OR NOT EXISTS
             (SELECT 1 FROM fund_transactions t WHERE t.fund_id=$1 AND t.contribution_id=c.id AND t.transaction_type='CONTRIBUTION'))))`,
  PAYMENT_WEBHOOKS_OPEN: `payment_webhook_receipts w JOIN payment_attempts p ON p.id=w.payment_attempt_id
         JOIN contributions c ON c.id=p.contribution_id WHERE c.fund_id=$1 AND w.signature_valid
         AND w.processing_status IN ('RECEIVED','NEEDS_REVIEW')`,
  HOLDER_HANDOVER_OPEN: `fund_holder_handovers h WHERE h.fund_id=$1 AND h.status IN ('NOMINATED','ACCEPTED')`,
  BANK_TRANSFERS_REVIEW: `bank_transfer_receipts b WHERE b.fund_id=$1 AND b.processing_status='NEEDS_REVIEW'`,
} as const;

export type ClosureCounts = {
  ledgerTotal: string;
  contributions: number;
  expenses: number;
  refunds: number;
  payments: number;
  webhooks: number;
  handovers: number;
  /** SePay money the Holder must resolve before the Fund may close. */
  bankTransfersNeedingReview: number;
};

/**
 * One query for both the closure writers and the readiness read, so the checklist can never
 * drift from the rule that rejects the closure.
 */
export async function closureCounts(client: Client, fundId: string): Promise<ClosureCounts> {
  const row = (
    await client.query<{
      ledger_total: string;
      contributions: number;
      expenses: number;
      refunds: number;
      payments: number;
      webhooks: number;
      handovers: number;
      bank_reviews: number;
    }>(
      `SELECT
       COALESCE((SELECT SUM(CASE WHEN direction='IN' THEN amount ELSE -amount END) FROM fund_transactions WHERE fund_id=$1),0)::text AS ledger_total,
       (SELECT COUNT(*) FROM ${open.CONTRIBUTIONS_OPEN})::int AS contributions,
       (SELECT COUNT(*) FROM ${open.EXPENSES_OPEN})::int AS expenses,
       (SELECT COUNT(*) FROM ${open.REFUNDS_OPEN})::int AS refunds,
       (SELECT COUNT(*) FROM ${open.PAYMENTS_OPEN})::int AS payments,
       (SELECT COUNT(*) FROM ${open.PAYMENT_WEBHOOKS_OPEN})::int AS webhooks,
       (SELECT COUNT(*) FROM ${open.HOLDER_HANDOVER_OPEN})::int AS handovers,
       (SELECT COUNT(*) FROM ${open.BANK_TRANSFERS_REVIEW})::int AS bank_reviews`,
      [fundId],
    )
  ).rows[0]!;
  return {
    ledgerTotal: row.ledger_total,
    contributions: Number(row.contributions),
    expenses: Number(row.expenses),
    refunds: Number(row.refunds),
    payments: Number(row.payments),
    webhooks: Number(row.webhooks),
    handovers: Number(row.handovers),
    bankTransfersNeedingReview: Number(row.bank_reviews),
  };
}

/** Blockers in display order; empty means a closure may be requested. */
export function closureBlockers(
  currentBalance: string,
  counts: ClosureCounts,
): { kind: ClosureBlockerKind; count: number }[] {
  const balanceOpen = BigInt(currentBalance) !== 0n || BigInt(counts.ledgerTotal) !== 0n;
  const list: [ClosureBlockerKind, number][] = [
    ['CONTRIBUTIONS_OPEN', counts.contributions],
    ['PAYMENTS_OPEN', counts.payments],
    ['PAYMENT_WEBHOOKS_OPEN', counts.webhooks],
    ['BANK_TRANSFERS_REVIEW', counts.bankTransfersNeedingReview],
    ['EXPENSES_OPEN', counts.expenses],
    ['REFUNDS_OPEN', counts.refunds],
    ['HOLDER_HANDOVER_OPEN', counts.handovers],
    ['BALANCE_NOT_ZERO', balanceOpen ? 1 : 0],
  ];
  return list.filter(([, count]) => count > 0).map(([kind, count]) => ({ kind, count }));
}

/** The writers' rule without the handover kind, which keeps its own HANDOVER_IN_PROGRESS error. */
export function blocksClosureWrite(currentBalance: string, counts: ClosureCounts): boolean {
  return closureBlockers(currentBalance, counts).some(
    (blocker) => blocker.kind !== 'HOLDER_HANDOVER_OPEN',
  );
}

export const CLOSURE_ITEM_LIMIT = 20;
export type ClosureItemContext = Readonly<{
  holderUserId: string;
  currentBalance: string;
  fundStatus: string;
  financeVersion: number;
  /** Absent only while an older Trip is still running. */
  roster?: Readonly<{ ownerUserId: string; activeMemberUserIds: ReadonlySet<string> }>;
}>;
type ItemRow = {
  id: string;
  status: string;
  role: string;
  user_id: string | null;
  amount?: string;
};

/**
 * The records behind each blocker and the one person whose turn it is. Bank transfers carry no
 * amount: only the Holder may read them.
 */
export async function closureBlockerItems(
  client: Client,
  fundId: string,
  kind: ClosureBlockerKind,
  context: ClosureItemContext,
): Promise<FinanceV1.ClosureBlockerItem[]> {
  const owner = context.roster?.ownerUserId;
  if (kind === 'BALANCE_NOT_ZERO')
    return [
      {
        id: fundId,
        status: 'BALANCE',
        required_role: 'OWNER',
        required_user_id: owner,
        amount: context.currentBalance,
      },
    ];
  const page = `LIMIT ${CLOSURE_ITEM_LIMIT}`;
  if (kind === 'REFUNDS_OPEN') {
    const { rows } = await client.query<RefundRow>(
      `SELECT ${refundColumns} FROM ${open.REFUNDS_OPEN} ORDER BY created_at,id ${page}`,
      [fundId],
    );
    return rows.map((row) => ({
      id: row.id,
      status: row.status,
      amount: row.amount,
      ...refundTurn(row, context),
    }));
  }
  const holder = "'HOLDER' AS role,$2::uuid AS user_id";
  const payable = `c.destination_snapshot->>'holder_user_id'=$2::text AND NOT ${issuedBeforeHandoverSql('c')}`;
  const select = {
    // A PENDING contribution issued before a handover cannot be paid: the Owner reissues it.
    CONTRIBUTIONS_OPEN: `c.id,c.status,c.amount::text,
      CASE WHEN c.status='TRANSFER_REPORTED' THEN 'HOLDER'
        WHEN ${payable} THEN 'MEMBER' ELSE 'OWNER' END AS role,
      CASE WHEN c.status='TRANSFER_REPORTED' THEN $2::uuid
        WHEN ${payable} THEN c.member_user_id END AS user_id`,
    EXPENSES_OPEN: `e.id,e.status,e.amount::text,
      CASE e.status WHEN 'DRAFT' THEN 'CREATOR' ELSE 'HOLDER' END AS role,
      CASE e.status WHEN 'DRAFT' THEN e.created_by_user_id ELSE $2::uuid END AS user_id`,
    PAYMENTS_OPEN: `p.id,p.status,c.amount::text,${holder}`,
    PAYMENT_WEBHOOKS_OPEN: `w.id,w.processing_status AS status,${holder}`,
    BANK_TRANSFERS_REVIEW: `b.id,b.processing_status AS status,${holder}`,
    HOLDER_HANDOVER_OPEN: `h.id,h.status,
      CASE WHEN h.status='ACCEPTED' AND h.old_holder_confirmed_at IS NULL THEN 'HOLDER' ELSE 'NEW_HOLDER' END AS role,
      CASE WHEN h.status='ACCEPTED' AND h.old_holder_confirmed_at IS NULL THEN $2::uuid ELSE h.new_holder_user_id END AS user_id`,
  }[kind];
  const { rows } = await client.query<ItemRow>(
    `SELECT ${select} FROM ${open[kind]} ORDER BY 1 ${page}`,
    [fundId, context.holderUserId],
  );
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    amount: row.amount,
    required_role: row.role,
    required_user_id: row.user_id ?? (row.role === 'OWNER' ? owner : undefined),
  }));
}

function refundTurn(
  row: RefundRow,
  context: ClosureItemContext,
): Pick<FinanceV1.ClosureBlockerItem, 'required_role' | 'required_user_id'> {
  const holder = { required_role: 'HOLDER', required_user_id: context.holderUserId };
  const owner = { required_role: 'OWNER', required_user_id: context.roster?.ownerUserId };
  const state = refundState(row);
  if (state.status === 'PENDING') return holder;
  if (state.status === 'CONFIRMED')
    return state.reversalConsentedAt
      ? holder
      : { required_role: 'RECIPIENT', required_user_id: state.memberUserId };
  // Not received after all: the Owner cancels, unless the recipient finds the money and confirms.
  // Unless a former Holder reported paying: then today's Holder has to get that money back first.
  if (refundHeldByFormerHolder(state, context)) return holder;
  if (state.nonreceiptConfirmedAt || !context.roster) return owner;
  const rules = {
    ...context.roster,
    actorUserId: context.roster.ownerUserId,
    tripArchived: false,
    holderUserId: context.holderUserId,
    fundStatus: context.fundStatus,
    financeVersion: context.financeVersion,
  };
  if (!rules.activeMemberUserIds.has(state.memberUserId) || refundNeedsVerifier(state, rules))
    return owner;
  const confirmer = refundConfirmer(state, rules);
  return {
    required_role: {
      RECIPIENT: 'RECIPIENT',
      OWNER: 'OWNER',
      ASSIGNED_MEMBER: 'VERIFIER',
      SELF_UNVERIFIED: 'OWNER',
    }[confirmer.mode],
    required_user_id: confirmer.userId,
  };
}
