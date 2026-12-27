import { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import { describe, expect, it, vi } from 'vitest';
import type { DeliveryContextClient } from '../delivery/delivery-context.client';
import { ReminderService } from '../delivery/reminder.service';
import type { PriceWatchAccessService } from '../price-watch/price-watch-access.service';
import {
  dresscodeNotificationEvent,
  InvalidDresscodeNotificationEvent,
} from './dresscode-notification.event';
import { DresscodeNotificationRepository } from './dresscode-notification.repository';
import { DresscodeNotificationService } from './dresscode-notification.service';

const id = (n: number) => String(n).repeat(8) + '-0000-4000-8000-000000000001';
const trip = id(2);
const user = id(4);
const activity = id(6);
const dress = id(7);
const deleteActivity = { type: 'ACTIVITY', id: activity, action: 'DELETE' };
const dressChange = { type: 'DRESS_CODE', id: dress, action: 'UPSERT' };
const tombstone = { type: 'ACTIVITY', id: activity, source_version: 8 };
function envelope() {
  return {
    event_id: id(1),
    event_type: 'PlanUpdated',
    schema_version: 1,
    occurred_at: '2026-12-07T03:00:00Z',
    producer: 'Trip',
    aggregate_type: 'Plan',
    aggregate_id: trip,
    aggregate_version: 8,
    trip_id: trip,
    correlation_id: id(3),
    actor_user_id: user,
    system_actor: null,
    causation_id: null,
    operation_id: id(5),
    payload: {
      trip_id: trip,
      plan_version: 8,
      source_version: 8,
      changed_entities: [deleteActivity, dressChange],
      tombstones: [tombstone],
    },
  };
}

// Fixed outputs of the original consumer, captured before adding the cancellation projection.
const mixedHash = '0eeef27f759864cf84fdfc44ae1c4bbc10c4a4f3a54ee5fec9206e11452622b5';
const dressHash = '8b3c336cc4cfd11338355d99c4e60c11b706bc4ef06df86163f80f5fa20f9f0f';

function inbox(
  options: {
    prior?: string;
    failUpdate?: boolean;
    failLock?: boolean;
    duplicateAtCommit?: boolean;
  } = {},
) {
  const prior = options.prior ? [{ result: { event_hash: options.prior } }] : [];
  const read = vi.fn(async () => ({ rows: options.duplicateAtCommit ? [] : prior }));
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('SELECT result FROM inbox_events')) return { rows: prior };
    if (sql.includes('activity-reminder:') && options.failLock) throw Error('lock timeout');
    if (sql.includes('UPDATE reminders') && options.failUpdate)
      throw Error('reminder write failed');
    return { rows: [], rowCount: params.length ? 1 : 0 };
  });
  const withTransaction = vi.fn(
    async (work: (client: { query: typeof query }) => Promise<unknown>) => work({ query }),
  );
  const repository = new DresscodeNotificationRepository({
    query: read,
    withTransaction,
  } as unknown as DatabaseProvider);
  const client = {
    getContext: vi.fn().mockResolvedValue({
      trip_id: trip,
      source_version: 8,
      cancelled_source_ids: [id(8)],
      notifications: [
        {
          type: 'DRESSCODE_CANCELLED',
          source_id: dress,
          recipient_ids: [user],
          title: 'Trang phục',
          body: 'Hoạt động đã hủy.',
        },
      ],
    }),
    getEligibility: vi.fn().mockResolvedValue({ recipients: [{ user_id: user, eligible: true }] }),
  };
  const service = new DresscodeNotificationService(client, repository);
  const writes = () => query.mock.calls.filter(([sql]) => /^(INSERT|UPDATE|DELETE)/.test(sql));
  return { service, client, repository, query, writes, withTransaction };
}

function creator(type: 'ACTIVITY' | 'PACKING', failLock = false) {
  const at = new Date(Date.now() + 7200000).toISOString();
  const request = {
    actor_user_id: user,
    operation_id: id(5),
    trip_id: trip,
    source_id: activity,
    source_type: type,
    remind_at: new Date(Date.now() + 3600000).toISOString(),
  };
  const steps: string[] = [];
  const rows: Record<string, unknown>[] = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('9224')) steps.push('user lock');
    if (sql.includes('occurrence_key')) {
      if (sql.startsWith('SELECT')) {
        steps.push('replay check');
        return { rows };
      }
      steps.push('insert');
      rows.push({
        ...request,
        id: id(9),
        type,
        status: 'PENDING',
        private_context: JSON.parse(String(params[7])),
        remind_at: new Date(request.remind_at),
        created_at: new Date(),
      });
      return { rows };
    }
    if (sql.includes('activity-reminder:')) {
      steps.push('source lock');
      if (failLock) throw Error('lock timeout');
    }
    if (sql.includes('count(*)')) return { rows: [{ n: 0 }] };
    return { rows: [] };
  });
  const source = vi.fn(async () => {
    steps.push('context');
    return { allowed: true, revision: 7, at };
  });
  const db = {
    withTransaction: async (work: (client: { query: typeof query }) => Promise<unknown>) =>
      work({ query }),
  };
  const service = new ReminderService(
    db as unknown as DatabaseProvider,
    { get: async () => ({ state: 'ACTIVE' }) } as unknown as PriceWatchAccessService,
    { source } as unknown as DeliveryContextClient,
    new ConfigService({ REMINDER_WORKER_ENABLED: 'false' }),
  );
  return { create: () => service.create(request, id(3)), steps, source, query };
}

describe('PlanUpdated activity reminder cancellation', () => {
  it('uses the same lock keys before the Trip read and before cancelling a batch in one query', async () => {
    const c = creator('ACTIVITY');
    const created = await c.create();
    expect(c.steps).toEqual(['user lock', 'replay check', 'source lock', 'context', 'insert']);
    expect(await c.create()).toEqual(created);
    expect(c.steps.slice(5)).toEqual(['user lock', 'replay check']);
    expect(c.source).toHaveBeenCalledTimes(1);
    const createLocks = c.query.mock.calls.filter(([sql]) => sql.includes('activity-reminder:'));
    expect(createLocks).toHaveLength(1);
    const [shared, createParams] = createLocks[0]!;
    expect(createParams).toEqual([trip, [activity]]);
    expect(shared).toContain('pg_advisory_xact_lock_shared(');
    const raw = envelope();
    raw.payload.changed_entities.push({ ...deleteActivity, id: id(2) }, deleteActivity);
    raw.payload.tombstones.push({ ...tombstone, id: id(2) });
    const h = inbox();
    await h.repository.complete(dresscodeNotificationEvent(raw), []);
    const statements = h.query.mock.calls;
    const locks = statements.filter(([sql]) => sql.includes('activity-reminder:'));
    expect(locks).toHaveLength(1);
    const [exclusive, params] = locks[0]!;
    expect(params).toEqual([trip, [id(2), activity]]);
    expect(exclusive).toBe(shared.replace('pg_advisory_xact_lock_shared', 'pg_advisory_xact_lock'));
    expect(exclusive).toContain('SELECT DISTINCT hashtext(activity_id)');
    expect(exclusive).toContain('ORDER BY source_key');
    const lockIndex = statements.indexOf(locks[0]!);
    expect(statements[lockIndex - 1]![0]).toContain('SELECT result FROM inbox_events');
    expect(statements[lockIndex + 1]![0]).toContain('UPDATE reminders');
  });

  it('never reads a stale source or commits an inbox receipt after a lock timeout', async () => {
    const c = creator('ACTIVITY', true);
    await expect(c.create()).rejects.toThrow('lock timeout');
    expect(c.steps).toEqual(['user lock', 'replay check', 'source lock']);
    const h = inbox({ failLock: true });
    await expect(h.repository.complete(dresscodeNotificationEvent(envelope()), [])).rejects.toThrow(
      'lock timeout',
    );
    expect(h.writes()).toEqual([]);
  });

  it('does not take activity locks for packing reminders', async () => {
    const c = creator('PACKING', true);
    await expect(c.create()).resolves.toMatchObject({ source_type: 'PACKING', status: 'PENDING' });
    expect(c.steps).toEqual(['user lock', 'replay check', 'context', 'insert']);
  });

  it('preserves the pre-change fingerprint for mixed and dresscode-only deliveries', () => {
    const mixed = envelope();
    expect(dresscodeNotificationEvent(mixed)).toMatchObject({
      fingerprint: mixedHash,
      deletedActivityIds: [activity],
      changedIds: [activity, dress],
    });
    mixed.payload.changed_entities.reverse();
    expect(dresscodeNotificationEvent(mixed).fingerprint).toBe(mixedHash);
    mixed.payload.changed_entities = [dressChange];
    mixed.payload.tombstones = [];
    expect(dresscodeNotificationEvent(mixed)).toMatchObject({
      fingerprint: dressHash,
      deletedActivityIds: [],
    });
  });

  it('normalizes and deduplicates confirmed activity IDs, independently of typed dresscode IDs', () => {
    const mixed = envelope();
    const second = 'abcdef00-0000-4000-8000-000000000042';
    mixed.payload.changed_entities.push(
      { ...deleteActivity, id: second.toUpperCase() },
      { ...deleteActivity, id: second },
      { ...dressChange, action: 'DELETE' },
      { ...deleteActivity, id: id(9), action: 'UPSERT' },
    );
    mixed.payload.tombstones.push(
      { ...tombstone, id: second },
      { ...tombstone, id: dress, type: 'DRESS_CODE' },
    );
    expect(dresscodeNotificationEvent(mixed).deletedActivityIds).toEqual([activity, second]);
  });

  it.each([
    { changed_entities: [dressChange] },
    { changed_entities: [{ ...deleteActivity, action: 'UPSERT' }] },
    { changed_entities: [{ ...deleteActivity, type: 'PACKING_ITEM' }] },
    { changed_entities: [{ ...deleteActivity, type: 'SELECTED_LOCATION' }] },
    { changed_entities: [deleteActivity, { ...deleteActivity, action: 'UPSERT' }] },
    { tombstones: [] },
    { tombstones: [{ ...tombstone, type: 'DRESS_CODE' }] },
    { tombstones: [{ ...tombstone, id: dress }] },
    { tombstones: [{ ...tombstone, source_version: 7 }] },
    { tombstones: [tombstone, { ...tombstone, source_version: 9 }] },
    { source_version: 7 },
  ])('does not cancel any reminder for unconfirmed or unrelated changes %j', async (patch) => {
    const raw = envelope();
    const event = dresscodeNotificationEvent({ ...raw, payload: { ...raw.payload, ...patch } });
    expect(event.deletedActivityIds).toEqual([]);
    const h = inbox();
    expect(await h.repository.complete(event, [])).toBe('APPLIED');
    expect(h.query.mock.calls.some(([sql]) => sql.includes('activity-reminder:'))).toBe(false);
    expect(h.writes().map(([sql]) => sql.split('(')[0])).toEqual(['INSERT INTO inbox_events']);
  });

  it.each([
    { changed_entities: [{ ...deleteActivity, id: 'not-a-uuid' }] },
    { tombstones: [{ ...tombstone, id: 'not-a-uuid' }] },
    { trip_id: id(9) },
    { plan_version: 9 },
  ])('rejects invalid identifiers and cross-field mismatches %j', (patch) => {
    const raw = envelope();
    expect(() =>
      dresscodeNotificationEvent({ ...raw, payload: { ...raw.payload, ...patch } }),
    ).toThrow(InvalidDresscodeNotificationEvent);
  });

  it('cancels older active reminders in the same trip and commits typed notices with one receipt', async () => {
    const h = inbox();
    const event = dresscodeNotificationEvent(envelope());
    await h.service.process(event);
    expect(h.client.getContext).toHaveBeenCalledTimes(2);
    expect(h.client.getEligibility).toHaveBeenCalledTimes(1);
    expect(h.withTransaction).toHaveBeenCalledTimes(1);
    const writes = h.writes();
    expect(writes.map(([sql]) => sql.match(/^(?:UPDATE|INSERT INTO) (\w+)/)?.[1])).toEqual([
      'reminders',
      'notifications',
      'notifications',
      'inbox_events',
    ]);
    const [sql, params] = writes[0]!;
    expect(params).toEqual([trip, [activity], 8]);
    // Exercise the actual SQL assembled by the repository, including row-scope and lease guards.
    const normalized = sql.replace(/\s+/g, ' ');
    expect(normalized).toContain("SET status='CANCELLED'");
    expect(normalized).toContain('cancelled_at=COALESCE(cancelled_at,clock_timestamp())');
    expect(normalized).toContain(
      'claim_owner=NULL, claim_until=NULL, updated_at=clock_timestamp()',
    );
    expect(normalized.split(' WHERE ')[1]).toBe(
      "trip_id=$1 AND type='ACTIVITY' AND source_id=ANY($2::text[]) AND source_revision < $3 AND status IN ('PENDING','PROCESSING')",
    );
    expect(writes[1]![1]).toEqual([trip, [id(8)]]);
    expect(writes[2]![1]).toEqual([
      [user],
      trip,
      'DRESSCODE_CANCELLED',
      'Trang phục',
      'Hoạt động đã hủy.',
      dress,
      event.eventId,
    ]);
    expect(JSON.parse(String(writes[3]![1]![4]))).toEqual({
      event_hash: mixedHash,
      occurred_at_ms: Date.parse(envelope().occurred_at),
    });
  });

  it('cancels an activity even when there is no associated dresscode or eligible recipient', async () => {
    const raw = envelope();
    raw.payload.changed_entities = [deleteActivity];
    const h = inbox();
    h.client.getContext.mockResolvedValue({ trip_id: trip, source_version: 8, notifications: [] });
    await h.service.process(dresscodeNotificationEvent(raw));
    expect(h.client.getEligibility).not.toHaveBeenCalled();
    expect(h.writes()).toHaveLength(2);
    expect(h.writes()[0]![1]).toEqual([trip, [activity], 8]);
    expect(h.writes()[1]![0]).toContain('INSERT INTO inbox_events');
  });

  it.each([false, true])(
    'does not repeat a historical effect (duplicate at commit %s)',
    async (atCommit) => {
      const h = inbox({ prior: mixedHash, duplicateAtCommit: atCommit });
      await h.service.process(dresscodeNotificationEvent(envelope()));
      expect(h.withTransaction).toHaveBeenCalledTimes(atCommit ? 1 : 0);
      expect(h.client.getContext).toHaveBeenCalledTimes(atCommit ? 2 : 0);
      expect(h.writes()).toEqual([]);
    },
  );

  it('rejects a changed intent with the same event ID before cancelling reminders', async () => {
    const h = inbox({ prior: dressHash, duplicateAtCommit: true });
    await expect(h.service.process(dresscodeNotificationEvent(envelope()))).rejects.toThrow(
      InvalidDresscodeNotificationEvent,
    );
    expect(h.writes()).toEqual([]);
  });

  it('lets a reminder failure abort the inbox transaction before recording success', async () => {
    const h = inbox({ failUpdate: true });
    await expect(h.service.process(dresscodeNotificationEvent(envelope()))).rejects.toThrow(
      'reminder write failed',
    );
    expect(h.writes()).toHaveLength(1);
    expect(h.writes()[0]![0]).toContain('UPDATE reminders');
    await expect(h.withTransaction.mock.results[0]!.value).rejects.toThrow('reminder write failed');
  });

  it('does not record partial effects when typed dresscode authorization fails', async () => {
    const h = inbox();
    h.client.getContext.mockRejectedValueOnce(Error('Trip unavailable'));
    await expect(h.service.process(dresscodeNotificationEvent(envelope()))).rejects.toThrow(
      'Trip unavailable',
    );
    expect(h.withTransaction).not.toHaveBeenCalled();
    expect(h.writes()).toEqual([]);
  });
});
