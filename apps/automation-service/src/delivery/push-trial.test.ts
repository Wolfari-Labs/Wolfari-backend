import { ConfigService } from '@nestjs/config';
import { readPushScope } from '@wolfari/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PushDeliveryService, tokenHash } from './push-delivery.service';
import { rolloutStart } from './push-scope';

const user = '44444444-0000-4000-8000-000000000001';
const startedAt = '2026-12-28T02:00:00Z';
const token = 'ExponentPushToken[fixture_scoped]';
const all = {
  PUSH_DELIVERY_MODE: 'all',
  PUSH_TRIAL_USER_ID: '',
  PUSH_TRIAL_STARTED_AT: '',
  PUSH_DELIVERY_STARTED_AT: '2099-01-01T00:00:00Z',
};
const settings = {
  PUSH_DELIVERY_ENABLED: 'true',
  PUSH_DELIVERY_MODE: 'trial',
  PUSH_TRIAL_USER_ID: user,
  PUSH_TRIAL_STARTED_AT: startedAt,
  EXPO_PUSH_ACCESS_TOKEN: 'fixture-credential',
};

function setup(overrides = {}, current = true, recipient = user) {
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    expect(values).not.toContain(settings.EXPO_PUSH_ACCESS_TOKEN);
    if (sql.includes('AS started_ms')) return { rows: [{ started_ms: Date.parse(startedAt) }] };
    if (sql.startsWith('SELECT * FROM notification_deliveries'))
      return {
        rows: [
          {
            id: 'delivery',
            notification_id: 'notice',
            provider_reference: null,
            attempt_count: 1,
            private_context: { device_id: 'device', token_hash: tokenHash(token) },
          },
        ],
      };
    if (sql.startsWith('SELECT n.user_id'))
      return {
        rows: [
          {
            user_id: recipient,
            device_user_id: recipient,
            session_family_id: 'family',
            trip_id: 'not-for-the-recipient',
            type: 'TRIP_INVITATION',
            status: 'AVAILABLE',
            token,
            active: true,
          },
        ],
      };
    if (sql.startsWith('SELECT 1 FROM notification_deliveries'))
      return { rows: current ? [{}] : [] };
    return { rows: [] };
  });
  const send = vi.fn(async () => Response.json({ data: { status: 'ok', id: 'ticket' } }));
  vi.stubGlobal('fetch', send);
  const service = new PushDeliveryService(
    { query, withTransaction: (work: (db: unknown) => unknown) => work({ query }) } as never,
    { eligible: async () => true } as never,
    { getPreference: async () => ({ push_enabled: true, group_overrides: {} }) } as never,
    new ConfigService({ ...settings, ...overrides }),
  );
  return { service, send, query };
}

afterEach(() => vi.unstubAllGlobals());

describe('closed push audience', () => {
  it.each([
    { PUSH_DELIVERY_ENABLED: 'false' },
    { PUSH_DELIVERY_MODE: '' },
    { PUSH_DELIVERY_MODE: 'typo' },
    { PUSH_DELIVERY_MODE: 'all' },
    { ...all, PUSH_DELIVERY_STARTED_AT: '' },
    { ...all, PUSH_DELIVERY_STARTED_AT: '2026-04-31T12:00:00Z' },
    { ...all, PUSH_DELIVERY_STARTED_AT: '2026-12-28T12:00:00+07:00' },
    { ...all, PUSH_TRIAL_USER_ID: user },
    { ...all, PUSH_TRIAL_STARTED_AT: startedAt },
    { PUSH_DELIVERY_STARTED_AT: startedAt },
    { PUSH_TRIAL_USER_ID: '' },
    { PUSH_TRIAL_USER_ID: user + ',' + user },
    { PUSH_TRIAL_STARTED_AT: '' },
    { PUSH_TRIAL_STARTED_AT: '2026-02-30T02:00:00Z' },
    { PUSH_TRIAL_STARTED_AT: '2026-12-28T02:00:00' },
    { EXPO_PUSH_ACCESS_TOKEN: '' },
  ])('does not enqueue, claim or send with invalid or disabled config %o', async (overrides) => {
    const { service, query, send } = setup(overrides);
    await service.enqueue();
    await service.runOnce();
    expect(query).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('requires a separate all-user cutoff with both trial fields removed', () => {
    expect(readPushScope('all', '', undefined, startedAt)).toEqual({ mode: 'all', startedAt });
    expect(readPushScope('all', '', undefined)).toBeUndefined();
    expect(readPushScope(undefined, undefined, undefined)).toBeUndefined();
    expect(readPushScope('all', user, '')).toBeUndefined();
    expect(readPushScope('all', '', startedAt)).toBeUndefined();
    expect(readPushScope('trial', user, '2026-12-28T02:00:00.123Z')).toMatchObject({
      userId: user,
    });
  });

  it('enforces the all-user cutoff at enqueue, claim and dispatch even for retries', async () => {
    const { service, send, query } = setup(all, false);
    await service.runOnce();
    const checks = query.mock.calls.filter(([sql]) => sql.includes('occurred_at_ms'));
    expect(checks).toHaveLength(3);
    for (const [sql, args] of checks) {
      expect(args?.slice(0, 2)).toEqual([null, all.PUSH_DELIVERY_STARTED_AT]);
      expect(sql).toContain('r.remind_at BETWEEN');
      expect(sql).toContain('o.observed_at BETWEEN');
      expect(sql).toContain('earliest_at_ms');
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('anchors each restart to one shared database instant, even with a stale configuration', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ started_ms: '1800000000123' }] })
      .mockResolvedValueOnce({ rows: [{ started_ms: '1800001000123' }] });
    const db = { query } as never;
    await expect(rolloutStart(db, startedAt)).rejects.toThrow('PUSH_CLOCK_UNAVAILABLE');
    const first = new Date(1800000000123).toISOString();
    expect(await Promise.all([rolloutStart(db, startedAt), rolloutStart(db, startedAt)])).toEqual([
      first,
      first,
    ]);
    expect(await rolloutStart(db, all.PUSH_DELIVERY_STARTED_AT)).toBe(all.PUSH_DELIVERY_STARTED_AT);
    expect(await rolloutStart({ query } as never, startedAt)).toBe(
      new Date(1800001000123).toISOString(),
    );
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('applies account and original date predicates to enqueue, claim and final recheck', async () => {
    const { service, query, send } = setup();
    await service.runOnce();
    const checks = query.mock.calls.filter(([sql]) => sql.includes('occurred_at_ms'));
    expect(checks).toHaveLength(3);
    for (const [sql, args] of checks) {
      expect(sql).toContain("e.event_type='MemberInvited'");
      expect(sql).toContain('n.user_id=$1::uuid');
      expect(args?.slice(0, 2)).toEqual([user, startedAt]);
    }
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.stringify(send.mock.calls)).not.toContain('not-for-the-recipient');
  });

  it('does not call Expo if the claim or device changed during validation', async () => {
    const { service, send } = setup({}, false);
    await service.runOnce();
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects another user even when handed a stale retry job', async () => {
    const { service, send } = setup({}, true, '44444444-0000-4000-8000-000000000002');
    await service.runOnce();
    expect(send).not.toHaveBeenCalled();
  });
});
