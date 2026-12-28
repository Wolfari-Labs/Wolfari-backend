import { Injectable, Logger, type OnModuleInit, type OnApplicationShutdown } from '@nestjs/common';
import { CommonV1, TripV1 } from '@wolfari/contracts/grpc';
import { MembershipRepository } from '../membership/membership.repository';
import { states, retryDelays } from '../membership/membership.domain';
import { fail, lockOperation, uuid, type QueryClient } from '../trip-common';
import type { DatabaseProvider } from '@wolfari/database';
import { protobufTimestamp } from '../grpc-common';
import { LifecycleFinanceClient } from './lifecycle-finance.client';

const FUND_COMMANDS = [
  'REPORT_TRANSFER',
  'CONFIRM_RECEIVED',
  'REJECT_TRANSFER',
  'REVERSE_CONTRIBUTION',
  'CREATE_EXPENSE',
  'UPDATE_EXPENSE',
  'DELETE_EXPENSE',
  'SUBMIT_EXPENSE',
  'WITHDRAW_EXPENSE',
  'CONFIRM_EXPENSE',
  'REJECT_EXPENSE',
  'REVERSE_EXPENSE',
  'CREATE_FINANCIAL_NOTE',
  'UPDATE_FINANCIAL_NOTE',
  'DELETE_FINANCIAL_NOTE',
  'CREATE_REFUND',
  'REPORT_REFUND_PAID',
  'CONFIRM_REFUND_RECEIVED',
  'CONFIRM_REFUND_NONRECEIPT',
  'CANCEL_REFUND',
  'REQUEST_REFUND_REVERSAL',
  'CONSENT_REFUND_REVERSAL',
  'CANCEL_REFUND_REVERSAL',
  'REVERSE_REFUND',
  'ASSIGN_REFUND_VERIFIER',
  'CREATE_HOLDER_HANDOVER',
  'ACCEPT_HOLDER_HANDOVER',
  'REFRESH_HOLDER_HANDOVER',
  'CONFIRM_HOLDER_HANDOVER',
  'CANCEL_HOLDER_HANDOVER',
  'DISPUTE_HOLDER_HANDOVER',
  'CREATE_CLOSURE',
  'CONFIRM_CLOSURE',
  'CANCEL_CLOSURE',
  'REMIND_CLOSURE',
  'CREATE_PAYMENT_ATTEMPT',
  'RECONCILE_PAYMENT_ATTEMPT',
  'RESOLVE_PAYMENT_EXCEPTION',
  'UPDATE_CONTRIBUTION_REQUEST',
  'UPDATE_CONTRIBUTION_AMOUNT',
  'WAIVE_CONTRIBUTION',
  'CANCEL_CONTRIBUTION',
  'REISSUE_CONTRIBUTION',
  'CREATE_CONTRIBUTION_REQUEST',
  'ENABLE_FUND',
  'CONFIRM_PAYMENT_DESTINATION',
  'UPDATE_FUND_BUDGET',
  'CREATE_PAYMENT_DESTINATION',
  'UPDATE_PAYMENT_DESTINATION',
];
export const isFundCommand = (value: string) => FUND_COMMANDS.includes(value);
type Intent = {
  version: 1;
  correlation: string;
  context: CommonV1.AuthorizationContext;
  ownerUserId: string;
  closureLockId?: string;
};
export type FundOperationRow = {
  operation_id: string;
  trip_id: string;
  actor_user_id: string;
  operation_type: string;
  request_hash: string;
  state: keyof typeof states;
  command_payload: Intent;
  outcome: CommonV1.OperationOutcome | null;
  retry_count: number;
  next_retry_at: Date | null;
};
const terminal = (row: FundOperationRow) => ['SUCCEEDED', 'FAILED'].includes(row.state);
export function fundOperationView(row: FundOperationRow): CommonV1.Operation {
  if (!isFundCommand(row.operation_type) || !(row.state in states))
    throw new Error('Invalid operation');
  return {
    operation_id: row.operation_id,
    trip_id: row.trip_id,
    state: states[row.state],
    outcome: row.outcome
      ? {
          status: row.outcome.status,
          blocking_ids: [],
          error_code: row.outcome.error_code,
        }
      : undefined,
    error_code: row.outcome?.error_code,
    next_retry_at: row.next_retry_at
      ? protobufTimestamp(row.next_retry_at.toISOString())
      : undefined,
  };
}
function outcome(value: CommonV1.OperationOutcome | undefined): CommonV1.OperationOutcome {
  const effect = value?.closure_effect;
  const effectKeys = effect
    ? [effect.set_closure_lock_id, effect.release_closure_lock_id].filter(Boolean)
    : [];
  if (
    !value ||
    ![1, 2, 3].includes(value.status ?? 0) ||
    effectKeys.length > 1 ||
    (effectKeys.length === 1 &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[4][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        effectKeys[0]!,
      )) ||
    (value.blocking_ids?.length ?? 0) > 0 ||
    (value.error_code && !['STATE_CONFLICT', 'VERSION_CONFLICT'].includes(value.error_code)) ||
    (value.status === 1 && value.error_code)
  )
    return fail('VALIDATION_FAILED', 400);
  return {
    status: value.status,
    blocking_ids: [],
    error_code: value.status === 1 ? undefined : (value.error_code ?? 'STATE_CONFLICT'),
    closure_effect: effectKeys.length ? effect : undefined,
  };
}
const sameClosureEffect = (
  left: CommonV1.ClosureEffect | undefined,
  right: CommonV1.ClosureEffect | undefined,
) =>
  (left?.set_closure_lock_id ?? undefined) === (right?.set_closure_lock_id ?? undefined) &&
  (left?.release_closure_lock_id ?? undefined) === (right?.release_closure_lock_id ?? undefined);
const sameOutcome = (left: CommonV1.OperationOutcome, right: CommonV1.OperationOutcome) =>
  left.status === right.status &&
  left.error_code === right.error_code &&
  sameClosureEffect(left.closure_effect, right.closure_effect);

/** Finance-origin commands only. Never calls the membership departure finalizer. */
@Injectable()
export class FinanceOperationService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('FinanceOperationRecovery');
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  constructor(
    private readonly repo: MembershipRepository,
    private readonly finance: LifecycleFinanceClient,
  ) {}
  private async row(client: Pick<DatabaseProvider, 'query'>, id: string) {
    return (
      await client.query<FundOperationRow>('SELECT * FROM trip_operations WHERE operation_id=$1', [
        id,
      ])
    ).rows[0];
  }
  async begin(
    input: TripV1.BeginFinanceOperationRequest,
    correlation: string,
  ): Promise<TripV1.BeginFinanceOperationResponse> {
    const id = uuid(input.operation_id),
      tripId = uuid(input.trip_id),
      actor = uuid(input.actor?.actor_user_id);
    if (
      input.actor?.system_actor !== undefined ||
      !isFundCommand(input.command ?? '') ||
      !/^[a-f0-9]{64}$/.test(input.request_hash ?? '') ||
      (input.expected_context_revision !== undefined &&
        (!Number.isInteger(input.expected_context_revision) || input.expected_context_revision < 1))
    )
      return fail('VALIDATION_FAILED', 400);
    return this.repo.db.withTransaction(async (client) => {
      await lockOperation(client, id);
      const saved = await this.row(client, id);
      if (saved) {
        if (saved.actor_user_id !== actor) return fail('RESOURCE_NOT_FOUND', 404);
        if (
          saved.trip_id !== tripId ||
          saved.operation_type !== input.command ||
          saved.request_hash !== input.request_hash ||
          saved.command_payload?.version !== 1
        )
          return fail('IDEMPOTENCY_CONFLICT', 409);
        // Historical authorization is valid ONLY for finishing this exact intent.
        // Finance serializes execute/cancel and rechecks read permission on replay.
        return {
          context: saved.command_payload.context,
          active_user_ids: saved.command_payload.context.active_user_ids,
          owner_user_id: saved.command_payload.ownerUserId,
          closure_lock_id: saved.command_payload.closureLockId,
        };
      }
      const { trip, members } = await this.repo.lockTrip(client, tripId);
      this.repo.actor(
        members,
        actor,
        ![
          'CONFIRM_PAYMENT_DESTINATION',
          'REPORT_TRANSFER',
          'CONFIRM_RECEIVED',
          'REJECT_TRANSFER',
          'REVERSE_CONTRIBUTION',
          'CREATE_EXPENSE',
          'UPDATE_EXPENSE',
          'DELETE_EXPENSE',
          'SUBMIT_EXPENSE',
          'WITHDRAW_EXPENSE',
          'CONFIRM_EXPENSE',
          'REJECT_EXPENSE',
          'REVERSE_EXPENSE',
          'CREATE_FINANCIAL_NOTE',
          'UPDATE_FINANCIAL_NOTE',
          'DELETE_FINANCIAL_NOTE',
          // Finance decides: normally the Owner, the Holder for money a former Holder kept.
          'CANCEL_REFUND',
          'REPORT_REFUND_PAID',
          'CONFIRM_REFUND_RECEIVED',
          'CONFIRM_REFUND_NONRECEIPT',
          'REQUEST_REFUND_REVERSAL',
          'CONSENT_REFUND_REVERSAL',
          'CANCEL_REFUND_REVERSAL',
          'REVERSE_REFUND',
          'ACCEPT_HOLDER_HANDOVER',
          'REFRESH_HOLDER_HANDOVER',
          'CONFIRM_HOLDER_HANDOVER',
          'CANCEL_HOLDER_HANDOVER',
          'DISPUTE_HOLDER_HANDOVER',
          'CONFIRM_CLOSURE',
          'CREATE_PAYMENT_ATTEMPT',
          'RECONCILE_PAYMENT_ATTEMPT',
          'RESOLVE_PAYMENT_EXCEPTION',
        ].includes(input.command!),
      );
      const closingCommand = ['CONFIRM_CLOSURE', 'CANCEL_CLOSURE', 'REMIND_CLOSURE'].includes(
        input.command!,
      );
      // Finance forwards these reasons to the client: FINANCE_CONFLICT_REASONS must list them.
      if (trip.archived_at) return fail('STATE_CONFLICT', 409, { reason: 'TRIP_ARCHIVED' });
      if (closingCommand && !trip.closure_lock_id) return fail('STATE_CONFLICT', 409);
      if (!closingCommand && trip.closure_lock_id)
        return fail('STATE_CONFLICT', 409, { reason: 'CLOSURE_PENDING' });
      if (
        input.expected_context_revision !== undefined &&
        input.expected_context_revision !== trip.membership_revision
      )
        return fail('VERSION_CONFLICT', 409);
      const unfinished = (
        await client.query<{ state: string }>(
          "SELECT state FROM trip_operations WHERE trip_id=$1 AND state IN ('PROCESSING','PENDING_RECOVERY','NEEDS_REVIEW')",
          [tripId],
        )
      ).rows;
      if (unfinished.length)
        return fail('STATE_CONFLICT', 409, {
          reason: unfinished.some((row) => row.state === 'NEEDS_REVIEW')
            ? 'OPERATION_NEEDS_REVIEW'
            : 'OPERATION_IN_PROGRESS',
        });
      const active = members.filter((m) => m.left_at === null);
      const owners = active.filter((m) => m.role === 'OWNER');
      if (owners.length !== 1) return fail('STATE_CONFLICT', 409);
      const context: CommonV1.AuthorizationContext = {
        actor: { actor_user_id: actor },
        trip_id: tripId,
        context_revision: trip.membership_revision,
        active_user_ids: active.map((m) => m.user_id),
        command_scope: input.command,
      };
      const intent: Intent = {
        version: 1,
        correlation: uuid(correlation),
        context,
        ownerUserId: owners[0]!.user_id,
        closureLockId: trip.closure_lock_id ?? undefined,
      };
      await client.query(
        `INSERT INTO trip_operations
        (operation_id,trip_id,operation_type,actor_user_id,request_hash,state,context_revision,command_payload,started_at,next_retry_at)
        VALUES($1,$2,$3,$4,$5,'PROCESSING',$6,$7::jsonb,clock_timestamp(),clock_timestamp()+interval '10 seconds')`,
        [
          id,
          tripId,
          input.command,
          actor,
          input.request_hash,
          trip.membership_revision,
          JSON.stringify(intent),
        ],
      );
      return {
        context,
        active_user_ids: context.active_user_ids,
        owner_user_id: intent.ownerUserId,
        closure_lock_id: intent.closureLockId,
      };
    });
  }
  async complete(input: TripV1.CompleteOperationRequest): Promise<CommonV1.Operation> {
    const id = uuid(input.operation_id),
      actor = uuid(input.actor?.actor_user_id);
    if (input.actor?.system_actor !== undefined || !/^[a-f0-9]{64}$/.test(input.request_hash ?? ''))
      return fail('VALIDATION_FAILED', 400);
    const result = outcome(input.finance_outcome);
    return this.repo.db.withTransaction(async (client) => {
      await lockOperation(client, id);
      const row = await this.row(client, id);
      if (!row || row.actor_user_id !== actor || !isFundCommand(row.operation_type))
        return fail('RESOURCE_NOT_FOUND', 404);
      if (row.request_hash !== input.request_hash) return fail('IDEMPOTENCY_CONFLICT', 409);
      if (!sameClosureEffect(input.closure_effect, result.closure_effect))
        return fail('VALIDATION_FAILED', 400);
      if (terminal(row)) {
        if (!sameOutcome(outcome(row.outcome ?? undefined), result))
          return fail('STATE_CONFLICT', 409);
        return fundOperationView(row);
      }
      const { trip } = await this.repo.lockTrip(client, row.trip_id);
      const effect = result.closure_effect;
      if (result.status === 1) {
        if (row.operation_type === 'CREATE_CLOSURE') {
          if (!effect?.set_closure_lock_id || trip.closure_lock_id)
            return fail('STATE_CONFLICT', 409);
          await client.query('UPDATE trips SET closure_lock_id=$2 WHERE id=$1', [
            row.trip_id,
            effect.set_closure_lock_id,
          ]);
        } else if (row.operation_type === 'CANCEL_CLOSURE') {
          if (
            !effect?.release_closure_lock_id ||
            trip.closure_lock_id !== effect.release_closure_lock_id
          )
            return fail('STATE_CONFLICT', 409);
          await client.query('UPDATE trips SET closure_lock_id=NULL WHERE id=$1', [row.trip_id]);
        } else if (row.operation_type === 'CONFIRM_CLOSURE') {
          if (effect?.release_closure_lock_id) {
            if (trip.closure_lock_id !== effect.release_closure_lock_id)
              return fail('STATE_CONFLICT', 409);
            await client.query('UPDATE trips SET closure_lock_id=NULL WHERE id=$1', [row.trip_id]);
          } else if (effect?.set_closure_lock_id || !trip.closure_lock_id) {
            return fail('STATE_CONFLICT', 409);
          }
        } else if (row.operation_type === 'REMIND_CLOSURE') {
          if (effect || !trip.closure_lock_id) return fail('STATE_CONFLICT', 409);
        } else if (effect) return fail('VALIDATION_FAILED', 400);
      } else if (effect) return fail('VALIDATION_FAILED', 400);
      const updated = (
        await client.query<FundOperationRow>(
          `UPDATE trip_operations SET state=$2,
        outcome=$3::jsonb,completed_at=clock_timestamp(),updated_at=clock_timestamp(),next_retry_at=NULL
        WHERE operation_id=$1 RETURNING *`,
          [id, result.status === 1 ? 'SUCCEEDED' : 'FAILED', JSON.stringify(result)],
        )
      ).rows[0]!;
      return fundOperationView(updated);
    });
  }
  async getOperation(id: unknown, actor: unknown): Promise<CommonV1.Operation | undefined> {
    const row = await this.row(this.repo.db, uuid(id));
    if (!row || !isFundCommand(row.operation_type)) return undefined;
    if (row.actor_user_id !== uuid(actor)) return fail('RESOURCE_NOT_FOUND', 404);
    return fundOperationView(row);
  }
  onModuleInit() {
    this.timer = setInterval(() => {
      this.running ??= this.recoverDue()
        .catch(() => {
          this.logger.warn('FINANCE_RECOVERY_UNAVAILABLE');
        })
        .finally(() => {
          this.running = undefined;
        });
    }, 1000);
    this.timer.unref();
  }
  /**
   * Operators only. Scheduling a retry never releases a guard or changes a receipt.
   * `record` runs in the same transaction, so a retry without its log entry cannot happen.
   */
  async retryNeedsReview(
    operationId: string,
    execute: boolean,
    record?: (client: QueryClient, tripId: string) => Promise<unknown>,
  ) {
    const id = uuid(operationId);
    return this.repo.db.withTransaction(async (client) => {
      await lockOperation(client, id);
      const row = await this.row(client, id);
      if (!row || !isFundCommand(row.operation_type)) return fail('RESOURCE_NOT_FOUND', 404);
      if (!execute) return fundOperationView(row);
      if (row.state !== 'NEEDS_REVIEW') return fail('STATE_CONFLICT', 409);
      await this.repo.lockTrip(client, row.trip_id);
      await record?.(client, row.trip_id);
      return fundOperationView(
        (
          await client.query<FundOperationRow>(
            `UPDATE trip_operations
        SET state='PENDING_RECOVERY',retry_count=0,next_retry_at=clock_timestamp(),updated_at=clock_timestamp()
        WHERE operation_id=$1 RETURNING *`,
            [id],
          )
        ).rows[0]!,
      );
    });
  }
  async onApplicationShutdown() {
    clearInterval(this.timer);
    await this.running;
  }
  async recoverDue() {
    const candidates = (
      await this.repo.db.query<{ operation_id: string }>(`SELECT operation_id FROM trip_operations
      WHERE operation_type IN ('ENABLE_FUND','CONFIRM_PAYMENT_DESTINATION',
        'UPDATE_FUND_BUDGET','CREATE_PAYMENT_DESTINATION','UPDATE_PAYMENT_DESTINATION','CREATE_CONTRIBUTION_REQUEST',
        'UPDATE_CONTRIBUTION_REQUEST','UPDATE_CONTRIBUTION_AMOUNT','WAIVE_CONTRIBUTION','CANCEL_CONTRIBUTION','REISSUE_CONTRIBUTION',
        'REPORT_TRANSFER','CONFIRM_RECEIVED','REJECT_TRANSFER','REVERSE_CONTRIBUTION',
        'CREATE_EXPENSE','UPDATE_EXPENSE','DELETE_EXPENSE','SUBMIT_EXPENSE','WITHDRAW_EXPENSE',
        'CONFIRM_EXPENSE','REJECT_EXPENSE','REVERSE_EXPENSE',
        'CREATE_FINANCIAL_NOTE','UPDATE_FINANCIAL_NOTE','DELETE_FINANCIAL_NOTE',
        'CREATE_REFUND','REPORT_REFUND_PAID','CONFIRM_REFUND_RECEIVED','CONFIRM_REFUND_NONRECEIPT',
        'CANCEL_REFUND','REQUEST_REFUND_REVERSAL','CONSENT_REFUND_REVERSAL','CANCEL_REFUND_REVERSAL','REVERSE_REFUND',
        'ASSIGN_REFUND_VERIFIER','CREATE_HOLDER_HANDOVER','ACCEPT_HOLDER_HANDOVER',
        'REFRESH_HOLDER_HANDOVER','CONFIRM_HOLDER_HANDOVER','CANCEL_HOLDER_HANDOVER',
        'DISPUTE_HOLDER_HANDOVER',
        'CREATE_CLOSURE','CONFIRM_CLOSURE','CANCEL_CLOSURE','REMIND_CLOSURE',
        'CREATE_PAYMENT_ATTEMPT','RECONCILE_PAYMENT_ATTEMPT','RESOLVE_PAYMENT_EXCEPTION')
      AND state IN ('PROCESSING','PENDING_RECOVERY') AND next_retry_at<=clock_timestamp()
      ORDER BY next_retry_at,operation_id LIMIT 20`)
    ).rows;
    for (const candidate of candidates) {
      const row = await this.repo.db.withTransaction(async (client) => {
        const locked = (
          await client.query<{ locked: boolean }>(
            'SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS locked',
            [candidate.operation_id],
          )
        ).rows[0]?.locked;
        if (!locked) return undefined;
        const saved = await this.row(client, candidate.operation_id);
        if (!saved || terminal(saved) || !isFundCommand(saved.operation_type)) return undefined;
        // A short claim; RPC is always after commit. Duplicate workers remain safe via terminal receipts.
        if (saved.retry_count >= retryDelays.length) {
          await client.query(
            "UPDATE trip_operations SET state='NEEDS_REVIEW',next_retry_at=NULL,updated_at=clock_timestamp() WHERE operation_id=$1 AND next_retry_at<=clock_timestamp()",
            [saved.operation_id],
          );
          return undefined;
        }
        return (
          await client.query<FundOperationRow>(
            `UPDATE trip_operations SET retry_count=retry_count+1,
          state='PENDING_RECOVERY',next_retry_at=date_trunc('milliseconds',clock_timestamp())+interval '15 seconds',updated_at=clock_timestamp()
          WHERE operation_id=$1 AND state IN ('PROCESSING','PENDING_RECOVERY') AND next_retry_at<=clock_timestamp() RETURNING *`,
            [saved.operation_id],
          )
        ).rows[0];
      });
      if (!row) continue;
      try {
        const receipt = await this.finance.recoverOperation(
          row.operation_id,
          row.request_hash,
          row.operation_type,
          row.command_payload.context,
          row.command_payload.correlation,
          Date.now() + 6000,
        );
        if (
          receipt.operation_id !== row.operation_id ||
          receipt.request_hash !== row.request_hash ||
          !receipt.completed_at
        )
          throw new Error('Invalid Finance receipt');
        await this.complete({
          operation_id: row.operation_id,
          actor: { actor_user_id: row.actor_user_id },
          request_hash: row.request_hash,
          finance_outcome: receipt.outcome,
          closure_effect: receipt.outcome?.closure_effect,
        });
      } catch {
        await this.repo.db.query(
          `UPDATE trip_operations SET state=$2::varchar,next_retry_at=CASE WHEN $2::varchar='NEEDS_REVIEW' THEN NULL
          ELSE clock_timestamp()+($3::int * interval '1 second') END,updated_at=clock_timestamp()
          WHERE operation_id=$1 AND state IN ('PROCESSING','PENDING_RECOVERY') AND retry_count=$4 AND next_retry_at=$5`,
          [
            row.operation_id,
            row.retry_count >= retryDelays.length ? 'NEEDS_REVIEW' : 'PENDING_RECOVERY',
            retryDelays[row.retry_count] ?? 900,
            row.retry_count,
            row.next_retry_at,
          ],
        );
      }
    }
  }
}
