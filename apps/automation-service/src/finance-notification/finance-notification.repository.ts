import { Inject, Injectable } from '@nestjs/common';
import { DatabaseProvider } from '@wolfari/database';
import type { QueryResult, QueryResultRow } from 'pg';
import type { NotificationType } from '../notification/notification-target';
import {
  FINANCE_NOTIFICATION_CONSUMER,
  InvalidFinanceNotificationEvent,
  recipientUuid,
  type FinanceNotificationEvent,
  type HandoverStep,
} from './finance-notification.event';

type Query = <R extends QueryResultRow = QueryResultRow>(
  text: string,
  values?: unknown[],
) => Promise<QueryResult<R>>;
type InboxResult = { event_hash?: string };
/** Lock-screen text (AC-AU01): what to do next, without names, amounts or accounts. */
const handoverNotices: Record<HandoverStep, { title: string; body: string }> = {
  ACCEPTED: {
    title: 'Thủ quỹ mới đã nhận lời',
    body: 'Thủ quỹ cũ giao tiền cho thủ quỹ mới, rồi cả hai mở mục bàn giao quỹ để xác nhận.',
  },
  SIDE_CONFIRMED: {
    title: 'Một bên đã xác nhận bàn giao quỹ',
    body: 'Bên còn lại hãy kiểm tra tiền rồi mở mục bàn giao quỹ để xác nhận.',
  },
  DISPUTED: {
    title: 'Xác nhận bàn giao quỹ bị báo sai',
    body: 'Có người báo xác nhận giao nhận tiền chưa đúng. Hai bên hãy kiểm tra lại tiền rồi xác nhận lại.',
  },
  COMPLETED: {
    title: 'Đã bàn giao quỹ xong',
    body: 'Thủ quỹ mới cần khai báo và xác nhận tài khoản nhận tiền trước khi thu tiếp.',
  },
  CANCELLED: {
    title: 'Đã dừng bàn giao quỹ',
    body: 'Thủ quỹ hiện tại vẫn giữ quỹ. Trưởng nhóm có thể đề cử lại nếu cần.',
  },
};

@Injectable()
export class FinanceNotificationRepository {
  constructor(
    @Inject(DatabaseProvider) private readonly database: Pick<DatabaseProvider, 'pool'>,
  ) {}

  private async withClient<T>(work: (query: Query) => Promise<T>): Promise<T> {
    const client = await this.database.pool.connect();
    const deadline = Date.now() + 5000;
    let failed = false;
    try {
      const query: Query = <R extends QueryResultRow>(text: string, values: unknown[] = []) => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('FINANCE_NOTIFICATION_DB_TIMEOUT');
        const queryConfig = { text, values, query_timeout: remaining };
        return client.query<R>(queryConfig);
      };
      return await work(query);
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      // Destroy uncertain connections: this also rolls back an unfinished transaction.
      client.release(failed);
    }
  }

  private async existing(query: Query, event: FinanceNotificationEvent): Promise<boolean> {
    const result = await query<{ result: InboxResult }>(
      'SELECT result FROM inbox_events WHERE consumer_name=$1 AND event_id=$2',
      [FINANCE_NOTIFICATION_CONSUMER, event.eventId],
    );
    if (!result.rowCount) return false;
    if (result.rows[0]?.result?.event_hash !== event.fingerprint)
      throw new InvalidFinanceNotificationEvent();
    return true;
  }

  /**
   * Remember to look at a contribution request (deadline reminders) or a closure (daily
   * reminders) later. Idempotent: replays and retries keep the first schedule.
   */
  schedule(event: FinanceNotificationEvent): Promise<void> {
    if ('terminalType' in event || 'contributionId' in event || 'handoverId' in event)
      return Promise.resolve();
    const [type, id] =
      'closureId' in event
        ? ['CLOSURE', event.closureId]
        : ['CONTRIBUTION_REQUEST', event.requestId];
    return this.withClient(async (query) => {
      await query(
        `INSERT INTO finance_reminder_schedules(source_type,source_id,fund_id,trip_id,next_at)
        VALUES($1,$2,$3,$4,clock_timestamp()) ON CONFLICT DO NOTHING`,
        [type, id, event.fundId, event.tripId],
      );
    });
  }

  isProcessed(event: FinanceNotificationEvent): Promise<boolean> {
    return this.withClient((query) => this.existing(query, event));
  }

  complete(
    event: FinanceNotificationEvent,
    users: string[],
    sourceRevision?: number,
  ): Promise<'APPLIED' | 'DUPLICATE'> {
    let recipients = users.map(recipientUuid).sort();
    const terminal = 'terminalType' in event;
    const closure = 'closureId' in event;
    const review = 'contributionId' in event;
    const handover = 'handoverId' in event;
    const update = 'handoverStep' in event ? event : undefined;
    const confirmed = review && event.contributionStatus === 'CONFIRMED';
    const reissued = review && !confirmed && event.replacesContributionId !== undefined;
    const sourceId = closure
      ? event.closureId
      : handover
        ? event.handoverId
        : review
          ? event.contributionId
          : event.requestId;
    if (
      new Set(recipients).size !== recipients.length ||
      (terminal && (recipients.length > 0 || sourceRevision !== undefined)) ||
      (!closure &&
        recipients.length >
          (update ? 3 : handover ? 1 : review ? (confirmed ? 2 : 1) : event.contributionCount)) ||
      (review &&
        (recipients.length > 0 || sourceRevision !== undefined) &&
        (!Number.isInteger(sourceRevision) || sourceRevision! < 1 || sourceRevision! > 2147483647))
    )
      throw new Error('FINANCE_NOTIFICATION_RECIPIENTS_INVALID');
    return this.withClient(async (query) => {
      await query('BEGIN ISOLATION LEVEL READ COMMITTED');
      // All effects for a Fund share this lock. A waiter reads a fresh snapshot
      // after the preceding terminal/notification transaction has committed.
      await query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        `finance-notification-fund:${event.fundId}`,
      ]);
      const claimed = await query(
        `INSERT INTO inbox_events(consumer_name,event_id,event_type,aggregate_id,aggregate_version,result)
         VALUES($1,$2,$3,$4,$5,$6::jsonb)
         ON CONFLICT(consumer_name,event_id) DO NOTHING RETURNING event_id`,
        [
          FINANCE_NOTIFICATION_CONSUMER,
          event.eventId,
          terminal
            ? event.terminalType
            : closure
              ? 'ClosureRequested'
              : handover
                ? update
                  ? 'HolderHandoverUpdated'
                  : 'HolderHandoverRequested'
                : review
                  ? 'ContributionUpdated'
                  : 'ContributionRequested',
          event.fundId,
          event.version,
          JSON.stringify({
            event_hash: event.fingerprint,
            occurred_at_ms: event.occurredAtMs,
            ...(terminal ? { closure_id: event.closureId, outcome: 'TERMINAL', count: 0 } : {}),
          }),
        ],
      );
      if (!claimed.rowCount) {
        if (!(await this.existing(query, event)))
          throw new Error('FINANCE_NOTIFICATION_INBOX_CONFLICT');
        await query('COMMIT');
        return 'DUPLICATE';
      }
      if (terminal) {
        await query('COMMIT');
        return 'APPLIED';
      }
      const stopped = await query(
        `SELECT 1 FROM inbox_events WHERE consumer_name=$1 AND aggregate_id=$2
           AND (event_type='FinanceClosed' OR
             (event_type='ClosureCancelled' AND result->>'closure_id'=$3)) LIMIT 1`,
        [FINANCE_NOTIFICATION_CONSUMER, event.fundId, closure ? event.closureId : null],
      );
      const terminalSuppressed = stopped.rowCount ? recipients.length : 0;
      if (stopped.rowCount) recipients = [];
      if (closure) {
        // Serialize distinct events for each source/user, in deterministic order.
        // READ COMMITTED then observes the preceding worker's committed notification.
        for (const user of recipients)
          await query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
            `finance-closure-notice:${sourceId}:${user}`,
          ]);
      }
      const inserted = recipients.length
        ? await query(
            `INSERT INTO notifications(user_id,trip_id,type,title,body,source_id,event_id,status,dedupe_key,created_at)
         SELECT recipient,$2::uuid,$7::varchar,$3::varchar,$4::text,$5::varchar,$6::uuid,'AVAILABLE',
           $8::text || $10::text || ':' || recipient::text,statement_timestamp()
         FROM unnest($1::uuid[]) AS recipient
         WHERE NOT $9::boolean OR NOT EXISTS (
           SELECT 1 FROM notifications n WHERE n.user_id=recipient
             AND n.type='CLOSURE_REQUESTED' AND n.source_id=$5::varchar
             AND n.created_at > statement_timestamp()-interval '24 hours'
         ) ${review || handover ? 'ON CONFLICT(dedupe_key) DO NOTHING' : ''} RETURNING id`,
            [
              recipients,
              event.tripId,
              handover
                ? update
                  ? handoverNotices[update.handoverStep].title
                  : 'Yêu cầu nhận bàn giao quỹ'
                : closure
                  ? 'Yêu cầu xác nhận đóng quỹ'
                  : confirmed
                    ? 'Quỹ đã nhận tiền góp'
                    : reissued
                      ? 'Hướng dẫn góp quỹ đã thay đổi'
                      : review
                        ? 'Báo chuyển chờ xác nhận'
                        : 'Yêu cầu đóng góp',
              // Lock-screen text stays generic: no amount, account or member name (AC-AU01).
              handover
                ? update
                  ? handoverNotices[update.handoverStep].body
                  : 'Bạn được đề cử nhận bàn giao quỹ chuyến đi. Mở thông báo để xem chi tiết và phản hồi.'
                : closure
                  ? 'Có yêu cầu xác nhận đóng quỹ. Mở chuyến đi để xem thông tin hiện tại.'
                  : confirmed
                    ? 'Một khoản góp đã được xác nhận. Mở chuyến đi để xem thông tin hiện tại.'
                    : reissued
                      ? 'Khoản góp của bạn có hướng dẫn chuyển tiền mới. Mở chuyến đi để xem, đừng dùng mã cũ.'
                      : review
                        ? 'Có báo chuyển cần kiểm tra. Mở chuyến đi để xem thông tin hiện tại.'
                        : 'Một yêu cầu đóng góp đã được tạo. Mở chuyến đi để xem thông tin hiện tại.',
              sourceId,
              event.eventId,
              (handover
                ? update
                  ? 'HOLDER_HANDOVER_UPDATED'
                  : 'HOLDER_HANDOVER_REQUESTED'
                : closure
                  ? 'CLOSURE_REQUESTED'
                  : confirmed
                    ? 'CONTRIBUTION_CONFIRMED'
                    : reissued
                      ? 'CONTRIBUTION_REISSUED'
                      : review
                        ? 'CONTRIBUTION_REVIEW'
                        : 'CONTRIBUTION_REQUESTED') satisfies NotificationType,
              handover
                ? update
                  ? 'finance-handover-updated:'
                  : 'finance-handover:'
                : closure
                  ? 'finance-closure:'
                  : confirmed
                    ? 'finance-confirmed:'
                    : reissued
                      ? 'finance-reissued:'
                      : review
                        ? 'finance-review:'
                        : 'finance-request:',
              closure,
              update
                ? `${sourceId}:${update.handoverVersion}`
                : handover
                  ? sourceId
                  : review
                    ? `${sourceId}:${sourceRevision}`
                    : event.eventId,
            ],
          )
        : undefined;
      const count = inserted?.rowCount ?? 0;
      await query(
        'UPDATE inbox_events SET result=$3::jsonb WHERE consumer_name=$1 AND event_id=$2',
        [
          FINANCE_NOTIFICATION_CONSUMER,
          event.eventId,
          JSON.stringify({
            event_hash: event.fingerprint,
            occurred_at_ms: event.occurredAtMs,
            terminal_suppressed: terminalSuppressed,
            ...(closure
              ? { closure_id: sourceId, cooldown_suppressed: recipients.length - count }
              : handover
                ? {
                    handover_id: sourceId,
                    ...(update
                      ? { handover_version: update.handoverVersion, step: update.handoverStep }
                      : {}),
                    duplicate_suppressed: recipients.length - count,
                  }
                : review
                  ? {
                      contribution_id: sourceId,
                      source_revision: sourceRevision,
                      duplicate_suppressed: recipients.length - count,
                    }
                  : { request_id: sourceId }),
            outcome: count ? 'CREATED' : 'SUPPRESSED',
            count,
          }),
        ],
      );
      await query('COMMIT');
      return 'APPLIED';
    });
  }
}
