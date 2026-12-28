import { Inject, Injectable } from '@nestjs/common';
import type { CommonV1, FinanceV1 } from '@wolfari/contracts/grpc';
import { DatabaseProvider } from '@wolfari/database';
import { randomUUID } from 'node:crypto';
import { planMembershipLifecycle } from '../domain/membership-lifecycle';
import { FinanceReadError, readUuid } from '../finance.errors';
import {
  lifecycleCommandScope,
  receiptView,
  type FundReceipt,
  type StoredResult,
} from './fund-command.repository';

type LifecycleIntent = Readonly<{
  operationId: string;
  actor: string;
  tripId: string;
  targetMembershipId: string;
  targetUserId: string;
  scope: 'LEAVE_MEMBER' | 'REMOVE_MEMBER';
  hash: string;
}>;
type Client = Pick<DatabaseProvider, 'query'>;
type FundRow = {
  id: string;
  holder_user_id: string;
  status: string;
  finance_version: number;
};
type ContributionRow = { id: string; status: string; version: number; amount: string };
type AttemptRow = {
  id: string;
  contribution_id: string;
  status: string;
  needs_reconciliation: boolean;
};
type WebhookRow = { payment_attempt_id: string; processing_status: string };
type RefundRow = { status: string; reversal_requested_at: Date | null };
type ContributionLedgerRow = { id: string; contribution_id: string };

@Injectable()
export class LifecycleFinanceRepository {
  constructor(@Inject(DatabaseProvider) private readonly db: DatabaseProvider) {}

  async tripState(tripId: string) {
    const trip = readUuid(tripId);
    return this.db.withTransaction(async (client) => {
      await client.query("SET LOCAL statement_timeout='1500ms'");
      const funds = (
        await client.query<{ id: string; status: string }>(
          'SELECT id,status FROM funds WHERE trip_id=$1 ORDER BY id FOR SHARE',
          [trip],
        )
      ).rows;
      if (!funds.length) return { can_archive: true, can_transfer: true };
      const pending = await client.query(
        "SELECT 1 FROM fund_holder_handovers WHERE fund_id=ANY($1::uuid[]) AND status IN ('NOMINATED','ACCEPTED') LIMIT 1",
        [funds.map((f) => f.id)],
      );
      return {
        can_archive: funds.every((f) => f.status === 'CLOSED'),
        can_transfer: !funds.some((f) => f.status === 'CLOSING') && !pending.rowCount,
      };
    });
  }

  private parse(
    input: FinanceV1.ExecuteTripOperationRequest | FinanceV1.CancelOperationIfNotCommittedRequest,
    scope: string,
  ): LifecycleIntent {
    const context = input.authorization_context;
    const target = input.membership_target;
    const operationId = readUuid(input.operation_id);
    if (
      !context ||
      !target ||
      !lifecycleCommandScope(scope) ||
      context.command_scope !== scope ||
      context.actor?.system_actor !== undefined ||
      !/^[a-f0-9]{64}$/.test(input.request_hash ?? '') ||
      !Number.isInteger(context.context_revision) ||
      Number(context.context_revision) < 1 ||
      typeof target.reason !== 'string' ||
      !target.reason.trim() ||
      target.reason.includes('\u0000') ||
      [...target.reason.trim()].length > 1000
    )
      throw new FinanceReadError('VALIDATION_FAILED');
    const actor = readUuid(context.actor?.actor_user_id);
    const tripId = readUuid(context.trip_id);
    const targetMembershipId = readUuid(target.membership_id);
    const targetUserId = readUuid(target.user_id);
    const active = context.active_user_ids?.map(readUuid) ?? [];
    if (
      !active.includes(actor) ||
      !active.includes(targetUserId) ||
      new Set(active).size !== active.length ||
      (scope === 'LEAVE_MEMBER' && actor !== targetUserId)
    )
      throw new FinanceReadError('VALIDATION_FAILED');
    return {
      operationId,
      actor,
      tripId,
      targetMembershipId,
      targetUserId,
      scope: scope as LifecycleIntent['scope'],
      hash: input.request_hash!,
    };
  }
  private async lock(client: Client, id: string) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [id]);
  }
  private async find(client: Client, id: string) {
    return (
      await client.query<FundReceipt>('SELECT * FROM command_receipts WHERE operation_id=$1', [id])
    ).rows[0];
  }
  private verify(row: FundReceipt, input: LifecycleIntent) {
    if (row.actor_user_id !== input.actor) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    if (
      row.command_scope !== input.scope ||
      row.request_hash !== input.hash ||
      row.response?.version !== 1 ||
      row.response.tripId !== input.tripId ||
      row.response.lifecycleTarget?.membershipId !== input.targetMembershipId ||
      row.response.lifecycleTarget.userId !== input.targetUserId
    )
      throw new FinanceReadError('IDEMPOTENCY_CONFLICT');
  }
  private async save(
    client: Client,
    input: LifecycleIntent,
    status: FundReceipt['status'],
    response: StoredResult,
  ) {
    return (
      await client.query<FundReceipt>(
        `INSERT INTO command_receipts
         (operation_id,actor_user_id,command_scope,idempotency_key,request_hash,status,response,completed_at)
         VALUES($1::uuid,$2,$3,$1::text,$4,$5,$6::jsonb,clock_timestamp()) RETURNING *`,
        [input.operationId, input.actor, input.scope, input.hash, status, JSON.stringify(response)],
      )
    ).rows[0]!;
  }
  /** Everything that decides a leave/remove, read once for the command and for its preview. */
  private async facts(client: Client, fund: FundRow, targetUserId: string, write: boolean) {
    const lock = write ? 'FOR UPDATE' : '';
    const handovers = await client.query(
      `SELECT id FROM fund_holder_handovers WHERE fund_id=$1
       AND status IN ('NOMINATED','ACCEPTED')
       AND (old_holder_user_id=$2 OR new_holder_user_id=$2)`,
      [fund.id, targetUserId],
    );
    const closures = await client.query<{ id: string }>(
      `SELECT id FROM finance_closures
       WHERE fund_id=$1 AND status='PENDING_CONFIRMATIONS' ORDER BY id ${lock}`,
      [fund.id],
    );
    const contributions = (
      await client.query<ContributionRow>(
        `SELECT id,status,version,amount::text FROM contributions
         WHERE fund_id=$1 AND member_user_id=$2 ORDER BY id ${lock}`,
        [fund.id, targetUserId],
      )
    ).rows;
    const contributionIds = contributions.map((row) => row.id);
    const attempts = (
      await client.query<AttemptRow>(
        `SELECT id,contribution_id,status,needs_reconciliation FROM payment_attempts
         WHERE contribution_id=ANY($1::uuid[]) ORDER BY id ${lock}`,
        [contributionIds],
      )
    ).rows;
    const attemptIds = attempts.map((row) => row.id);
    const webhooks = (
      await client.query<WebhookRow>(
        `SELECT payment_attempt_id,processing_status FROM payment_webhook_receipts
         WHERE payment_attempt_id=ANY($1::uuid[]) ORDER BY id ${lock}`,
        [attemptIds],
      )
    ).rows;
    const originalLedgers = (
      await client.query<ContributionLedgerRow>(
        `SELECT id,contribution_id FROM fund_transactions
           WHERE fund_id=$1 AND contribution_id=ANY($2::uuid[])
             AND transaction_type='CONTRIBUTION'`,
        [fund.id, contributionIds],
      )
    ).rows;
    const ledgerContributionIds = new Set(originalLedgers.map((row) => row.contribution_id));
    const reversedLedgerIds = new Set(
      (
        await client.query<{ reversal_of_id: string }>(
          `SELECT reversal_of_id FROM fund_transactions
           WHERE fund_id=$1 AND reversal_of_id=ANY($2::uuid[])
             AND transaction_type='REVERSAL'`,
          [fund.id, originalLedgers.map((row) => row.id)],
        )
      ).rows.map((row) => row.reversal_of_id),
    );
    const refunds = (
      await client.query<RefundRow>(
        `SELECT status,reversal_requested_at FROM fund_refunds
         WHERE fund_id=$1 AND member_user_id=$2 ORDER BY id ${lock}`,
        [fund.id, targetUserId],
      )
    ).rows;
    // Money others sent to this person as a former Holder, or that they say they refunded: once they
    // are gone nobody can settle it with today's Holder. Every writer of these rows holds the Fund lock.
    const held =
      fund.holder_user_id === targetUserId
        ? 0
        : (
            await client.query<{ n: number }>(
              `SELECT (SELECT count(*) FROM contributions WHERE fund_id=$1 AND status='TRANSFER_REPORTED'
                 AND destination_snapshot->>'holder_user_id'=$2::text)::int +
               (SELECT count(*) FROM fund_refunds WHERE fund_id=$1 AND status='HOLDER_REPORTED'
                 AND holder_reported_by_user_id=$2::uuid)::int AS n`,
              [fund.id, targetUserId],
            )
          ).rows[0]!.n;
    const contributionById = new Map(contributions.map((row) => [row.id, row]));
    const openPayments = attempts.filter((attempt) => {
      const contribution = contributionById.get(attempt.contribution_id)!;
      return (
        attempt.needs_reconciliation ||
        ['CREATED', 'PENDING'].includes(attempt.status) ||
        (attempt.status === 'SUCCEEDED' &&
          (!['CONFIRMED', 'REVERSED'].includes(contribution.status) ||
            !ledgerContributionIds.has(contribution.id)))
      );
    });
    const openWebhooks = webhooks.filter((row) =>
      ['RECEIVED', 'NEEDS_REVIEW'].includes(row.processing_status),
    );
    const reported = contributions.filter((row) => row.status === 'TRANSFER_REPORTED');
    const openRefunds = refunds.filter(
      (row) =>
        ['PENDING', 'HOLDER_REPORTED'].includes(row.status) ||
        (row.status === 'CONFIRMED' && row.reversal_requested_at !== null),
    );
    const hasInconsistentLedger = contributions.some((row) => {
      const original = originalLedgers.find((ledger) => ledger.contribution_id === row.id);
      const hasReversal = Boolean(original && reversedLedgerIds.has(original.id));
      if (row.status === 'CONFIRMED') return !original || hasReversal;
      if (row.status === 'REVERSED') return !original || !hasReversal;
      return Boolean(original);
    });
    const plan = planMembershipLifecycle({
      fundStatus: fund.status,
      targetIsHolder: fund.holder_user_id === targetUserId,
      closurePending: Boolean(closures.rowCount),
      handoverPending: handovers.rows.length > 0,
      holdsUnsettledMoney: held > 0,
      hasTransferReported: reported.length > 0,
      hasBlockingPayment: openPayments.length + openWebhooks.length > 0,
      hasBlockingRefund: openRefunds.length > 0,
      hasInconsistentLedger,
      financeVersion: fund.finance_version,
      pendingContributionVersions: contributions
        .filter((row) => row.status === 'PENDING')
        .map((row) => row.version),
    });
    return {
      contributions,
      plan,
      counts: {
        UNSETTLED_HOLDER_MONEY: held,
        TRANSFER_REPORTED: reported.length,
        PAYMENTS_OPEN: Math.max(openPayments.length, openWebhooks.length),
        REFUNDS_OPEN: openRefunds.length,
      },
    };
  }
  /** What execute() would do now. No lock, no receipt: the command decides again when it runs. */
  async preview(
    request: FinanceV1.PreviewMemberLifecycleRequest,
  ): Promise<FinanceV1.PreviewMemberLifecycleResponse> {
    const tripId = readUuid(request.trip_id),
      userId = readUuid(request.user_id);
    return this.db.withTransaction(async (client) => {
      // One snapshot: a confirmation between two statements must not look like a broken ledger.
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const fund = (
        await client.query<FundRow>(
          'SELECT id,holder_user_id,status,finance_version FROM funds WHERE trip_id=$1',
          [tripId],
        )
      ).rows[0];
      if (!fund)
        return {
          blocked: false,
          blockers: [],
          waived_contribution_count: 0,
          waived_contribution_amount: '0',
        };
      const { contributions, plan, counts } = await this.facts(client, fund, userId, false);
      // Listed even while blocked: it is what leaving will waive once the blockers are cleared.
      const pending =
        fund.status === 'OPEN' ? contributions.filter((row) => row.status === 'PENDING') : [];
      return {
        blocked: plan.blocked,
        blockers: plan.blockers.map((kind) => ({
          kind,
          count: (counts as Partial<Record<string, number>>)[kind] ?? 1,
        })),
        waived_contribution_count: pending.length,
        waived_contribution_amount: pending
          .reduce((sum, row) => sum + BigInt(row.amount), 0n)
          .toString(),
      };
    });
  }
  async execute(
    request: FinanceV1.ExecuteTripOperationRequest,
    correlation: string,
  ): Promise<CommonV1.Receipt> {
    const input = this.parse(request, request.operation_type ?? '');
    return this.db.withTransaction(async (client) => {
      await this.lock(client, input.operationId);
      const saved = await this.find(client, input.operationId);
      if (saved) {
        this.verify(saved, input);
        return receiptView(saved);
      }
      const fund = (
        await client.query<FundRow>(
          'SELECT id,holder_user_id,status,finance_version FROM funds WHERE trip_id=$1 FOR UPDATE',
          [input.tripId],
        )
      ).rows[0];
      let blocked = false;
      if (fund) {
        const { contributions, plan } = await this.facts(client, fund, input.targetUserId, true);
        blocked = plan.blocked;
        if (plan.waivePending) {
          const pending = contributions.filter((row) => row.status === 'PENDING');
          const waived = (
            await client.query<{ id: string; version: number }>(
              `UPDATE contributions SET status='WAIVED',waived_reason='MEMBER_LEFT',
                 waived_at=clock_timestamp(),version=version+1,updated_at=clock_timestamp()
               WHERE id=ANY($1::uuid[]) AND fund_id=$2 AND status='PENDING'
               RETURNING id,version`,
              [pending.map((row) => row.id), fund.id],
            )
          ).rows;
          if (waived.length !== pending.length) throw new Error('Lifecycle contribution race');
          const advanced = await client.query(
            `UPDATE funds SET finance_version=$2,updated_at=clock_timestamp()
             WHERE id=$1 AND finance_version=$3`,
            [fund.id, plan.financeVersion, fund.finance_version],
          );
          if (advanced.rowCount !== 1) throw new Error('Lifecycle Fund version race');
          const previousVersions = new Map(pending.map((row) => [row.id, row.version]));
          for (const row of waived) {
            await client.query(
              `INSERT INTO finance_audit_logs
               (fund_id,actor_user_id,action,entity_type,entity_id,from_version,to_version,
                correlation_id,reason,details)
               VALUES($1,$2,$3,'Contribution',$4,$5,$6,$7,'MEMBER_LEFT',$8::jsonb)`,
              [
                fund.id,
                input.actor,
                input.scope,
                row.id,
                previousVersions.get(row.id),
                row.version,
                correlation,
                JSON.stringify({
                  operation_id: input.operationId,
                  membership_id: input.targetMembershipId,
                  finance_version: plan.financeVersion,
                }),
              ],
            );
            await client.query(
              `INSERT INTO outbox_events
               (event_id,event_type,schema_version,aggregate_id,aggregate_version,correlation_id,
                payload,aggregate_type,producer,operation_id,trip_id,actor_user_id)
               VALUES($1,'ContributionUpdated',1,$2,$3,$4,$5::jsonb,'Fund','Finance',$6,$7,$8)`,
              [
                randomUUID(),
                fund.id,
                plan.financeVersion,
                correlation,
                JSON.stringify({
                  fund_id: fund.id,
                  trip_id: input.tripId,
                  contribution_id: row.id,
                  status: 'WAIVED',
                  finance_version: plan.financeVersion,
                }),
                input.operationId,
                input.tripId,
                input.actor,
              ],
            );
          }
        }
      }
      const row = await this.save(client, input, blocked ? 'REJECTED' : 'COMMITTED', {
        version: 1,
        tripId: input.tripId,
        lifecycleTarget: {
          membershipId: input.targetMembershipId,
          userId: input.targetUserId,
        },
        ...(blocked ? { error: 'FINANCE_OBLIGATION_BLOCKED' as const } : {}),
      });
      return receiptView(row);
    });
  }
  async cancel(request: FinanceV1.CancelOperationIfNotCommittedRequest): Promise<CommonV1.Receipt> {
    const input = this.parse(request, request.command_scope ?? '');
    return this.db.withTransaction(async (client) => {
      await this.lock(client, input.operationId);
      const saved = await this.find(client, input.operationId);
      if (saved) {
        this.verify(saved, input);
        return receiptView(saved);
      }
      return receiptView(
        await this.save(client, input, 'CANCELLED', {
          version: 1,
          tripId: input.tripId,
          lifecycleTarget: {
            membershipId: input.targetMembershipId,
            userId: input.targetUserId,
          },
          error: 'STATE_CONFLICT',
        }),
      );
    });
  }
}
