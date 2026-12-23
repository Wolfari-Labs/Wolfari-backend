import { Inject, Injectable } from '@nestjs/common';
import { DresscodeNotificationClient } from './dresscode-notification.client';
import { DresscodeNotificationRepository } from './dresscode-notification.repository';
import { recipientUuid, type DresscodeNotificationEvent } from './dresscode-notification.event';

const TYPES = [
  'DRESSCODE_CONFIRMED',
  'DRESSCODE_POLL_OPENED',
  'DRESSCODE_CANCELLED',
  'DRESSCODE_CONTEXT_CHANGED',
] as const;
export interface DresscodeNotice {
  source_id: string;
  type: (typeof TYPES)[number];
  title: string;
  body: string;
  recipient_ids: string[];
}
const unavailable = (): never => {
  throw new Error('DRESSCODE_NOTIFICATION_CONTEXT_UNAVAILABLE');
};
export function noticeContext(
  value: unknown,
  event: DresscodeNotificationEvent,
): DresscodeNotice[] {
  const context = value as {
    trip_id?: unknown;
    source_version?: unknown;
    notifications?: unknown;
  } | null;
  if (
    !context ||
    context.trip_id !== event.tripId ||
    context.source_version !== event.version ||
    !Array.isArray(context.notifications) ||
    context.notifications.length > 1000
  )
    return unavailable();
  const seen = new Set<string>();
  return context.notifications.map((raw) => {
    const row = raw as DresscodeNotice | null;
    if (
      !row ||
      !TYPES.includes(row.type) ||
      typeof row.title !== 'string' ||
      !row.title ||
      row.title.length > 255 ||
      typeof row.body !== 'string' ||
      !row.body ||
      row.body.length > 2000 ||
      !Array.isArray(row.recipient_ids) ||
      row.recipient_ids.length > 1000
    )
      return unavailable();
    const source = recipientUuid(row.source_id);
    if (seen.has(source)) return unavailable();
    seen.add(source);
    const ids = row.recipient_ids.map(recipientUuid);
    if (new Set(ids).size !== ids.length) return unavailable();
    return {
      source_id: source,
      type: row.type,
      title: row.title,
      body: row.body,
      recipient_ids: ids,
    };
  });
}
export function cancelledSources(value: unknown): string[] {
  const raw = (value as { cancelled_source_ids?: unknown } | null)?.cancelled_source_ids;
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 10000) return unavailable();
  return [...new Set(raw.map(recipientUuid))];
}
@Injectable()
export class DresscodeNotificationService {
  constructor(
    @Inject(DresscodeNotificationClient)
    private readonly client: Pick<DresscodeNotificationClient, 'getContext' | 'getEligibility'>,
    @Inject(DresscodeNotificationRepository)
    private readonly repository: Pick<DresscodeNotificationRepository, 'isProcessed' | 'complete'>,
  ) {}
  async process(event: DresscodeNotificationEvent, signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + 10_000;
    const check = () => {
      if (signal?.aborted || Date.now() >= deadline) unavailable();
    };
    check();
    if (await this.repository.isProcessed(event)) return;
    if (!event.relevant) {
      await this.repository.complete(event, []);
      return;
    }
    const firstValue = await this.client.getContext(event, deadline);
    const first = noticeContext(firstValue, event);
    const cancelled = new Set(cancelledSources(firstValue));
    const wanted = [...new Set(first.flatMap((item) => item.recipient_ids))];
    const eligible = new Set<string>();
    for (let i = 0; i < wanted.length; i += 100) {
      check();
      const batch = wanted.slice(i, i + 100);
      const response = await this.client.getEligibility(batch, event.correlationId, deadline);
      if (!Array.isArray(response.recipients) || response.recipients.length !== batch.length)
        unavailable();
      const seen = new Set<string>();
      for (const row of response.recipients!) {
        const id = recipientUuid(row.user_id);
        if (
          !batch.includes(id) ||
          seen.has(id) ||
          (row.eligible !== undefined && typeof row.eligible !== 'boolean')
        )
          unavailable();
        seen.add(id);
        if (row.eligible === true) eligible.add(id);
      }
    }
    // Recheck after Identity calls: revoked membership or superseded decisions do not create new notices.
    const currentValue = await this.client.getContext(event, deadline);
    const current = noticeContext(currentValue, event);
    cancelledSources(currentValue).forEach((source) => cancelled.add(source));
    const notices = first.flatMap((row) => {
      const latest = current.find(
        (item) => item.source_id === row.source_id && item.type === row.type,
      );
      if (!latest) return [];
      const recipients = row.recipient_ids.filter(
        (id) => eligible.has(id) && latest.recipient_ids.includes(id),
      );
      return recipients.length ? [{ ...latest, recipient_ids: recipients }] : [];
    });
    check();
    await this.repository.complete(event, notices, [...cancelled]);
  }
}
