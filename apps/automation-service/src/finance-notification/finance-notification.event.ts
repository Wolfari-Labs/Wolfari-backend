import { createHash } from 'node:crypto';
import { parseEventForConsume } from '@wolfari/contracts/events';

export const FINANCE_NOTIFICATION_QUEUE = 'wolfari.automation.finance-notifications.v1';
export const FINANCE_NOTIFICATION_CONSUMER = 'AutomationFinanceContributionInbox';
export const FINANCE_NOTIFICATION_ATTEMPT = 'x-finance-notification-attempt';
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class InvalidFinanceNotificationEvent extends Error {
  constructor() {
    super('INVALID_FINANCE_NOTIFICATION_EVENT');
  }
}
export function recipientUuid(value: unknown): string {
  if (typeof value !== 'string' || value.length !== 36 || !UUID.test(value))
    throw new Error('FINANCE_NOTIFICATION_CONTEXT_UNAVAILABLE');
  return value.toLowerCase();
}
export function notificationEnabled(value: unknown): boolean {
  if (value === undefined || value === '' || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error('AUTOMATION_FINANCE_NOTIFICATION_ENABLED must be true or false');
}

export interface ContributionNotificationEvent {
  eventId: string;
  occurredAtMs: number;
  fundId: string;
  tripId: string;
  requestId: string;
  version: number;
  correlationId: string;
  contributionCount: number;
  fingerprint: string;
}

export interface ClosureNotificationEvent extends Omit<
  ContributionNotificationEvent,
  'requestId' | 'contributionCount'
> {
  closureId: string;
  snapshotHash: string;
}
export interface ContributionReviewNotificationEvent extends Omit<
  ContributionNotificationEvent,
  'requestId' | 'contributionCount'
> {
  contributionId: string;
  contributionStatus: string;
  /** Set only when this event issued the contribution in place of a cancelled one. */
  replacesContributionId?: string;
}
export interface FinanceTerminalEvent extends Omit<ClosureNotificationEvent, 'snapshotHash'> {
  terminalType: 'ClosureCancelled' | 'FinanceClosed';
}
export interface HandoverNotificationEvent extends Omit<
  ContributionNotificationEvent,
  'requestId' | 'contributionCount'
> {
  handoverId: string;
}
export type HandoverStep = 'ACCEPTED' | 'SIDE_CONFIRMED' | 'DISPUTED' | 'COMPLETED' | 'CANCELLED';
export interface HandoverUpdateNotificationEvent extends HandoverNotificationEvent {
  handoverVersion: number;
  handoverStep: HandoverStep;
  /** Never told about their own action. */
  actorUserId: string | null;
}
export type FinanceNoticeEvent =
  | ContributionNotificationEvent
  | ClosureNotificationEvent
  | ContributionReviewNotificationEvent
  | HandoverNotificationEvent
  | HandoverUpdateNotificationEvent;
export type FinanceNotificationEvent = FinanceNoticeEvent | FinanceTerminalEvent;

/** Preserve the original contribution projection/hash so processed events survive upgrades. */
export function financeNotificationEvent(value: unknown): FinanceNotificationEvent {
  try {
    const event = parseEventForConsume(value);
    if (event.event_type === 'HolderHandoverRequested') {
      if (event.producer !== 'Finance' || event.aggregate_type !== 'Fund')
        throw new InvalidFinanceNotificationEvent();
      const result = {
        eventId: recipientUuid(event.event_id),
        fundId: recipientUuid(event.aggregate_id),
        tripId: recipientUuid(event.trip_id),
        handoverId: recipientUuid(event.payload.handover_id),
        version: event.aggregate_version!,
        correlationId: recipientUuid(event.correlation_id),
      };
      return {
        ...result,
        occurredAtMs: Date.parse(event.occurred_at),
        fingerprint: createHash('sha256')
          .update(
            JSON.stringify([
              'HolderHandoverRequested',
              result,
              event.occurred_at,
              event.operation_id ?? null,
              event.causation_id ?? null,
              event.actor_user_id ?? null,
              event.system_actor ?? null,
            ]),
          )
          .digest('hex'),
      };
    }
    if (event.event_type === 'HolderHandoverUpdated') {
      if (event.producer !== 'Finance' || event.aggregate_type !== 'Fund')
        throw new InvalidFinanceNotificationEvent();
      const result = {
        eventId: recipientUuid(event.event_id),
        fundId: recipientUuid(event.aggregate_id),
        tripId: recipientUuid(event.trip_id),
        handoverId: recipientUuid(event.payload.handover_id),
        handoverVersion: event.payload.handover_version as number,
        handoverStep: event.payload.step as HandoverStep,
        actorUserId: event.actor_user_id ? recipientUuid(event.actor_user_id) : null,
        version: event.aggregate_version!,
        correlationId: recipientUuid(event.correlation_id),
      };
      return {
        ...result,
        occurredAtMs: Date.parse(event.occurred_at),
        fingerprint: createHash('sha256')
          .update(
            JSON.stringify([
              'HolderHandoverUpdated',
              result,
              event.occurred_at,
              event.operation_id ?? null,
              event.causation_id ?? null,
              event.system_actor ?? null,
            ]),
          )
          .digest('hex'),
      };
    }
    if (event.event_type === 'ClosureCancelled' || event.event_type === 'FinanceClosed') {
      if (event.producer !== 'Finance' || event.aggregate_type !== 'Fund')
        throw new InvalidFinanceNotificationEvent();
      const result = {
        terminalType: event.event_type,
        eventId: recipientUuid(event.event_id),
        fundId: recipientUuid(event.aggregate_id),
        tripId: recipientUuid(event.trip_id),
        closureId: recipientUuid(event.payload.closure_id),
        version: event.aggregate_version!,
        correlationId: recipientUuid(event.correlation_id),
      };
      return {
        ...result,
        occurredAtMs: Date.parse(event.occurred_at),
        fingerprint: createHash('sha256')
          .update(
            JSON.stringify([
              result,
              event.occurred_at,
              event.operation_id ?? null,
              event.causation_id ?? null,
              event.actor_user_id ?? null,
              event.system_actor ?? null,
            ]),
          )
          .digest('hex'),
      };
    }
    if (event.event_type === 'ContributionUpdated') {
      if (event.producer !== 'Finance' || event.aggregate_type !== 'Fund')
        throw new InvalidFinanceNotificationEvent();
      const result = {
        eventId: recipientUuid(event.event_id),
        fundId: recipientUuid(event.aggregate_id),
        tripId: recipientUuid(event.trip_id),
        contributionId: recipientUuid(event.payload.contribution_id),
        contributionStatus: event.payload.status as string,
        // Absent on every other event, so their stored fingerprints stay the same.
        ...(event.payload.replaces_contribution_id === undefined
          ? {}
          : { replacesContributionId: recipientUuid(event.payload.replaces_contribution_id) }),
        version: event.aggregate_version!,
        correlationId: recipientUuid(event.correlation_id),
      };
      return {
        ...result,
        occurredAtMs: Date.parse(event.occurred_at),
        fingerprint: createHash('sha256')
          .update(
            JSON.stringify([
              'ContributionUpdated',
              result,
              event.occurred_at,
              event.operation_id ?? null,
              event.causation_id ?? null,
              event.actor_user_id ?? null,
              event.system_actor ?? null,
            ]),
          )
          .digest('hex'),
      };
    }
    if (event.event_type !== 'ClosureRequested') return contributionNotificationEvent(value);
    if (event.producer !== 'Finance' || event.aggregate_type !== 'Fund')
      throw new InvalidFinanceNotificationEvent();
    const result = {
      eventId: recipientUuid(event.event_id),
      fundId: recipientUuid(event.aggregate_id),
      tripId: recipientUuid(event.trip_id),
      closureId: recipientUuid(event.payload.closure_id),
      snapshotHash: event.payload.snapshot_hash as string,
      version: event.aggregate_version!,
      correlationId: recipientUuid(event.correlation_id),
    };
    return {
      ...result,
      occurredAtMs: Date.parse(event.occurred_at),
      fingerprint: createHash('sha256')
        .update(
          JSON.stringify([
            'ClosureRequested',
            result,
            event.occurred_at,
            event.operation_id ?? null,
            event.causation_id ?? null,
            event.actor_user_id ?? null,
            event.system_actor ?? null,
          ]),
        )
        .digest('hex'),
    };
  } catch {
    throw new InvalidFinanceNotificationEvent();
  }
}

/** Project known fields only; compatible additive event fields never become notification content. */
export function contributionNotificationEvent(value: unknown): ContributionNotificationEvent {
  try {
    const event = parseEventForConsume(value);
    if (
      event.producer !== 'Finance' ||
      event.event_type !== 'ContributionRequested' ||
      event.aggregate_type !== 'Fund'
    )
      throw new InvalidFinanceNotificationEvent();
    const payload = event.payload;
    const contributionIds = (payload.contribution_ids as unknown[]).map(recipientUuid).sort();
    if (new Set(contributionIds).size !== contributionIds.length)
      throw new InvalidFinanceNotificationEvent();
    const result = {
      eventId: recipientUuid(event.event_id),
      fundId: recipientUuid(event.aggregate_id),
      tripId: recipientUuid(event.trip_id),
      requestId: recipientUuid(payload.request_id),
      version: event.aggregate_version!,
      correlationId: recipientUuid(event.correlation_id),
      contributionCount: contributionIds.length,
    };
    return {
      ...result,
      occurredAtMs: Date.parse(event.occurred_at),
      fingerprint: createHash('sha256')
        .update(
          JSON.stringify([
            result,
            contributionIds,
            event.occurred_at,
            event.operation_id ?? null,
            event.causation_id ?? null,
            event.actor_user_id ?? null,
            event.system_actor ?? null,
          ]),
        )
        .digest('hex'),
    };
  } catch {
    throw new InvalidFinanceNotificationEvent();
  }
}
