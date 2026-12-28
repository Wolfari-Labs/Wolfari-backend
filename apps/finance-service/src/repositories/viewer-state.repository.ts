import { Inject, Injectable } from '@nestjs/common';
import type { FinanceV1 } from '@wolfari/contracts/grpc';
import { DatabaseProvider } from '@wolfari/database';
import type { ContributionStatus } from '../domain/contribution-transition';
import { paymentInProgress, type PaymentAttemptFact } from '../domain/contribution-review';
import { namesDestination } from '../domain/destination-holder';
import { instructionProblem } from '../domain/payment-instruction';
import {
  canCreateContributionRequest,
  contributionActions,
  expenseActions,
  expenseFunding,
  fundSetup,
  refundViewerState,
  type DestinationFact,
  type FundFacts,
} from '../domain/viewer-actions';
import { FinanceReadError, type FinanceConflictReason } from '../finance.errors';
import type { ExpenseRow } from '../projections/expense-response';
import type { RefundRow } from '../projections/refund-response';
import { expenseColumns, expenseState } from './expense.repository';
import { issuedBeforeHandoverSql } from './handover-guards';
import { reissueDestinationSql } from './payment-destination.repository';
import { refundColumns, refundState } from './refund.repository';

type Client = Pick<DatabaseProvider, 'query'>;
export type Viewer = Readonly<{
  actorUserId: string;
  isOwner: boolean;
  tripArchived: boolean;
  closureLocked: boolean;
  /** Missing only while an older Trip is still running; actions are then left out, not guessed. */
  roster?: Readonly<{ ownerUserId: string; activeMemberUserIds: ReadonlySet<string> }>;
}>;
const authorityOf = (viewer: Viewer) =>
  viewer.roster && {
    actorUserId: viewer.actorUserId,
    tripArchived: viewer.tripArchived,
    closureLocked: viewer.closureLocked,
    ...viewer.roster,
  };
type ContributionStateRow = {
  id: string;
  member_user_id: string;
  amount: string;
  status: ContributionStatus;
  version: number;
  destination_version: number;
  destination_snapshot: unknown;
  replaces_contribution_id: string | null;
  replaced_by_contribution_id: string | null;
  request_status: string;
  trip_id: string;
  currency: string;
  attempts: PaymentAttemptFact[];
  has_receipt: boolean;
  issued_before_handover: boolean;
  reissue_destination: { id: string; version: number } | null;
};

/**
 * Adds what one viewer needs to know to rows that are already public: who has to act, which
 * commands would be accepted and why not. Reads only; a command re-checks everything under lock.
 * A row that changed between the list and this read keeps its fields but gets no viewer state.
 */
@Injectable()
export class ViewerStateRepository {
  constructor(@Inject(DatabaseProvider) private readonly db: Client) {}

  private async facts(fundId: string): Promise<FundFacts> {
    const row = (
      await this.db.query<{
        holder_user_id: string;
        status: FundFacts['status'];
        finance_version: number;
        current_balance: string;
        reserved_refund: string;
        handover_accepted: boolean;
      }>(
        `SELECT f.holder_user_id,f.status,f.finance_version,f.current_balance::text,
         (SELECT COALESCE(SUM(r.amount),0)::text FROM fund_refunds r
           WHERE r.fund_id=f.id AND r.status IN ('PENDING','HOLDER_REPORTED')) AS reserved_refund,
         EXISTS(SELECT 1 FROM fund_holder_handovers h
           WHERE h.fund_id=f.id AND h.status='ACCEPTED') AS handover_accepted
         FROM funds f WHERE f.id=$1`,
        [fundId],
      )
    ).rows[0];
    if (!row) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    return {
      id: fundId,
      holderUserId: row.holder_user_id,
      status: row.status,
      financeVersion: row.finance_version,
      currentBalance: BigInt(row.current_balance),
      reservedRefund: BigInt(row.reserved_refund),
      handoverAccepted: row.handover_accepted,
    };
  }

  async contributions(
    fundId: string,
    views: readonly FinanceV1.ContributionView[],
    viewer: Viewer,
  ): Promise<FinanceV1.ContributionView[]> {
    if (!views.length) return [];
    const fund = await this.facts(fundId);
    const rows = (
      await this.db.query<ContributionStateRow>(
        `SELECT c.id,c.member_user_id,c.amount::text,c.status,c.version,c.destination_version,
         c.destination_snapshot,c.replaces_contribution_id,r.status AS request_status,f.trip_id,f.currency,
         (SELECT n.id FROM contributions n WHERE n.replaces_contribution_id=c.id) AS replaced_by_contribution_id,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('status',p.status,'needs_reconciliation',p.needs_reconciliation))
           FROM payment_attempts p WHERE p.contribution_id=c.id),'[]'::jsonb) AS attempts,
         EXISTS(SELECT 1 FROM fund_transactions t
           WHERE t.contribution_id=c.id AND t.transaction_type='CONTRIBUTION') AS has_receipt,
         ${issuedBeforeHandoverSql('c')} AS issued_before_handover,
         (SELECT jsonb_build_object('id',d.id,'version',d.version) FROM payment_destinations d
           WHERE ${reissueDestinationSql('c.fund_id', "c.destination_snapshot->>'destination_type'")}
           ORDER BY (d.destination_type=c.destination_snapshot->>'destination_type') DESC LIMIT 1) AS reissue_destination
         FROM contributions c JOIN funds f ON f.id=c.fund_id
         JOIN contribution_requests r ON r.id=c.request_id AND r.fund_id=c.fund_id
         WHERE c.fund_id=$1 AND c.id=ANY($2::uuid[])`,
        [fundId, views.map((view) => view.id)],
      )
    ).rows;
    const byId = new Map(rows.map((row) => [row.id, row]));
    const authority = authorityOf(viewer);
    return views.map((view) => {
      const row = byId.get(view.id ?? '');
      if (!row || row.version !== view.version) return view;
      const recipient = (row.destination_snapshot as { holder_user_id?: unknown } | null)
        ?.holder_user_id;
      const recipientHolder = typeof recipient === 'string' ? recipient : undefined;
      const problem = this.problem(row, fund, viewer);
      return {
        ...view,
        recipient_holder_user_id: recipientHolder,
        instruction_valid: problem === undefined,
        instruction_invalid_reason: problem,
        previous_holder_confirmation_required:
          ['PENDING', 'TRANSFER_REPORTED'].includes(row.status) &&
          recipientHolder !== fund.holderUserId,
        replaces_contribution_id: row.replaces_contribution_id ?? undefined,
        replaced_by_contribution_id: row.replaced_by_contribution_id ?? undefined,
        ...(authority
          ? {
              available_actions: contributionActions(
                {
                  memberUserId: row.member_user_id,
                  amount: BigInt(row.amount),
                  status: row.status,
                  version: row.version,
                  requestStatus: row.request_status,
                  destinationSnapshot: row.destination_snapshot,
                  attempts: row.attempts,
                  hasOriginalReceipt: row.has_receipt,
                  destinationReady: row.reissue_destination !== null,
                  instructionCurrent: namesDestination(
                    row.destination_snapshot,
                    fund.holderUserId,
                    row.reissue_destination,
                  ),
                },
                fund,
                authority,
              ),
            }
          : {}),
      };
    });
  }
  private problem(
    row: ContributionStateRow,
    fund: FundFacts,
    viewer: Viewer,
  ): FinanceConflictReason | undefined {
    if (viewer.tripArchived) return 'TRIP_ARCHIVED';
    if (viewer.closureLocked) return 'CLOSURE_PENDING';
    return instructionProblem({
      id: row.id,
      fund_id: fund.id,
      trip_id: row.trip_id,
      member_user_id: row.member_user_id,
      holder_user_id: fund.holderUserId,
      amount: row.amount,
      currency: row.currency,
      status: row.status,
      fund_status: fund.status,
      request_status: row.request_status,
      destination_version: row.destination_version,
      destination_snapshot: row.destination_snapshot,
      blocked_payment: row.has_receipt || paymentInProgress(row.attempts),
      issued_before_handover: row.issued_before_handover,
    });
  }

  async contributionRequests(
    fundId: string,
    views: readonly FinanceV1.ContributionRequestView[],
    viewer: Viewer,
  ): Promise<FinanceV1.ContributionRequestView[]> {
    const rows = await this.contributions(
      fundId,
      views.flatMap((view) => view.contributions ?? []),
      viewer,
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    return views.map((view) => ({
      ...view,
      contributions: view.contributions?.map((row) => byId.get(row.id) ?? row),
    }));
  }

  async expenses(
    fundId: string,
    views: readonly FinanceV1.ExpenseView[],
    viewer: Viewer,
  ): Promise<FinanceV1.ExpenseView[]> {
    if (!views.length) return [];
    const fund = await this.facts(fundId);
    const rows = (
      await this.db.query<ExpenseRow>(
        `SELECT ${expenseColumns} FROM fund_expenses
         WHERE fund_id=$1 AND deleted_at IS NULL AND id=ANY($2::uuid[])`,
        [fundId, views.map((view) => view.id)],
      )
    ).rows;
    const byId = new Map(rows.map((row) => [row.id, expenseState(row)]));
    const authority = authorityOf(viewer);
    return views.map((view) => {
      const row = byId.get(view.id ?? '');
      if (!row || row.version !== view.version) return view;
      return {
        ...view,
        ...expenseFunding(row, fund),
        ...(authority ? { available_actions: expenseActions(row, fund, authority) } : {}),
      };
    });
  }

  async refunds(
    fundId: string,
    views: readonly FinanceV1.RefundView[],
    viewer: Viewer,
  ): Promise<FinanceV1.RefundView[]> {
    if (!views.length) return [];
    const fund = await this.facts(fundId);
    const rows = (
      await this.db.query<RefundRow>(
        `SELECT ${refundColumns} FROM fund_refunds WHERE fund_id=$1 AND id=ANY($2::uuid[])`,
        [fundId, views.map((view) => view.id)],
      )
    ).rows;
    const byId = new Map(rows.map((row) => [row.id, refundState(row)]));
    return views.map((view) => {
      const row = byId.get(view.id ?? '');
      if (!row || row.version !== view.version) return view;
      return { ...view, ...refundViewerState(row, fund, authorityOf(viewer)) };
    });
  }

  async fund(view: FinanceV1.FundView, viewer: Viewer): Promise<FinanceV1.FundView> {
    const fundId = view.id!;
    const fund = await this.facts(fundId);
    const totals = (
      await this.db.query<{
        status: string;
        count: number;
        amount: string;
        my_count: number;
        my_amount: string;
      }>(
        `SELECT status,COUNT(*)::int AS count,SUM(amount)::text AS amount,
         COUNT(*) FILTER (WHERE member_user_id=$2)::int AS my_count,
         COALESCE(SUM(amount) FILTER (WHERE member_user_id=$2),0)::text AS my_amount
         FROM contributions WHERE fund_id=$1 AND status IN ('PENDING','TRANSFER_REPORTED','CONFIRMED')
         GROUP BY status`,
        [fundId, viewer.actorUserId],
      )
    ).rows;
    const destinations = (
      await this.db.query<{ id: string; active: boolean; confirmed: boolean }>(
        'SELECT id,active,confirmed_by_holder_at IS NOT NULL AS confirmed FROM payment_destinations WHERE fund_id=$1',
        [fundId],
      )
    ).rows.map((row): DestinationFact => ({
      id: row.id,
      fundId,
      active: row.active,
      confirmedByHolderAt: row.confirmed ? 'confirmed' : null,
    }));
    const sum = (mine: boolean): FinanceV1.ContributionTotals => {
      const of = (status: string) => {
        const row = totals.find((item) => item.status === status);
        return {
          amount: (mine ? row?.my_amount : row?.amount) ?? '0',
          count: (mine ? row?.my_count : row?.count) ?? 0,
        };
      };
      return {
        to_transfer: of('PENDING'),
        awaiting_confirmation: of('TRANSFER_REPORTED'),
        confirmed: of('CONFIRMED'),
      };
    };
    const authority = authorityOf(viewer);
    return {
      ...view,
      my_contributions: sum(true),
      all_contributions: sum(false),
      setup: fundSetup(destinations, fund, viewer.roster?.ownerUserId),
      ...(authority
        ? {
            viewer: {
              is_owner: viewer.isOwner,
              is_holder: fund.holderUserId === viewer.actorUserId,
              can_create_contribution_request: canCreateContributionRequest(
                destinations,
                fund,
                authority,
              ),
            },
          }
        : {}),
    };
  }
}
