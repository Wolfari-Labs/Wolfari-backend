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
  tripId: string;
  version: number;
  correlationId: string;
  changedIds: string[];
  relevant: boolean;
  fingerprint: string;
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
    const changed = event.payload.changed_entities as {
      type: string;
      id: string;
      action: string;
    }[];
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
    };
  } catch {
    throw new InvalidDresscodeNotificationEvent();
  }
}
