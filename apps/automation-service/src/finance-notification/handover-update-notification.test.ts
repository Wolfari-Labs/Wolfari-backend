import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { pushGroup } from '../delivery/push-delivery.service';
import { pushNotice } from '../delivery/push-scope';
import {
  financeNotificationEvent,
  type HandoverUpdateNotificationEvent,
} from './finance-notification.event';
import { FinanceNotificationRepository } from './finance-notification.repository';
import { FinanceNotificationService } from './finance-notification.service';

const steps = ['ACCEPTED', 'SIDE_CONFIRMED', 'DISPUTED', 'COMPLETED', 'CANCELLED'];
const [owner, oldHolder, newHolder] = [randomUUID(), randomUUID(), randomUUID()].sort() as [
  string,
  string,
  string,
];
function envelope(step = 'ACCEPTED', actor: string | null = newHolder) {
  const fund = randomUUID();
  const trip = randomUUID();
  return {
    event_id: randomUUID(),
    event_type: 'HolderHandoverUpdated',
    schema_version: 3,
    occurred_at: '2026-11-30T10:00:00Z',
    producer: 'Finance',
    aggregate_type: 'Fund',
    aggregate_id: fund,
    aggregate_version: 7,
    correlation_id: randomUUID(),
    causation_id: null,
    operation_id: randomUUID(),
    trip_id: trip,
    actor_user_id: actor,
    system_actor: actor ? null : 'Worker',
    payload: {
      fund_id: fund,
      trip_id: trip,
      handover_id: randomUUID(),
      handover_version: 3,
      step,
      finance_version: 7,
    },
  };
}
function setup(step?: string, actor?: string | null) {
  const input = envelope(step, actor);
  const event = financeNotificationEvent(input) as HandoverUpdateNotificationEvent;
  const context = {
    finance_version: 7,
    status: 1,
    source_revision: 3,
    authorized_recipients: [owner, oldHolder, newHolder].map((user_id) => ({ user_id })),
  };
  const client = {
    getContext: vi.fn().mockResolvedValue(context),
    getEligibility: vi.fn().mockImplementation(async (users: string[]) => ({
      recipients: users.map((user_id) => ({ user_id, eligible: true })),
    })),
  };
  const repository = {
    isProcessed: vi.fn().mockResolvedValue(false),
    complete: vi.fn().mockResolvedValue('APPLIED'),
    schedule: vi.fn().mockResolvedValue(undefined),
  };
  return {
    input,
    event,
    context,
    client,
    repository,
    service: new FinanceNotificationService(client, repository),
  };
}
/** Runs the real repository and returns the notification INSERT it sent. */
async function stored(event: HandoverUpdateNotificationEvent, users: string[]) {
  const query = vi.fn().mockImplementation(async ({ text }: { text: string }) => ({
    rowCount: text.startsWith('SELECT') ? 0 : 1,
    rows: [],
  }));
  const database = { pool: { connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }) } };
  await new FinanceNotificationRepository(database as never).complete(event, users);
  const find = (start: string) => query.mock.calls.find(([c]) => c.text.startsWith(start))![0];
  return {
    notice: find('INSERT INTO notifications'),
    claim: find('INSERT INTO inbox_events'),
    result: JSON.parse(find('UPDATE inbox_events').values[2]),
  };
}

describe('Holder handover progress event', () => {
  it('projects known fields only and fingerprints the step, version and actor', () => {
    const value = envelope();
    const event = financeNotificationEvent(value);
    expect(event).toMatchObject({
      handoverId: value.payload.handover_id,
      handoverVersion: 3,
      handoverStep: 'ACCEPTED',
      actorUserId: newHolder,
    });
    expect(
      financeNotificationEvent({ ...value, payload: { ...value.payload, note: 'PRIVATE' } }),
    ).toEqual(event);
    for (const patch of [{ step: 'DISPUTED' }, { handover_version: 4 }])
      expect(
        financeNotificationEvent({ ...value, payload: { ...value.payload, ...patch } }).fingerprint,
      ).not.toBe(event.fingerprint);
    expect(financeNotificationEvent({ ...value, actor_user_id: owner }).fingerprint).not.toBe(
      event.fingerprint,
    );
  });

  it.each([
    { schema_version: 2 },
    { producer: 'Trip' },
    { aggregate_version: 8 },
    { payload: { ...envelope().payload, step: 'UNKNOWN' } },
  ])('rejects %j', (patch) => {
    expect(() => financeNotificationEvent({ ...envelope(), ...patch })).toThrow(
      'INVALID_FINANCE_NOTIFICATION_EVENT',
    );
  });
});

describe('Holder handover progress audience', () => {
  it.each(steps)('tells everyone involved about %s except the person who acted', async (step) => {
    const s = setup(step);
    await s.service.process(s.event);
    expect(s.client.getEligibility.mock.calls[0]![0]).toEqual([owner, oldHolder]);
    expect(s.repository.complete).toHaveBeenCalledWith(s.event, [owner, oldHolder]);
  });

  it('tells nobody when the only active party acted', async () => {
    const s = setup('CANCELLED');
    s.context.authorized_recipients = [{ user_id: newHolder }];
    await s.service.process(s.event);
    expect(s.client.getEligibility).not.toHaveBeenCalled();
    expect(s.repository.complete).toHaveBeenCalledWith(s.event, []);
  });

  it.each([
    ['ACCEPTED', false],
    ['SIDE_CONFIRMED', false],
    ['DISPUTED', false],
    ['COMPLETED', true],
    ['CANCELLED', true],
  ])('after the handover moved on, %s is sent: %s', async (step, sent) => {
    const s = setup(step);
    s.context.source_revision = 4;
    await s.service.process(s.event);
    expect(s.repository.complete).toHaveBeenCalledWith(s.event, sent ? [owner, oldHolder] : []);
  });

  it('retries when the handover moves on between the two reads', async () => {
    const s = setup();
    s.client.getContext
      .mockResolvedValueOnce(s.context)
      .mockResolvedValueOnce({ ...s.context, source_revision: 4 });
    await expect(s.service.process(s.event)).rejects.toThrow();
    expect(s.repository.complete).not.toHaveBeenCalled();
  });

  it('still reports an outcome while a closure is running', async () => {
    const s = setup('CANCELLED');
    s.context.status = 2;
    await s.service.process(s.event);
    expect(s.repository.complete).toHaveBeenCalledWith(s.event, [owner, oldHolder]);
  });

  it.each([
    { source_revision: undefined },
    { source_revision: 2 },
    { status: 3 },
    { due_at: { seconds: '1' } },
    { authorized_recipients: [{ user_id: owner }, { user_id: owner }] },
    {
      authorized_recipients: [owner, oldHolder, newHolder, randomUUID()].map((user_id) => ({
        user_id,
      })),
    },
  ])('retries a malformed or older context %j without writing', async (patch) => {
    const s = setup();
    s.client.getContext.mockResolvedValue({ ...s.context, ...patch });
    await expect(s.service.process(s.event)).rejects.toThrow();
    expect(s.repository.complete).not.toHaveBeenCalled();
  });

  it('does nothing for an event already processed', async () => {
    const s = setup();
    s.repository.isProcessed.mockResolvedValue(true);
    await s.service.process(s.event);
    expect(s.client.getContext).not.toHaveBeenCalled();
    expect(s.repository.complete).not.toHaveBeenCalled();
  });
});

describe('Holder handover progress notice', () => {
  it('stores one row per person, deduplicated by handover version', async () => {
    const s = setup();
    const { notice, claim, result } = await stored(s.event, [owner, oldHolder]);
    expect(notice.values).toEqual([
      [owner, oldHolder],
      s.input.trip_id,
      expect.any(String),
      expect.any(String),
      s.event.handoverId,
      s.event.eventId,
      'HOLDER_HANDOVER_UPDATED',
      'finance-handover-updated:',
      false,
      `${s.event.handoverId}:3`,
    ]);
    expect(notice.text).toContain('ON CONFLICT(dedupe_key) DO NOTHING');
    // V001: notifications.dedupe_key varchar(180).
    expect(`${notice.values[7]}${notice.values[9]}:${owner}`.length).toBeLessThanOrEqual(180);
    expect(claim.values[2]).toBe('HolderHandoverUpdated');
    // push-scope.ts needs these to match the notice to its event.
    expect(result).toMatchObject({
      handover_id: s.event.handoverId,
      handover_version: 3,
      step: 'ACCEPTED',
      occurred_at_ms: Date.parse(s.input.occurred_at),
      outcome: expect.any(String),
    });
    const later = { ...s.event, eventId: randomUUID(), handoverVersion: 4 };
    expect((await stored(later, [owner])).notice.values[9]).not.toBe(notice.values[9]);
  });

  it('says something different for each step, without amounts', async () => {
    const titles = new Set<string>();
    for (const step of steps) {
      const { notice } = await stored(setup(step).event, [owner]);
      const [, , title, body] = notice.values;
      titles.add(title);
      expect(body).toBeTruthy();
      expect(`${title}${body}`).not.toMatch(/\d/);
    }
    expect(titles.size).toBe(steps.length);
  });

  it('follows the same push preference as the nomination and is allowed to be pushed', () => {
    expect(pushGroup('HOLDER_HANDOVER_UPDATED')).toBe(pushGroup('HOLDER_HANDOVER_REQUESTED'));
    expect(pushNotice).toContain(
      "e.event_type='HolderHandoverUpdated' AND n.type='HOLDER_HANDOVER_UPDATED'",
    );
  });

  it('refuses more people than a handover can have', () => {
    const s = setup();
    const repository = new FinanceNotificationRepository({ pool: { connect: vi.fn() } } as never);
    expect(() => repository.complete(s.event, [owner, oldHolder, newHolder, randomUUID()])).toThrow(
      'FINANCE_NOTIFICATION_RECIPIENTS_INVALID',
    );
  });
});
