import { AdminError, adminId, adminPage, adminPageOf, adminReason } from './admin-internal';

interface Client {
  query<T extends object>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
interface Database extends Client {
  withTransaction<T>(work: (client: Client) => Promise<T>): Promise<T>;
}
export interface AdminEvent {
  event_id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  trip_id: string | null;
}
type EventRow = AdminEvent & {
  id: string;
  status: string;
  attempt_count: number;
  last_error: string | null;
  created_at: Date;
  next_attempt_at: Date;
  cursor_at: string;
};
/** A stored error is shown only when it is a code; free text could hold personal data. */
export const adminErrorCode = (value: string | null) =>
  value === null ? null : /^[A-Z][A-Z0-9_]{1,79}$/.test(value) ? value : 'OTHER';

/**
 * Unpublished events of one service, for the operator console. The outbox tables have the same
 * columns everywhere. Payloads never leave the service.
 */
export class AdminOutbox {
  constructor(private readonly db: Database) {}

  async queue() {
    const { rows } = await this.db.query<{ pending: number; failed: number; oldest: Date | null }>(
      `SELECT count(*) FILTER(WHERE status='PENDING')::int AS pending,
        count(*) FILTER(WHERE status='FAILED')::int AS failed,
        min(created_at) FILTER(WHERE status='PENDING') AS oldest
       FROM outbox_events WHERE status<>'PUBLISHED'`,
    );
    const row = rows[0]!;
    return {
      pending: row.pending,
      failed: row.failed,
      oldest_pending_at: row.oldest?.toISOString() ?? null,
    };
  }

  async list(input: { status?: string; limit?: string; cursor?: string }) {
    const page = adminPage(input.limit, input.cursor);
    const status = input.status ?? 'FAILED';
    if (!['FAILED', 'PENDING'].includes(status)) throw new AdminError('VALIDATION_FAILED', 400);
    const { rows } = await this.db.query<EventRow>(
      `SELECT event_id,event_id AS id,event_type,aggregate_type,aggregate_id,trip_id,status,
        attempt_count,last_error,created_at,next_attempt_at,
        (created_at AT TIME ZONE 'UTC')::text AS cursor_at
       FROM outbox_events WHERE status=$1
         AND ($2::text IS NULL OR (created_at,event_id)<(($2::timestamp AT TIME ZONE 'UTC'),$3::uuid))
       ORDER BY created_at DESC,event_id DESC LIMIT $4`,
      [status, page.at, page.id, page.limit + 1],
    );
    return adminPageOf(rows, page.limit, (row) => ({
      event_id: row.event_id,
      event_type: row.event_type,
      trip_id: row.trip_id,
      status: row.status,
      attempt_count: row.attempt_count,
      error: adminErrorCode(row.last_error),
      created_at: row.created_at.toISOString(),
      next_attempt_at: row.status === 'PENDING' ? row.next_attempt_at.toISOString() : null,
    }));
  }

  /**
   * Puts a failed event back in the queue with the same event_id, so consumers that already
   * handled it drop it. Only FAILED qualifies: a second replay finds PENDING or PUBLISHED.
   */
  async replay(
    rawId: string,
    rawReason: unknown,
    record: (client: Client, event: AdminEvent, reason: string) => Promise<unknown>,
  ) {
    const id = adminId(rawId);
    const reason = adminReason(rawReason);
    return this.db.withTransaction(async (client) => {
      const { rows } = await client.query<EventRow>(
        `SELECT event_id,event_type,aggregate_type,aggregate_id,trip_id,status
         FROM outbox_events WHERE event_id=$1 FOR UPDATE`,
        [id],
      );
      const event = rows[0];
      if (!event) throw new AdminError('RESOURCE_NOT_FOUND', 404);
      if (event.status !== 'FAILED')
        throw new AdminError('STATE_CONFLICT', 409, { status: event.status });
      await client.query(
        `UPDATE outbox_events SET status='PENDING',attempt_count=0,next_attempt_at=now(),
          claim_owner=NULL,claim_until=NULL,last_error='OPERATOR_REPLAY' WHERE event_id=$1`,
        [id],
      );
      await record(client, event, reason);
      return { event_id: id, status: 'PENDING' };
    });
  }
}
