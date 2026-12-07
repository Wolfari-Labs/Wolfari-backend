import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { ConsumeMessage } from 'amqplib';
import { DresscodeNotificationConsumer } from './dresscode-notification.consumer';
import { DRESSCODE_NOTIFICATION_QUEUE as queue } from './dresscode-notification.event';

const broker = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock('amqplib', () => ({ connect: broker.connect }));
let receive: (message: ConsumeMessage | null) => void;
let channel: EventEmitter & Record<string, ReturnType<typeof vi.fn>>;
const workers: DresscodeNotificationConsumer[] = [];
const drain = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
beforeEach(() => {
  vi.clearAllMocks();
  channel = Object.assign(
    new EventEmitter(),
    Object.fromEntries(
      [
        'assertExchange',
        'assertQueue',
        'bindQueue',
        'prefetch',
        'consume',
        'sendToQueue',
        'ack',
      ].map((key) => [key, vi.fn().mockResolvedValue({})]),
    ),
  ) as typeof channel;
  channel.consume.mockImplementation(async (_name, callback) => {
    receive = callback;
    return {};
  });
  channel.sendToQueue.mockImplementation((_target, _body, _options, callback) => callback(null));
  broker.connect.mockImplementation(async (_url, options) => {
    const connection = Object.assign(new EventEmitter(), {
      createConfirmChannel: vi.fn().mockResolvedValue(channel),
    });
    options.signal.addEventListener('abort', () => connection.emit('close'), { once: true });
    return connection;
  });
});
afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.onApplicationShutdown()));
});
async function start(enabled = 'true') {
  const service = { process: vi.fn().mockResolvedValue(undefined) };
  const worker = new DresscodeNotificationConsumer(
    new ConfigService({
      AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED: enabled,
      RABBITMQ_URL: 'amqp://127.0.0.1',
    }),
    service,
  );
  workers.push(worker);
  worker.onApplicationBootstrap();
  await drain();
  return { worker, service };
}
function message(valid = true): ConsumeMessage {
  const trip = randomUUID();
  return {
    content: Buffer.from(
      JSON.stringify(
        valid
          ? {
              event_id: randomUUID(),
              event_type: 'PlanUpdated',
              schema_version: 1,
              occurred_at: '2026-12-07T03:00:00Z',
              producer: 'Trip',
              aggregate_type: 'Plan',
              aggregate_id: trip,
              aggregate_version: 8,
              trip_id: trip,
              correlation_id: randomUUID(),
              actor_user_id: randomUUID(),
              system_actor: null,
              causation_id: null,
              operation_id: null,
              payload: {
                trip_id: trip,
                plan_version: 8,
                source_version: 8,
                tombstones: [],
                changed_entities: [{ type: 'DRESS_CODE', id: randomUUID(), action: 'UPSERT' }],
              },
            }
          : { invalid: true },
      ),
    ),
    properties: { headers: {} },
    fields: {},
  } as ConsumeMessage;
}
describe('dresscode broker delivery guarantees', () => {
  it('binds only its dedicated PlanUpdated queue and respects disabled configuration', async () => {
    const h = await start();
    expect(h.worker.connected).toBe(true);
    expect(channel.bindQueue.mock.calls).toEqual([[queue, 'wolfari.events.v1', 'PlanUpdated']]);
    const retries = channel.assertQueue.mock.calls.filter((call) =>
      String(call[0]).includes('.retry.'),
    );
    expect(retries.map((call) => call[1].messageTtl)).toEqual([
      10000, 30000, 120000, 300000, 900000,
    ]);
    await h.worker.onApplicationShutdown();
    broker.connect.mockClear();
    await start('false');
    expect(broker.connect).not.toHaveBeenCalled();
  });
  it('ACKs only after the transaction finishes', async () => {
    const h = await start();
    let complete!: () => void;
    h.service.process.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    const value = message();
    receive(value);
    await drain();
    expect(channel.ack).not.toHaveBeenCalled();
    complete();
    await drain();
    expect(channel.ack).toHaveBeenCalledWith(value);
  });
  it('confirms retry and DLQ transfer before acknowledging the original', async () => {
    const h = await start();
    h.service.process.mockRejectedValue(new Error('RPC unavailable'));
    const value = message();
    receive(value);
    await drain();
    expect(channel.sendToQueue.mock.calls[0]?.[0]).toBe(`${queue}.retry.0`);
    expect(channel.ack).toHaveBeenCalledWith(value);
    const invalid = message(false);
    receive(invalid);
    await drain();
    expect(channel.sendToQueue.mock.calls[1]?.[0]).toBe(`${queue}.dlq`);
    expect(channel.ack).toHaveBeenCalledWith(invalid);
  });
  it('keeps the original unacknowledged when a retry publish cannot be confirmed', async () => {
    const h = await start();
    h.service.process.mockRejectedValue(new Error('RPC unavailable'));
    channel.sendToQueue.mockImplementation((_target, _body, _options, callback) =>
      callback(new Error('closed')),
    );
    receive(message());
    await drain();
    expect(channel.ack).not.toHaveBeenCalled();
    expect(h.worker.connected).toBe(false);
  });
});
