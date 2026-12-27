import { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import { connect } from 'amqplib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutomationAdminService, DEAD_LETTERS } from './admin.controller';

vi.mock('amqplib', () => ({ connect: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

const service = new AutomationAdminService(
  {} as DatabaseProvider,
  new ConfigService({ RABBITMQ_URL: 'amqp://127.0.0.1' }),
);
beforeEach(() => {
  vi.mocked(connect).mockReset();
});

describe('MinIO metrics', () => {
  const path = '/minio/metrics/v3/cluster/usage/objects';
  const url = 'http://127.0.0.1:9000' + path;
  const metrics = (address: string, token = 'fixture-token') =>
    new AutomationAdminService(
      {} as DatabaseProvider,
      new ConfigService({
        NODE_ENV: 'production',
        ADMIN_MINIO_METRICS_URL: address,
        ADMIN_MINIO_METRICS_TOKEN: token,
      }),
    ).minio();

  it('sends the dedicated credential only to the local metrics endpoint and never follows redirects', async () => {
    const fetch = vi.fn(
      async () => new Response('minio_cluster_usage_objects_total_bytes{server="local"} 2480\n'),
    );
    vi.stubGlobal('fetch', fetch);
    expect(await metrics(url)).toBe(2480);
    expect(fetch).toHaveBeenCalledWith(
      url,
      expect.objectContaining({
        headers: { Authorization: 'Bearer fixture-token' },
        redirect: 'error',
      }),
    );
  });

  it('does not send a request when the token or destination is unsafe', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const bad of [
      '',
      'http://minio:9000' + path,
      'https://external.invalid' + path,
      url + '?a=1',
      url + '#bad',
      'http://127.0.0.1:9000/',
      'http://user@127.0.0.1:9000' + path,
    ])
      expect(await metrics(bad)).toBeNull();
    expect(await metrics(url, '')).toBeNull();
    expect(await metrics(url, 'secret\ninvalid')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

it('never advertises or accepts a manual push retry during a trial', async () => {
  const id = '44444444-0000-4000-8000-000000000001';
  const job = { kind: 'PUSH', state: 'FAILED', id, created_at: new Date(), sent_at: null };
  const query = vi.fn(async (sql: string) => ({ rows: sql.startsWith('SELECT') ? [job] : [] }));
  const db = { query, withTransaction: (work: (client: unknown) => unknown) => work({ query }) };
  const admin = new AutomationAdminService(
    db as never,
    new ConfigService({
      PUSH_DELIVERY_ENABLED: 'true',
      PUSH_DELIVERY_MODE: 'trial',
      PUSH_TRIAL_USER_ID: id,
      PUSH_TRIAL_STARTED_AT: '2026-12-28T00:00:00Z',
    }),
  );
  expect((await admin.list({})).items[0]?.retryable).toBe(false);
  await expect(admin.retry(id, id, 'Fixture retry reason')).rejects.toMatchObject({ status: 409 });
  expect(query.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false);
});

describe('dead letter counts', () => {
  it('counts each queue on its own channel; a queue that does not exist is null, not zero', async () => {
    const close = vi.fn(async () => undefined);
    const checkQueue = vi.fn(async (queue: string) => {
      if (queue === DEAD_LETTERS.FINANCE) throw new Error('NOT_FOUND');
      return { messageCount: queue === DEAD_LETTERS.INVITATION ? 3 : 0 };
    });
    const createChannel = vi.fn(async () => ({ on: vi.fn(), checkQueue }));
    vi.mocked(connect).mockResolvedValue({ on: vi.fn(), createChannel, close } as never);
    expect(await service.deadLetters()).toEqual({
      ACCOUNT_EMAIL: 0,
      INVITATION: 3,
      PRICE_WATCH: 0,
      DRESSCODE: 0,
      FINANCE: null,
    });
    expect(createChannel).toHaveBeenCalledTimes(5);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('is null when the broker does not answer', async () => {
    vi.mocked(connect).mockRejectedValue(new Error('ECONNREFUSED'));
    expect(await service.deadLetters()).toBeNull();
  });
});
