import { Injectable } from '@nestjs/common';
import { DatabaseProvider } from '@wolfari/database';
import { fail, positiveRevision, uuid } from './trip-common';
import {
  typedDresscodeNotifications,
  typedDresscodeSourceAllowed,
} from './dresscode/v11-notifications';

export interface DresscodeNotice {
  source_id: string;
  type:
    | 'DRESSCODE_CONFIRMED'
    | 'DRESSCODE_POLL_OPENED'
    | 'DRESSCODE_CANCELLED'
    | 'DRESSCODE_CONTEXT_CHANGED';
  title: string;
  body: string;
  recipient_ids: string[];
}
export interface DresscodeNotificationContext {
  trip_id: string;
  source_version: number;
  notifications: DresscodeNotice[];
  cancelled_source_ids: string[];
  allowed?: boolean;
}
type AuditRow = {
  id: string;
  proposal_id: string;
  action: string;
  created_at: Date;
  details: { decision_id?: string; poll_id?: string };
  status: string;
  has_active_decision: boolean;
};
// Shared by event fanout, stale cancellation and final push authorization.
const CURRENT_SOURCE_SQL = `CASE a.action
  WHEN 'DECISION_CONFIRMED' THEN EXISTS(
    SELECT 1 FROM dresscode_decisions d WHERE d.proposal_id=p.id AND d.active
      AND d.id::text=a.details->>'decision_id')
  WHEN 'POLL_OPENED' THEN p.status='VOTING' AND EXISTS(
    SELECT 1 FROM dresscode_polls poll WHERE poll.proposal_id=p.id AND poll.status='OPEN'
      AND poll.id::text=a.details->>'poll_id' AND poll.closes_at>clock_timestamp())
  WHEN 'CONTEXT_CHANGED' THEN EXISTS(
    SELECT 1 FROM dresscode_decisions d WHERE d.proposal_id=p.id AND d.active)
    AND NOT EXISTS(SELECT 1 FROM dresscode_audit newer WHERE newer.proposal_id=p.id
      AND newer.action='CONTEXT_CHANGED' AND (newer.created_at,newer.id)>(a.created_at,a.id))
  WHEN 'ACTIVITY_CANCELLED' THEN p.status='CANCELLED'
  ELSE false END`;

/** Automation-only projection: authoritative current membership and immutable change history. */
@Injectable()
export class DresscodeNotificationContextService {
  constructor(private readonly database: DatabaseProvider) {}

  async get(raw: {
    tripId: unknown;
    sourceVersion?: unknown;
    changedIds?: unknown;
    sourceId?: unknown;
    recipientUserId?: unknown;
  }): Promise<DresscodeNotificationContext> {
    const tripId = uuid(raw.tripId);
    if (raw.sourceId !== undefined) {
      const sourceId = uuid(raw.sourceId);
      const recipientUserId = uuid(raw.recipientUserId);
      const row = (
        await this.database.query<{ allowed: boolean }>(
          `SELECT EXISTS(SELECT 1 FROM dresscode_audit a
           JOIN dresscode_proposals p ON p.id=a.proposal_id AND p.trip_id=a.trip_id
           JOIN trips t ON t.id=a.trip_id
           JOIN trip_members m ON m.trip_id=t.id AND m.user_id=$3 AND m.left_at IS NULL
             AND m.joined_at<=a.created_at
           WHERE a.trip_id=$1 AND a.id=$2 AND t.deleted_at IS NULL AND t.archived_at IS NULL
             AND (${CURRENT_SOURCE_SQL})
             AND (a.action<>'POLL_OPENED' OR EXISTS(
               SELECT 1 FROM dresscode_poll_electorate e JOIN dresscode_polls poll ON poll.id=e.poll_id
               WHERE e.member_id=m.id AND poll.id::text=a.details->>'poll_id'
             ))) AS allowed`,
          [tripId, sourceId, recipientUserId],
        )
      ).rows[0];
      return {
        trip_id: tripId,
        source_version: 0,
        notifications: [],
        cancelled_source_ids: [],
        allowed:
          row?.allowed === true ||
          (await this.database.withTransaction((client) =>
            typedDresscodeSourceAllowed(client, tripId, sourceId, recipientUserId),
          )),
      };
    }
    const sourceVersion = positiveRevision(raw.sourceVersion);
    if (raw.changedIds !== undefined) {
      if (!Array.isArray(raw.changedIds) || raw.changedIds.length > 1000)
        return fail('VALIDATION_FAILED', 400);
      raw.changedIds.forEach(uuid);
    }
    return this.database.withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const trip = (
        await client.query<{ plan_version: number; archived_at: Date | null }>(
          'SELECT plan_version,archived_at FROM trips WHERE id=$1 AND deleted_at IS NULL',
          [tripId],
        )
      ).rows[0];
      const result: DresscodeNotificationContext = {
        trip_id: tripId,
        source_version: sourceVersion,
        notifications: [],
        cancelled_source_ids: [],
      };
      if (!trip || trip.archived_at) return result;
      if (trip.plan_version < sourceVersion) return fail('SERVICE_UNAVAILABLE', 503);
      const typed = await typedDresscodeNotifications(client, tripId, sourceVersion);
      result.notifications.push(...typed.notifications);
      result.cancelled_source_ids.push(...typed.cancelled_source_ids);
      result.cancelled_source_ids.push(
        ...(
          await client.query<{ id: string }>(
            `SELECT a.id FROM dresscode_audit a JOIN dresscode_proposals p
             ON p.id=a.proposal_id AND p.trip_id=a.trip_id
           WHERE a.trip_id=$1 AND a.plan_version<=$2
             AND a.action IN ('DECISION_CONFIRMED','POLL_OPENED','CONTEXT_CHANGED')
             AND NOT (${CURRENT_SOURCE_SQL}) ORDER BY a.id`,
            [tripId, sourceVersion],
          )
        ).rows.map((row) => row.id),
      );
      // changedIds is a transport hint; authorization never depends on that caller-provided list.
      const audits = (
        await client.query<AuditRow>(
          `SELECT a.id,a.proposal_id,a.action,a.created_at,a.details,p.status,
          (${CURRENT_SOURCE_SQL}) AS has_active_decision
         FROM dresscode_audit a JOIN dresscode_proposals p ON p.id=a.proposal_id AND p.trip_id=a.trip_id
         WHERE a.trip_id=$1 AND a.plan_version=$2
           AND a.action IN ('DECISION_CONFIRMED','POLL_OPENED','ACTIVITY_CANCELLED','CONTEXT_CHANGED')
         ORDER BY a.created_at,a.id`,
          [tripId, sourceVersion],
        )
      ).rows;
      for (const audit of audits) {
        let type: DresscodeNotice['type'];
        let title: string;
        let body: string;
        if (audit.action === 'DECISION_CONFIRMED') {
          // A delayed superseded decision is historical, not a new effective instruction.
          if (!audit.has_active_decision) continue;
          type = 'DRESSCODE_CONFIRMED';
          title = 'Dresscode đã được chốt';
          body = 'Nhóm đã chốt phương án trang phục. Mở Dresscode để xem màu và phạm vi áp dụng.';
        } else if (audit.action === 'POLL_OPENED') {
          if (audit.status !== 'VOTING' || !audit.details.poll_id) continue;
          type = 'DRESSCODE_POLL_OPENED';
          title = 'Bình chọn dresscode';
          body = 'Có bình chọn trang phục mới. Mở Dresscode để xem lựa chọn và thời hạn.';
        } else if (audit.action === 'ACTIVITY_CANCELLED') {
          type = 'DRESSCODE_CANCELLED';
          title = 'Dresscode của hoạt động đã dừng';
          body =
            'Hoạt động đã bị hủy. Phương án và bình chọn riêng của hoạt động đã dừng; lịch sử vẫn được giữ.';
        } else {
          if (!audit.has_active_decision) continue;
          type = 'DRESSCODE_CONTEXT_CHANGED';
          title = 'Cần xem lại dresscode';
          body =
            'Lịch trình hoặc địa điểm đã thay đổi. Phương án đã chốt được giữ; hãy xem lại phạm vi và thời tiết.';
        }
        const recipients = (
          await client.query<{ user_id: string }>(
            `SELECT m.user_id FROM trip_members m
           WHERE m.trip_id=$1 AND m.left_at IS NULL AND m.joined_at<=$2
           AND ($3::uuid IS NULL OR EXISTS(
             SELECT 1 FROM dresscode_poll_electorate e JOIN dresscode_polls poll ON poll.id=e.poll_id
             WHERE e.poll_id=$3 AND e.member_id=m.id AND poll.status='OPEN' AND poll.closes_at>clock_timestamp()
           )) ORDER BY m.user_id`,
            [
              tripId,
              audit.created_at,
              type === 'DRESSCODE_POLL_OPENED' ? audit.details.poll_id : null,
            ],
          )
        ).rows.map((row) => row.user_id);
        if (recipients.length > 1000) return fail('SERVICE_UNAVAILABLE', 503);
        if (recipients.length)
          result.notifications.push({
            source_id: audit.id,
            type,
            title,
            body,
            recipient_ids: recipients,
          });
      }
      return result;
    });
  }
}
