import { Injectable } from '@nestjs/common';
import {
  ADMIN_EVENT_REPLAYED,
  ADMIN_SUPPORT_VIEWED,
  AdminError,
  AdminOutbox,
  adminAction,
  adminCursor,
  adminErrorCode,
  adminId,
  adminInstant,
  adminPage,
  adminPageOf,
  adminReason,
  currentCorrelationId,
} from '@wolfari/common';
import { DatabaseProvider } from '@wolfari/database';
import { randomUUID } from 'node:crypto';

const TRANSACTIONS = 50;
const PAYMENT_STATES = ['UNCLAIMED', 'WAITING_HOLDER'];
/** Older unclaimed money stays in the list but no longer raises the alarm: nothing closes it. */
const UNCLAIMED_DAYS = 30;
/**
 * Money that arrived and was not credited. WAITING_HOLDER: the fund's holder settles it in the
 * app. UNCLAIMED: nobody in the app can, because no fund is known, the reference names no
 * contribution, or the fund is closed. Transfers without any Wolfari reference are the account
 * owner's private business and are left out. An amount is shown only when no fund is known; with a
 * fund it needs a support view.
 */
const PAYMENTS = `(
  SELECT p.id,p.source,p.provider,p.reason,p.reference,p.received_at,f.trip_id,f.holder_user_id,
    CASE WHEN f.id IS NULL THEN p.amount::text END AS amount,
    CASE WHEN f.id IS NULL OR f.status='CLOSED' OR p.reason='UNKNOWN_REFERENCE'
      THEN 'UNCLAIMED' ELSE 'WAITING_HOLDER' END AS state
  FROM (
    SELECT id,'BANK' AS source,provider,review_reason AS reason,reference_code AS reference,
      received_at,amount,fund_id
    FROM bank_transfer_receipts WHERE transfer_type='IN' AND (processing_status='NEEDS_REVIEW'
      OR (processing_status='UNMATCHED' AND review_reason='UNKNOWN_REFERENCE'))
    UNION ALL
    SELECT w.id,'GATEWAY',w.provider,w.review_reason,
      COALESCE(w.payload->>'reference',w.payload->>'transaction_id',w.payload->>'order_code'),
      w.received_at,w.received_amount,c.fund_id
    FROM payment_webhook_receipts w LEFT JOIN payment_attempts a ON a.id=w.payment_attempt_id
      LEFT JOIN contributions c ON c.id=a.contribution_id
    WHERE w.processing_status='NEEDS_REVIEW' AND w.signature_valid AND w.reviewed_at IS NULL
  ) p LEFT JOIN funds f ON f.id=p.fund_id
) payments`;
/** The last four characters, enough to compare with what a user reads out. */
const masked = (value: string | null) => (value ? `••••${value.slice(-4)}` : null);

/** Read-only view of funds for operators. Money is a decimal string, as in the public API. */
@Injectable()
export class FinanceAdminService {
  private readonly outbox: AdminOutbox;
  constructor(private readonly db: DatabaseProvider) {
    this.outbox = new AdminOutbox(db);
  }

  async queue() {
    const [events, payments] = await Promise.all([
      this.outbox.queue(),
      this.db.query<{ unclaimed: number; waiting_holder: number }>(
        `SELECT count(*) FILTER(WHERE state='UNCLAIMED'
            AND received_at>now()-interval '${UNCLAIMED_DAYS} days')::int AS unclaimed,
          count(*) FILTER(WHERE state='WAITING_HOLDER')::int AS waiting_holder FROM ${PAYMENTS}`,
      ),
    ]);
    return { events, payments: payments.rows[0]! };
  }

  /** Read only: money is settled by the holder, or outside Wolfari with the bank or gateway. */
  async payments(input: { state?: string; limit?: string; cursor?: string }) {
    const page = adminPage(input.limit, input.cursor);
    const state = input.state ?? 'UNCLAIMED';
    if (!PAYMENT_STATES.includes(state)) throw new AdminError('VALIDATION_FAILED', 400);
    const { rows } = await this.db.query<{
      id: string;
      source: string;
      provider: string;
      state: string;
      reason: string | null;
      reference: string | null;
      amount: string | null;
      trip_id: string | null;
      holder_user_id: string | null;
      received_at: Date;
      cursor_at: string;
    }>(
      `SELECT *,(received_at AT TIME ZONE 'UTC')::text AS cursor_at FROM ${PAYMENTS}
       WHERE state=$1
         AND ($2::text IS NULL OR (received_at,id)<(($2::timestamp AT TIME ZONE 'UTC'),$3::uuid))
       ORDER BY received_at DESC,id DESC LIMIT $4`,
      [state, page.at, page.id, page.limit + 1],
    );
    return adminPageOf(rows, page.limit, (row) => ({
      id: row.id,
      source: row.source,
      provider: row.provider,
      state: row.state,
      reason: adminErrorCode(row.reason),
      reference: row.reference,
      amount: row.amount,
      trip_id: row.trip_id,
      holder_user_id: row.holder_user_id,
      received_at: row.received_at.toISOString(),
    }));
  }

  events(input: { status?: string; limit?: string; cursor?: string }) {
    return this.outbox.list(input);
  }

  replay(actor: string, id: string, reason: unknown) {
    return this.outbox.replay(id, reason, async (client, event, text) => {
      const { rows } = await client.query(
        `INSERT INTO finance_audit_logs(fund_id,actor_user_id,action,entity_type,entity_id,reason,correlation_id,details)
         SELECT id,$2,$3,'EVENT',$4,$5,$6,$7 FROM funds WHERE trip_id=$1 RETURNING id`,
        [
          event.trip_id,
          actor,
          ADMIN_EVENT_REPLAYED,
          event.event_id,
          text,
          currentCorrelationId() ?? randomUUID(),
          JSON.stringify({ name: event.event_type }),
        ],
      );
      // Without a fund there is nowhere to log it, so it is not replayed.
      if (rows.length !== 1) throw new AdminError('STATE_CONFLICT', 409);
    });
  }

  /** Funds that would be left with a locked holder. */
  async heldFunds(rawUserId: string) {
    const { rows } = await this.db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM funds WHERE holder_user_id=$1 AND status<>'CLOSED'",
      [adminId(rawUserId)],
    );
    return rows[0]!.n;
  }

  /** Whether a trip has a fund, and its state. Amounts need a support view. */
  async fundState(rawTripId: string) {
    const { rows } = await this.db.query<{ status: string }>(
      'SELECT status FROM funds WHERE trip_id=$1',
      [adminId(rawTripId)],
    );
    return { status: rows[0]?.status ?? null };
  }

  /**
   * One fund for one support case. The audit row commits with the reads, so there is no answer
   * without it. Account names, phone numbers, notes, receipts and provider payloads stay out.
   */
  async supportView(actor: string, rawTripId: string, rawReason: unknown) {
    const tripId = adminId(rawTripId);
    const reason = adminReason(rawReason);
    return this.db.withTransaction(async (client) => {
      const funds = await client.query<{
        id: string;
        status: string;
        holder_user_id: string;
        budget_amount: string | null;
        current_balance: string;
        created_at: Date;
        closed_at: Date | null;
      }>(
        `SELECT id,status,holder_user_id,budget_amount::text,current_balance::text,created_at,closed_at
         FROM funds WHERE trip_id=$1`,
        [tripId],
      );
      const fund = funds.rows[0];
      if (!fund) throw new AdminError('RESOURCE_NOT_FOUND', 404);
      await client.query(
        `INSERT INTO finance_audit_logs(fund_id,actor_user_id,action,entity_type,entity_id,reason,details,correlation_id)
         VALUES($1,$2,$3,'Fund',$1,$4,'{"scope":"FINANCE"}',$5)`,
        [fund.id, actor, ADMIN_SUPPORT_VIEWED, reason, currentCorrelationId() ?? randomUUID()],
      );
      const destinations = await client.query<{
        destination_type: string;
        bank_code: string | null;
        account: string | null;
        is_default: boolean;
        active: boolean;
        confirmed: boolean;
      }>(
        `SELECT destination_type,bank_code,COALESCE(account_number,momo_phone) AS account,is_default,active,
          confirmed_by_holder_at IS NOT NULL AS confirmed
         FROM payment_destinations WHERE fund_id=$1 ORDER BY active DESC,is_default DESC,created_at DESC LIMIT 20`,
        [fund.id],
      );
      const contributions = await client.query<{ status: string; count: number; amount: string }>(
        `SELECT status,count(*)::int AS count,sum(amount)::text AS amount FROM contributions
         WHERE fund_id=$1 GROUP BY status ORDER BY status`,
        [fund.id],
      );
      const transactions = await client.query<{
        id: string;
        direction: string;
        transaction_type: string;
        amount: string;
        balance_after: string;
        actor_user_id: string | null;
        created_at: Date;
      }>(
        `SELECT id,direction,transaction_type,amount::text,balance_after::text,actor_user_id,created_at
         FROM fund_transactions WHERE fund_id=$1 ORDER BY sequence DESC LIMIT ${TRANSACTIONS + 1}`,
        [fund.id],
      );
      return {
        fund: {
          status: fund.status,
          holder_user_id: fund.holder_user_id,
          budget_amount: fund.budget_amount,
          current_balance: fund.current_balance,
          created_at: fund.created_at.toISOString(),
          closed_at: fund.closed_at?.toISOString() ?? null,
        },
        destinations: destinations.rows.map(({ account, ...row }) => ({
          ...row,
          account_masked: masked(account),
        })),
        contributions: contributions.rows,
        transactions: transactions.rows.slice(0, TRANSACTIONS).map((row) => ({
          ...row,
          direction: row.direction.trim(),
          created_at: row.created_at.toISOString(),
        })),
        truncated: transactions.rows.length > TRANSACTIONS,
      };
    });
  }

  async audit(input: {
    action?: string;
    actor_user_id?: string;
    target_id?: string;
    from?: string;
    to?: string;
    limit?: string;
    cursor?: string;
  }) {
    const page = adminPage(input.limit, input.cursor);
    const { rows } = await this.db.query<{
      id: string;
      trip_id: string;
      action: string;
      detail: string | null;
      actor_user_id: string;
      reason: string;
      correlation_id: string;
      occurred_at: Date;
      cursor_at: string;
    }>(
      `SELECT a.id,f.trip_id,a.action,a.details->>'name' AS detail,a.actor_user_id,a.reason,a.correlation_id,a.occurred_at,
        (a.occurred_at AT TIME ZONE 'UTC')::text AS cursor_at
       FROM finance_audit_logs a JOIN funds f ON f.id=a.fund_id
       WHERE a.action IN ('${ADMIN_SUPPORT_VIEWED}','${ADMIN_EVENT_REPLAYED}') AND ($1::uuid IS NULL OR a.actor_user_id=$1)
         AND ($2::uuid IS NULL OR f.trip_id=$2)
         AND ($3::timestamptz IS NULL OR a.occurred_at>=$3) AND ($4::timestamptz IS NULL OR a.occurred_at<$4)
         AND ($5::text IS NULL OR (a.occurred_at,a.id)<(($5::timestamp AT TIME ZONE 'UTC'),$6::uuid))
         AND ($8::text IS NULL OR a.action=$8)
       ORDER BY a.occurred_at DESC,a.id DESC LIMIT $7`,
      [
        input.actor_user_id === undefined ? null : adminId(input.actor_user_id, 'filter'),
        input.target_id === undefined ? null : adminId(input.target_id, 'filter'),
        adminInstant(input.from),
        adminInstant(input.to),
        page.at,
        page.id,
        page.limit + 1,
        adminAction(input.action),
      ],
    );
    return adminPageOf(rows, page.limit, (row) => ({
      id: row.id,
      cursor: adminCursor(row),
      action: row.action,
      detail: row.detail,
      // Finance does not keep trip names.
      target: { type: 'TRIP', id: row.trip_id, name: null },
      actor: { type: 'USER', id: row.actor_user_id, name: null },
      reason: row.reason,
      correlation_id: row.correlation_id,
      occurred_at: row.occurred_at.toISOString(),
    }));
  }
}
