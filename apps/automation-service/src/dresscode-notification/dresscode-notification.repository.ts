import { Injectable } from '@nestjs/common';
import { DatabaseProvider } from '@wolfari/database';
import { LOCK_ACTIVITY_REMINDER_DELETE } from '../delivery/activity-reminder-lock';
import {
  DRESSCODE_NOTIFICATION_CONSUMER as consumer,
  InvalidDresscodeNotificationEvent,
  type DresscodeNotificationEvent,
} from './dresscode-notification.event';
import type { NotificationType } from '../notification/notification-target';
import type { DresscodeNotice } from './dresscode-notification.service';

@Injectable()
export class DresscodeNotificationRepository {
  constructor(private readonly database: DatabaseProvider) {}
  async isProcessed(event: DresscodeNotificationEvent) {
    const row = (
      await this.database.query<{ result: { event_hash?: string } }>(
        'SELECT result FROM inbox_events WHERE consumer_name=$1 AND event_id=$2',
        [consumer, event.eventId],
      )
    ).rows[0];
    if (row && row.result?.event_hash !== event.fingerprint)
      throw new InvalidDresscodeNotificationEvent();
    return Boolean(row);
  }
  complete(
    event: DresscodeNotificationEvent,
    notices: DresscodeNotice[],
    cancelledSources: string[] = [],
  ) {
    return this.database.withTransaction(async (client) => {
      await client.query("SET LOCAL statement_timeout='5000ms'");
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,9627))', [
        event.eventId,
      ]);
      const old = (
        await client.query<{ result: { event_hash?: string } }>(
          'SELECT result FROM inbox_events WHERE consumer_name=$1 AND event_id=$2',
          [consumer, event.eventId],
        )
      ).rows[0];
      if (old) {
        if (old.result?.event_hash !== event.fingerprint)
          throw new InvalidDresscodeNotificationEvent();
        return 'DUPLICATE' as const;
      }
      if (event.deletedActivityIds.length) {
        await client.query(LOCK_ACTIVITY_REMINDER_DELETE, [event.tripId, event.deletedActivityIds]);
        // The delivery worker locks and rechecks status and claim_owner before sending.
        // A delayed delete must not cancel a reminder from the same or a newer revision.
        await client.query(
          `UPDATE reminders
           SET status='CANCELLED', last_error='SOURCE_DELETED', cancelled_at=COALESCE(cancelled_at,clock_timestamp()),
               claim_owner=NULL, claim_until=NULL, updated_at=clock_timestamp()
           WHERE trip_id=$1 AND type='ACTIVITY' AND source_id=ANY($2::text[])
             AND source_revision < $3 AND status IN ('PENDING','PROCESSING')`,
          [event.tripId, event.deletedActivityIds, event.version],
        );
      }
      if (cancelledSources.length) {
        await client.query(
          `UPDATE notifications SET status='CANCELLED' WHERE trip_id=$1
           AND source_id=ANY($2::text[]) AND type LIKE 'DRESSCODE_%'
           AND status='AVAILABLE' AND read_at IS NULL`,
          [event.tripId, cancelledSources],
        );
      }
      for (const notice of notices) {
        await client.query(
          `INSERT INTO notifications(user_id,trip_id,type,title,body,source_id,event_id,status,dedupe_key)
           SELECT recipient,$2::uuid,$3::text,$4::text,$5::text,$6::text,$7::uuid,'AVAILABLE',
             'dresscode:'||$6::text||':'||recipient::text
           FROM unnest($1::uuid[]) recipient ON CONFLICT(dedupe_key) DO NOTHING`,
          [
            notice.recipient_ids,
            event.tripId,
            notice.type satisfies NotificationType,
            notice.title,
            notice.body,
            notice.source_id,
            event.eventId,
          ],
        );
      }
      await client.query(
        `INSERT INTO inbox_events(consumer_name,event_id,event_type,aggregate_id,aggregate_version,result)
         VALUES($1,$2,'PlanUpdated',$3,$4,$5::jsonb)`,
        [
          consumer,
          event.eventId,
          event.tripId,
          event.version,
          JSON.stringify({ event_hash: event.fingerprint, occurred_at_ms: event.occurredAtMs }),
        ],
      );
      return 'APPLIED' as const;
    });
  }
}
