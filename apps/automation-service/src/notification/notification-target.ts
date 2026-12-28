type ResourceType =
  | 'MEMBER'
  | 'ACTIVITY'
  | 'PACKING_ITEM'
  | 'CONTRIBUTION_REQUEST'
  | 'CONTRIBUTION'
  | 'CLOSURE'
  | 'HANDOVER'
  | 'PRICE_WATCH';
type Destination = Readonly<{ screen: string; resource?: ResourceType }>;

/**
 * Every type written to `notifications` and the screen it opens; null: nothing to open. Each
 * INSERT checks its type against this table, so a new type does not compile (or fails
 * notification-target.test.ts when it is a SQL literal) until it has a row here.
 * `resource` names what source_id refers to; it is left out when no screen can open that record.
 */
export const NOTIFICATION_DESTINATIONS = {
  ACCOUNT_EMAIL: null,
  // Reached without any Trip ID: the recipient is usually not a member yet.
  TRIP_INVITATION: { screen: 'MY_INVITATIONS' },
  MEMBER_JOINED: { screen: 'TRIP_OVERVIEW' },
  INVITATION_ACCEPTED: { screen: 'TRIP_MEMBERS', resource: 'MEMBER' },
  ACTIVITY_REMINDER: { screen: 'ITINERARY', resource: 'ACTIVITY' },
  PACKING_REMINDER: { screen: 'PACKING', resource: 'PACKING_ITEM' },
  DRESSCODE_CONFIRMED: { screen: 'DRESS_CODE' },
  DRESSCODE_POLL_OPENED: { screen: 'DRESS_CODE' },
  DRESSCODE_CANCELLED: { screen: 'DRESS_CODE' },
  DRESSCODE_CONTEXT_CHANGED: { screen: 'DRESS_CODE' },
  CONTRIBUTION_REQUESTED: { screen: 'FUND_CONTRIBUTIONS', resource: 'CONTRIBUTION_REQUEST' },
  CONTRIBUTION_REVIEW: { screen: 'FUND_CONTRIBUTIONS', resource: 'CONTRIBUTION' },
  CONTRIBUTION_CONFIRMED: { screen: 'FUND_CONTRIBUTIONS', resource: 'CONTRIBUTION' },
  CONTRIBUTION_REISSUED: { screen: 'FUND_CONTRIBUTIONS', resource: 'CONTRIBUTION' },
  CONTRIBUTION_DUE_SOON: { screen: 'FUND_CONTRIBUTIONS', resource: 'CONTRIBUTION_REQUEST' },
  CONTRIBUTION_OVERDUE: { screen: 'FUND_CONTRIBUTIONS', resource: 'CONTRIBUTION_REQUEST' },
  HOLDER_HANDOVER_REQUESTED: { screen: 'FUND_MANAGEMENT', resource: 'HANDOVER' },
  HOLDER_HANDOVER_UPDATED: { screen: 'FUND_MANAGEMENT', resource: 'HANDOVER' },
  CLOSURE_REQUESTED: { screen: 'FUND_CLOSURE', resource: 'CLOSURE' },
  CLOSURE_PENDING: { screen: 'FUND_CLOSURE', resource: 'CLOSURE' },
  PRICE_ALERT: { screen: 'PRICE_WATCH', resource: 'PRICE_WATCH' },
} as const satisfies Record<string, Destination | null>;

export type NotificationType = keyof typeof NOTIFICATION_DESTINATIONS;

export interface NotificationTarget {
  screen: string;
  trip_id: string | null;
  resource_type: ResourceType | null;
  resource_id: string | null;
}

/**
 * Takes the notification as its reader may see it, after masking: a Trip screen without a
 * readable trip_id has no target, so nothing about the Trip can leak through here.
 */
export function notificationTarget(value: {
  type: string;
  trip_id: string | null;
  source_id: string | null;
  /** A reminder's source_id is the reminder itself; this is the item it was set for. */
  reminder_source_id?: string | null;
}): NotificationTarget | null {
  const destination: Destination | null = Object.hasOwn(NOTIFICATION_DESTINATIONS, value.type)
    ? NOTIFICATION_DESTINATIONS[value.type as NotificationType]
    : null;
  if (!destination) return null;
  if (destination.screen === 'MY_INVITATIONS')
    return { screen: destination.screen, trip_id: null, resource_type: null, resource_id: null };
  if (!value.trip_id) return null;
  const resourceId = value.type.endsWith('_REMINDER') ? value.reminder_source_id : value.source_id;
  return {
    screen: destination.screen,
    trip_id: value.trip_id,
    resource_type: destination.resource && resourceId ? destination.resource : null,
    resource_id: destination.resource ? (resourceId ?? null) : null,
  };
}
