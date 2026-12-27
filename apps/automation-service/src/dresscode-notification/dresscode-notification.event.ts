import { createHash } from 'node:crypto';
import { parseEventForConsume } from '@wolfari/contracts/events';

export const DRESSCODE_NOTIFICATION_QUEUE = 'wolfari.automation.dresscode-notifications.v1';
export const DRESSCODE_NOTIFICATION_CONSUMER = 'AutomationDresscodeInbox';
export const DRESSCODE_NOTIFICATION_ATTEMPT = 'x-dresscode-notification-attempt';
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class InvalidDresscodeNotificationEvent extends Error {
  constructor() {
    super('INVALID_DRESSCODE_NOTIFICATION_EVENT');
  }
}
export function recipientUuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value))
    throw new Error('DRESSCODE_NOTIFICATION_CONTEXT_UNAVAILABLE');
  return value.toLowerCase();
}
export function notificationEnabled(config: { get(key: string): unknown }): boolean {
  const value = config.get('AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED');
  if (value === undefined || value === '')
    return (config.get('NODE_ENV') ?? process.env.NODE_ENV) !== 'production';
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error('AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED must be true or false');
}
export interface DresscodeNotificationEvent {
  eventId: string;
  occurredAtMs: number;
  tripId: string;
  version: number;
  correlationId: string;
  changedIds: string[];
  relevant: boolean;
  fingerprint: string;
  deletedActivityIds: readonly string[];
}

type PlanChange = { type: string; id: string; action: string };
type Tombstone = { type: string; id: string; source_version: number };

// A removed dress code, a reordered activity or a tombstone alone cannot cancel a reminder.
// Ignore contradictory evidence for that ID while preserving independent dresscode effects.
function deletedActivities(
  changes: readonly PlanChange[],
  tombstones: readonly Tombstone[],
  version: number,
): string[] {
  const deleted = new Set<string>();
  const keep = new Set<string>();
  for (const change of changes) {
    if (change.type !== 'ACTIVITY') continue;
    (change.action === 'DELETE' ? deleted : keep).add(recipientUuid(change.id));
  }
  if (!deleted.size) return [];
  const confirmed = new Set<string>();
  for (const row of tombstones) {
    if (row.type !== 'ACTIVITY') continue;
    (row.source_version === version ? confirmed : keep).add(recipientUuid(row.id));
  }
  return [...deleted].filter((id) => confirmed.has(id) && !keep.has(id)).sort();
}

export function dresscodeNotificationEvent(value: unknown): DresscodeNotificationEvent {
  try {
    const event = parseEventForConsume(value);
    if (
      event.event_type !== 'PlanUpdated' ||
      event.producer !== 'Trip' ||
      event.aggregate_type !== 'Plan'
    )
      throw new InvalidDresscodeNotificationEvent();
    const changed = event.payload.changed_entities as PlanChange[];
    const projection = {
      eventId: recipientUuid(event.event_id),
      tripId: recipientUuid(event.trip_id),
      version: event.aggregate_version!,
      correlationId: recipientUuid(event.correlation_id),
      changedIds: [...new Set(changed.map((item) => recipientUuid(item.id)))].sort(),
      relevant: changed.some((item) => ['DRESS_CODE', 'ACTIVITY'].includes(item.type)),
    };
    return {
      ...projection,
      occurredAtMs: Date.parse(event.occurred_at),
      fingerprint: createHash('sha256')
        .update(
          JSON.stringify([
            projection,
            event.occurred_at,
            event.operation_id ?? null,
            event.actor_user_id ?? null,
            event.system_actor ?? null,
            [...changed].sort((a, b) =>
              `${a.type}:${a.id}:${a.action}`.localeCompare(`${b.type}:${b.id}:${b.action}`),
            ),
          ]),
        )
        .digest('hex'),
      // Keep the historical fingerprint input byte-for-byte unchanged for inbox replays.
      deletedActivityIds:
        event.payload.source_version === projection.version
          ? deletedActivities(changed, event.payload.tombstones as Tombstone[], projection.version)
          : [],
    };
  } catch {
    throw new InvalidDresscodeNotificationEvent();
  }
}
