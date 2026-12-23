import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import {
  dresscodeNotificationEvent,
  InvalidDresscodeNotificationEvent,
  notificationEnabled,
} from './dresscode-notification.event';
import {
  DresscodeNotificationService,
  noticeContext,
  type DresscodeNotice,
} from './dresscode-notification.service';
import { DresscodeNotificationClient } from './dresscode-notification.client';
import { FinanceNotificationClient } from '../finance-notification/finance-notification.client';
import { DresscodeNotificationRepository } from './dresscode-notification.repository';

const trip = randomUUID(),
  user = randomUUID(),
  source = randomUUID();
const envelope = () => ({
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
  actor_user_id: user,
  system_actor: null,
  causation_id: null,
  operation_id: randomUUID(),
  payload: {
    trip_id: trip,
    plan_version: 8,
    source_version: 8,
    tombstones: [],
    changed_entities: [{ type: 'DRESS_CODE', id: source, action: 'UPSERT' }],
  },
});
const notice: DresscodeNotice = {
  source_id: source,
  type: 'DRESSCODE_CONFIRMED',
  title: 'Dresscode đã chốt',
  body: 'Mở để xem.',
  recipient_ids: [user],
};
const ctx = (notices = [notice]) => ({ trip_id: trip, source_version: 8, notifications: notices });

describe('dresscode notification validation', () => {
  // Ignore a WOLFARI_INTERNAL_NETWORK exported by the shell; tests set the mode via ConfigService.
  beforeEach(() => vi.stubEnv('WOLFARI_INTERNAL_NETWORK', undefined));
  afterEach(() => vi.unstubAllEnvs());
  it('starts with legacy trial configuration and preserves the production transport restriction', () => {
    const trial = {
      NODE_ENV: 'production',
      WOLFARI_DEPLOYMENT_PROFILE: 'single-host-trial',
      AUTOMATION_TRIP_SECRET: 'a'.repeat(32),
      AUTOMATION_IDENTITY_SECRET: 'b'.repeat(32),
    };
    const legacyConfig = new ConfigService(trial);
    expect(notificationEnabled(legacyConfig)).toBe(false);
    expect(() => new DresscodeNotificationClient(legacyConfig)).not.toThrow();
    const enabled = new ConfigService({
      ...trial,
      AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED: 'true',
    });
    expect(() => new DresscodeNotificationClient(enabled)).toThrow('requires TLS');
    expect(notificationEnabled(new ConfigService({ NODE_ENV: 'development' }))).toBe(true);
  });
  it('allows explicitly enabled production consumers only on the single host', () => {
    const values = {
      NODE_ENV: 'production',
      WOLFARI_DEPLOYMENT_PROFILE: 'single-host-production',
      AUTOMATION_TRIP_SECRET: 'a'.repeat(32),
      AUTOMATION_IDENTITY_SECRET: 'b'.repeat(32),
      AUTOMATION_FINANCE_SECRET: 'c'.repeat(32),
      AUTOMATION_FINANCE_NOTIFICATION_ENABLED: 'true',
      AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED: 'true',
    };
    const local = new ConfigService(values);
    const remote = new ConfigService({ ...values, IDENTITY_GRPC_TARGET: 'external.example:3201' });
    for (const Client of [DresscodeNotificationClient, FinanceNotificationClient]) {
      const client = new Client(local);
      client.onApplicationShutdown();
      expect(() => new Client(remote)).toThrow('RPC configuration invalid');
    }
  });
  it('accepts Docker service targets only in container network mode', () => {
    const enabled = {
      NODE_ENV: 'development',
      AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED: 'true',
      AUTOMATION_TRIP_SECRET: 'a'.repeat(32),
      AUTOMATION_IDENTITY_SECRET: 'b'.repeat(32),
    };
    const container = { ...enabled, WOLFARI_INTERNAL_NETWORK: 'container' };
    const loopback = {
      TRIP_GRPC_TARGET: '127.0.0.1:3202',
      IDENTITY_GRPC_TARGET: '127.0.0.1:3201',
    };
    const services = {
      TRIP_GRPC_TARGET: 'trip-workspace-service:3202',
      IDENTITY_GRPC_TARGET: 'identity-service:3201',
    };
    expect(
      () => new DresscodeNotificationClient(new ConfigService({ ...enabled, ...services })),
    ).toThrow('Dresscode notification RPC configuration invalid');
    // Each accepted configuration constructs without throwing; close its gRPC channels again.
    for (const values of [
      { ...enabled, ...loopback },
      { ...container, ...loopback },
      { ...container, ...services },
    ])
      new DresscodeNotificationClient(new ConfigService(values)).onApplicationShutdown();
  });
  it('accepts only schema-validated Trip PlanUpdated facts and derives bounded IDs', () => {
    const body = envelope();
    expect(dresscodeNotificationEvent(body)).toMatchObject({
      tripId: trip,
      version: 8,
      changedIds: [source],
      relevant: true,
    });
    expect(() => dresscodeNotificationEvent({ ...body, producer: 'Finance' })).toThrow(
      InvalidDresscodeNotificationEvent,
    );
    expect(() => dresscodeNotificationEvent({ ...body, aggregate_id: randomUUID() })).toThrow();
  });
  it('rejects mismatched scope, duplicate recipients and unbounded content', () => {
    const event = dresscodeNotificationEvent(envelope());
    expect(noticeContext(ctx(), event)).toEqual([notice]);
    expect(() => noticeContext({ ...ctx(), trip_id: randomUUID() }, event)).toThrow();
    expect(() => noticeContext(ctx([{ ...notice, recipient_ids: [user, user] }]), event)).toThrow();
    expect(() => noticeContext(ctx([{ ...notice, type: 'ARBITRARY' as never }]), event)).toThrow();
  });
});

describe('dresscode notification processing', () => {
  const setup = () => {
    const client = {
      getContext: vi.fn().mockResolvedValue(ctx()),
      getEligibility: vi
        .fn()
        .mockResolvedValue({ recipients: [{ user_id: user, eligible: true }] }),
    };
    const repository = {
      isProcessed: vi.fn().mockResolvedValue(false),
      complete: vi.fn().mockResolvedValue('APPLIED'),
    };
    const service = new DresscodeNotificationService(
      client as unknown as DresscodeNotificationClient,
      repository as unknown as DresscodeNotificationRepository,
    );
    return { service, client, repository };
  };
  it('rechecks authoritative scope and account eligibility before committing one inbox effect', async () => {
    const h = setup(),
      event = dresscodeNotificationEvent(envelope());
    await h.service.process(event);
    expect(h.client.getContext).toHaveBeenCalledTimes(2);
    expect(h.repository.complete).toHaveBeenCalledWith(event, [notice], []);
  });
  it('suppresses a recipient removed during context recheck and an ineligible account', async () => {
    const h = setup(),
      event = dresscodeNotificationEvent(envelope());
    h.client.getContext.mockResolvedValueOnce(ctx()).mockResolvedValueOnce(ctx([]));
    await h.service.process(event);
    expect(h.repository.complete).toHaveBeenCalledWith(event, [], []);
    const other = setup();
    other.client.getEligibility.mockResolvedValue({
      recipients: [{ user_id: user, eligible: false }],
    });
    await other.service.process(event);
    expect(other.repository.complete).toHaveBeenCalledWith(event, [], []);
  });
  it('fails closed on incomplete Identity data and does not consume the event', async () => {
    const h = setup();
    h.client.getEligibility.mockResolvedValue({ recipients: [] });
    await expect(h.service.process(dresscodeNotificationEvent(envelope()))).rejects.toThrow();
    expect(h.repository.complete).not.toHaveBeenCalled();
  });
  it('does not repeat completed work and does not query Trip for packing-only events', async () => {
    const h = setup(),
      event = dresscodeNotificationEvent(envelope());
    h.repository.isProcessed.mockResolvedValue(true);
    await h.service.process(event);
    expect(h.client.getContext).not.toHaveBeenCalled();
    h.repository.isProcessed.mockResolvedValue(false);
    await h.service.process({ ...event, relevant: false });
    expect(h.repository.complete).toHaveBeenCalledWith({ ...event, relevant: false }, []);
    expect(h.client.getContext).not.toHaveBeenCalled();
  });
  it('cancels obsolete sources returned by current authoritative context', async () => {
    const h = setup(),
      event = dresscodeNotificationEvent(envelope());
    h.client.getContext.mockResolvedValue({ ...ctx([]), cancelled_source_ids: [source] });
    await h.service.process(event);
    expect(h.repository.complete).toHaveBeenCalledWith(event, [], [source]);
  });
});

describe('dresscode inbox transaction', () => {
  it('writes all recipient notices and event receipt using one local transaction', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const withTransaction = vi.fn(async (work) => work({ query }));
    const repository = new DresscodeNotificationRepository({
      withTransaction,
    } as unknown as DatabaseProvider);
    await repository.complete(dresscodeNotificationEvent(envelope()), [notice]);
    expect(withTransaction).toHaveBeenCalledOnce();
    expect(
      query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO notifications')),
    ).toHaveLength(1);
    expect(query.mock.calls.at(-1)?.[0]).toContain('INSERT INTO inbox_events');
    expect(
      query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO notifications'))?.[1]?.[0],
    ).toEqual([user]);
    expect(
      query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO notifications'))?.[0],
    ).toContain('SELECT recipient,$2::uuid,$3::text,$4::text,$5::text,$6::text,$7::uuid');
  });
  it('rejects reuse of an event UUID with a different fingerprint', async () => {
    const database = {
      withTransaction: async (work: (client: unknown) => unknown) =>
        work({
          query: vi.fn(async (sql: string) => ({
            rows: sql.includes('SELECT result') ? [{ result: { event_hash: 'different' } }] : [],
          })),
        }),
    };
    const repository = new DresscodeNotificationRepository(database as unknown as DatabaseProvider);
    await expect(
      repository.complete(dresscodeNotificationEvent(envelope()), [notice]),
    ).rejects.toThrow(InvalidDresscodeNotificationEvent);
  });
  it('suppresses only unread notices for obsolete sources within this Trip', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const repository = new DresscodeNotificationRepository({
      withTransaction: async (work: (client: unknown) => unknown) => work({ query }),
    } as unknown as DatabaseProvider);
    await repository.complete(dresscodeNotificationEvent(envelope()), [], [source]);
    const cancellation = query.mock.calls.find(([sql]) =>
      String(sql).includes('UPDATE notifications'),
    );
    expect(cancellation?.[1]).toEqual([trip, [source]]);
    expect(cancellation?.[0]).toContain('read_at IS NULL');
    expect(cancellation?.[0]).toContain("type LIKE 'DRESSCODE_%'");
  });
});
