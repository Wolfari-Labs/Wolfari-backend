import { ConfigService } from '@nestjs/config';
import { readPushScope } from '@wolfari/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PushDeliveryService, tokenHash } from './push-delivery.service';

const user = '44444444-0000-4000-8000-000000000001';
const startedAt = '2026-12-28T02:00:00Z';
const token = 'ExponentPushToken[fixture_scoped]';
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

  it('only accepts all explicitly with both scope fields removed', () => {
    expect(readPushScope('all', '', undefined)).toEqual({ mode: 'all' });
    expect(readPushScope(undefined, undefined, undefined)).toBeUndefined();
    expect(readPushScope('all', user, '')).toBeUndefined();
    expect(readPushScope('all', '', startedAt)).toBeUndefined();
    expect(readPushScope('trial', user, '2026-12-28T02:00:00.123Z')).toMatchObject({
      userId: user,
    });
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
