import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { financeNotificationEvent } from './finance-notification.event';
import { FinanceNotificationRepository } from './finance-notification.repository';
import { FinanceNotificationService } from './finance-notification.service';

function envelope() {
  const fund = randomUUID();
  const trip = randomUUID();
  return {
    event_id: randomUUID(),
    event_type: 'HolderHandoverRequested',
    schema_version: 2,
    occurred_at: '2026-11-30T10:00:00Z',
    producer: 'Finance',
    aggregate_type: 'Fund',
    aggregate_id: fund,
    aggregate_version: 7,
    correlation_id: randomUUID(),
    causation_id: null,
    operation_id: randomUUID(),
    trip_id: trip,
    actor_user_id: randomUUID(),
    system_actor: null,
    payload: {
      fund_id: fund,
      trip_id: trip,
      handover_id: randomUUID(),
      finance_version: 7,
    },
  };
}

function setup() {
  const input = envelope();
  const event = financeNotificationEvent(input);
  const nominee = randomUUID();
  const context = {
    finance_version: 7,
    status: 1,
    authorized_recipients: [{ user_id: nominee }],
  };
  const client = {
    getContext: vi.fn().mockResolvedValue(context),
    getEligibility: vi.fn().mockResolvedValue({
      recipients: [{ user_id: nominee, eligible: true }],
    }),
  };
  const repository = {
    isProcessed: vi.fn().mockResolvedValue(false),
    complete: vi.fn().mockResolvedValue('APPLIED'),
    schedule: vi.fn().mockResolvedValue(undefined),
  };
  return {
    input,
    event,
    nominee,
    context,
    client,
    repository,
    service: new FinanceNotificationService(client, repository),
  };
}

describe('Holder handover inbox notification', () => {
  it.each([1, 3])('rejects handover notification schema version %s', (schemaVersion) => {
    expect(() =>
      financeNotificationEvent({ ...envelope(), schema_version: schemaVersion }),
    ).toThrow('INVALID_FINANCE_NOTIFICATION_EVENT');
  });

  it('processes the handover event for the currently authorized nominee', async () => {
    const s = setup();
    await s.service.process(s.event);
    expect(s.client.getContext).toHaveBeenCalledTimes(2);
    expect(s.repository.complete).toHaveBeenCalledWith(s.event, [s.nominee]);
    expect(s.event).toMatchObject({
      handoverId: s.input.payload.handover_id,
      tripId: s.input.trip_id,
    });
  });

  it('suppresses a resolved handover after current context removes the nominee', async () => {
    const s = setup();
    s.client.getContext.mockResolvedValue({ ...s.context, authorized_recipients: [] });
    await s.service.process(s.event);
    expect(s.client.getEligibility).not.toHaveBeenCalled();
    expect(s.repository.complete).toHaveBeenCalledWith(s.event, []);
  });

  it('rejects a malformed audience and retries a handover resolved during eligibility checks', async () => {
    const s = setup();
    s.client.getContext.mockResolvedValueOnce(s.context).mockResolvedValueOnce({
      ...s.context,
      authorized_recipients: [],
    });
    await expect(s.service.process(s.event)).rejects.toThrow();
    expect(s.repository.complete).not.toHaveBeenCalled();

    s.client.getContext.mockResolvedValue({
      ...s.context,
      authorized_recipients: [{ user_id: s.nominee }, { user_id: randomUUID() }],
    });
    await expect(s.service.process(s.event)).rejects.toThrow();
    expect(s.repository.complete).not.toHaveBeenCalled();
  });

  it('creates one actionable inbox row with trip/source IDs and no reminder schedule', async () => {
    const s = setup();
    const query = vi.fn().mockImplementation(async ({ text }: { text: string }) => ({
      rowCount: text.startsWith('SELECT') ? 0 : 1,
      rows: [],
    }));
    const release = vi.fn();
    const database = { pool: { connect: vi.fn().mockResolvedValue({ query, release }) } };
    const repository = new FinanceNotificationRepository(database as never);
    await repository.complete(s.event, [s.nominee]);
    const insert = query.mock.calls.find(([config]) =>
      config.text.startsWith('INSERT INTO notifications'),
    )![0];
    expect(insert.values).toEqual([
      [s.nominee],
      s.input.trip_id,
      'Yêu cầu nhận bàn giao quỹ',
      expect.any(String),
      s.input.payload.handover_id,
      s.input.event_id,
      'HOLDER_HANDOVER_REQUESTED',
      'finance-handover:',
      false,
      s.input.payload.handover_id,
    ]);
    expect(insert.text).toContain('ON CONFLICT(dedupe_key) DO NOTHING');
    expect(query.mock.calls.at(-1)?.[0].text).toBe('COMMIT');
    const count = query.mock.calls.length;
    await repository.schedule(s.event);
    expect(query).toHaveBeenCalledTimes(count);
  });
});
