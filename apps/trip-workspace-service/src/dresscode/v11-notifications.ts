import type { QueryClient } from '../trip-common';
import type {
  DresscodeNotice,
  DresscodeNotificationContext,
} from '../dresscode-notification-context';

const ACTIONS = [
  'DRESSCODE_V11_DECIDE',
  'DRESSCODE_V11_OPEN_POLL',
  'DRESSCODE_V11_SET_SESSION',
  'DRESSCODE_V11_CONTEXT_CHANGED',
];
// Plan revisions advance under the Trip lock. occurred_at defaults to the
// transaction start, which can precede a transaction that commits first.
// Keep the historical tie-break for equal or missing revisions.
const NEWER_AUDIT = `CASE WHEN newer.to_version <> a.to_version
  THEN newer.to_version > a.to_version
  ELSE (newer.occurred_at,newer.id) > (a.occurred_at,a.id) END`;

// A copied, unchanged attribute retains its confirmation source when its aggregate is replaced.
const CURRENT = `CASE a.action
  WHEN 'DRESSCODE_V11_DECIDE' THEN EXISTS(
    SELECT 1 FROM dresscode_v11_decisions d, LATERAL jsonb_each(d.attributes) attr
    WHERE d.trip_id=a.trip_id AND d.active
      AND attr.value->'provenance'->>'source_decision_id'=a.details->>'id'
      AND coalesce(a.details->'changed_attributes','[]'::jsonb) ? attr.key)
  WHEN 'DRESSCODE_V11_OPEN_POLL' THEN EXISTS(
    SELECT 1 FROM dresscode_v11_rounds r WHERE r.trip_id=a.trip_id
      AND r.id::text=a.details->>'poll_id' AND r.status='OPEN' AND r.closes_at>clock_timestamp())
  WHEN 'DRESSCODE_V11_SET_SESSION' THEN a.details->>'effective_changed'='true' AND EXISTS(
    SELECT 1 FROM activities act WHERE act.trip_id=a.trip_id AND act.id=a.entity_id)
    AND NOT EXISTS(SELECT 1 FROM trip_audit_logs newer
      WHERE newer.trip_id=a.trip_id AND newer.entity_id=a.entity_id AND newer.action=a.action
        AND newer.details->>'effective_changed'='true'
        AND (${NEWER_AUDIT}))
  WHEN 'DRESSCODE_V11_CONTEXT_CHANGED' THEN a.details->>'effective_changed'='true'
    AND NOT EXISTS(SELECT 1 FROM trip_audit_logs newer
      WHERE newer.trip_id=a.trip_id
        AND newer.action IN ('DRESSCODE_V11_CONTEXT_CHANGED','DRESSCODE_V11_DECIDE','DRESSCODE_V11_SET_SESSION')
        AND (newer.action<>'DRESSCODE_V11_SET_SESSION' OR newer.details->>'effective_changed'='true')
        AND (${NEWER_AUDIT}))
  ELSE false END`;

export async function typedDresscodeSourceAllowed(
  client: QueryClient,
  tripId: string,
  sourceId: string,
  userId: string,
) {
  const row = (
    await client.query<{ allowed: boolean }>(
      `SELECT EXISTS(
    SELECT 1 FROM trip_audit_logs a JOIN trips t ON t.id=a.trip_id
    JOIN trip_members m ON m.trip_id=t.id AND m.user_id=$3 AND m.left_at IS NULL
    WHERE a.trip_id=$1 AND a.id=$2 AND a.action=ANY($4::text[])
      AND t.deleted_at IS NULL AND t.archived_at IS NULL AND (${CURRENT})
      AND (a.action='DRESSCODE_V11_OPEN_POLL' OR m.joined_at<=a.occurred_at)) AS allowed`,
      [tripId, sourceId, userId, ACTIONS],
    )
  ).rows[0];
  return row?.allowed === true;
}

export async function typedDresscodeNotifications(
  client: QueryClient,
  tripId: string,
  version: number,
): Promise<Pick<DresscodeNotificationContext, 'notifications' | 'cancelled_source_ids'>> {
  const retired = (
    await client.query<{ id: string }>(
      `SELECT a.id FROM trip_audit_logs a
    WHERE a.trip_id=$1 AND a.to_version<=$2 AND a.action=ANY($3::text[])
      AND NOT (${CURRENT}) ORDER BY a.id`,
      [tripId, version, ACTIONS],
    )
  ).rows.map((r) => r.id);
  const audits = (
    await client.query<{ id: string; action: string; occurred_at: Date }>(
      `SELECT a.id,a.action,a.occurred_at FROM trip_audit_logs a
     WHERE a.trip_id=$1 AND a.to_version=$2 AND a.action=ANY($3::text[])
       AND (${CURRENT}) ORDER BY a.occurred_at,a.id`,
      [tripId, version, ACTIONS],
    )
  ).rows;
  const notifications: DresscodeNotice[] = [];
  for (const audit of audits) {
    const poll = audit.action === 'DRESSCODE_V11_OPEN_POLL';
    const recipients = (
      await client.query<{ user_id: string }>(
        `SELECT user_id FROM trip_members WHERE trip_id=$1 AND left_at IS NULL
       AND ($3::boolean OR joined_at<=$2) ORDER BY user_id`,
        [tripId, audit.occurred_at, poll],
      )
    ).rows.map((r) => r.user_id);
    if (!recipients.length) continue;
    const context = ['DRESSCODE_V11_SET_SESSION', 'DRESSCODE_V11_CONTEXT_CHANGED'].includes(
      audit.action,
    );
    notifications.push({
      source_id: audit.id,
      type: poll
        ? 'DRESSCODE_POLL_OPENED'
        : context
          ? 'DRESSCODE_CONTEXT_CHANGED'
          : 'DRESSCODE_CONFIRMED',
      title: poll
        ? 'Bình chọn dresscode'
        : context
          ? 'Phạm vi dresscode đã thay đổi'
          : 'Dresscode đã được chốt',
      body: poll
        ? 'Có bình chọn mới. Mở Dresscode để chọn phương án trước thời hạn.'
        : context
          ? 'Phạm vi hoặc lịch hoạt động đã thay đổi. Xem lại quy ước đang áp dụng trong lịch trình.'
          : 'Quy ước chính thức đã được cập nhật. Mở Dresscode để xem màu và trang phục.',
      recipient_ids: recipients,
    });
  }
  return { notifications, cancelled_source_ids: retired };
}
