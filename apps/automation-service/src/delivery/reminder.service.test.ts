import { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PriceWatchAccessService } from '../price-watch/price-watch-access.service';
import type { DeliveryContextClient } from './delivery-context.client';
import { PushDeliveryService, tokenHash } from './push-delivery.service';
import { REMINDER_GRACE_MS, ReminderService, reminderView } from './reminder.service';

const at = '2027-01-10T02:00:00.000Z';
const user = '44444444-0000-4000-8000-000000000001';
const trip = '22222222-0000-4000-8000-000000000001';
const item = '66666666-0000-4000-8000-000000000001';
type Row = Parameters<typeof reminderView>[0];

beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => void vi.useRealTimers());

function worker(options: {
  type?: 'ACTIVITY' | 'PACKING';
  now: number;
  lead?: number;
  source?: { allowed: boolean; at: string | null } | Error;
  eligible?: boolean;
}) {
  vi.setSystemTime(options.now);
  const row = {
    id: '99999999-0000-4000-8000-000000000001',
    user_id: user,
    trip_id: trip,
    type: options.type ?? 'ACTIVITY',
    source_id: item,
    remind_at: new Date(Date.parse(at) - (options.lead ?? 0)),
    status: 'PENDING',
    attempt_count: 0,
    private_context: { source_at: at },
    claim_owner: null,
    last_error: null,
    created_at: new Date('2027-01-01T00:00:00Z'),
  } as unknown as Row;
  const notices = new Map<unknown, unknown[]>();
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('LIMIT 4 FOR UPDATE'))
      return { rows: row.status === 'PENDING' ? [{ ...row }] : [] };
    if (sql.startsWith('SELECT * FROM reminders WHERE id=')) return { rows: [{ ...row }] };
    if (sql.includes("SET status='PROCESSING'"))
      Object.assign(row, { status: 'PROCESSING', claim_owner: params[1] });
    else if (sql.includes("SET status='SENT'")) Object.assign(row, { status: 'SENT' });
    else if (sql.includes("SET status='CANCELLED'"))
      Object.assign(row, { status: 'CANCELLED', last_error: params[2] });
    else if (sql.includes('INSERT INTO notifications') && !notices.has(params[6]))
      notices.set(params[6], params);
    return { rows: [] };
  });
  const source =
    options.source instanceof Error
      ? vi.fn().mockRejectedValue(options.source)
      : vi.fn().mockResolvedValue({ allowed: true, at, revision: 3, ...options.source });
  const service = new ReminderService(
    {
      query,
      withTransaction: (work: (client: unknown) => unknown) => work({ query }),
    } as unknown as DatabaseProvider,
    {} as PriceWatchAccessService,
    { source, eligible: async () => options.eligible ?? true } as unknown as DeliveryContextClient,
    new ConfigService({}),
  );
  return { service, row, notices };
}

describe('ReminderService delivery time', () => {
  it.each(['ACTIVITY', 'PACKING'] as const)(
    'sends an at-time %s reminder that is picked up after the item began',
    async (type) => {
      for (const late of [0, 1, 3_000, 150_000, REMINDER_GRACE_MS]) {
        const w = worker({ type, now: Date.parse(at) + late });
        await w.service.runOnce();
        expect(w.row.status, `${late} ms late`).toBe('SENT');
        expect([...w.notices.values()][0]?.[2]).toBe(`${type}_REMINDER`);
      }
    },
  );

  it('creates one notification when the same reminder runs again', async () => {
    const w = worker({ now: Date.parse(at) + 1_000 });
    await w.service.runOnce();
    w.row.status = 'PENDING';
    await w.service.runOnce();
    expect(w.row.status).toBe('SENT');
    expect(w.notices.size).toBe(1);
  });

  it.each([
    ['too late', { now: Date.parse(at) + REMINDER_GRACE_MS + 1 }, 'TOO_LATE', 'TOO_LATE'],
    [
      'too late with a lead time',
      { now: Date.parse(at) + REMINDER_GRACE_MS + 1, lead: 900_000 },
      'TOO_LATE',
      'TOO_LATE',
    ],
    [
      'done or archived',
      { now: Date.parse(at) + 1, source: { allowed: false, at } },
      'SOURCE_CHANGED_OR_UNAVAILABLE',
      'SOURCE_CHANGED',
    ],
    [
      'moved, even when it is also late',
      {
        now: Date.parse(at) + REMINDER_GRACE_MS * 2,
        source: { allowed: true, at: '2027-01-10T05:00:00.000Z' },
      },
      'SOURCE_CHANGED_OR_UNAVAILABLE',
      'SOURCE_CHANGED',
    ],
    [
      'deleted, or the reader left the Trip',
      { now: Date.parse(at) + 1, source: Object.assign(new Error('missing'), { code: 5 }) },
      'ACCESS_REVOKED',
      'SOURCE_UNAVAILABLE',
    ],
    [
      'account no longer eligible',
      { now: Date.parse(at) + 1, eligible: false },
      'ACCESS_REVOKED',
      'SOURCE_UNAVAILABLE',
    ],
  ])('cancels a reminder that is %s', async (_name, options, stored, shown) => {
    const w = worker(options);
    await w.service.runOnce();
    expect(w.notices.size).toBe(0);
    expect(w.row).toMatchObject({ status: 'CANCELLED', last_error: stored });
    expect(reminderView(w.row).cancel_reason).toBe(shown);
  });

  it('gives a reason only for a cancellation it can explain', () => {
    const { row } = worker({ now: Date.parse(at) });
    const view = (status: string, last_error: string | null) =>
      reminderView({ ...row, status, last_error }).cancel_reason;
    expect(view('CANCELLED', 'USER_CANCELLED')).toBe('USER_CANCELLED');
    expect(view('CANCELLED', 'SOURCE_DELETED')).toBe('SOURCE_UNAVAILABLE');
    expect(view('CANCELLED', null)).toBeNull();
    expect(view('PROCESSING', 'CONTEXT_UNAVAILABLE')).toBeNull();
  });
});

describe('push of an at-time reminder', () => {
  afterEach(() => void vi.unstubAllGlobals());
  const expoToken = 'ExponentPushToken[fixture_reminder]';
  async function push(now: number, reference: string | null = null) {
    vi.setSystemTime(now);
    const updates: unknown[][] = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('AS started_ms')) return { rows: [{ started_ms: Date.parse(at) - 60_000 }] };
      if (sql.startsWith('SELECT 1 FROM notification_deliveries')) return { rows: [{}] };
      if (sql.includes('FROM notification_deliveries WHERE'))
        return {
          rows: [
            {
              id: 'delivery',
              notification_id: 'notice',
              provider_reference: reference,
              attempt_count: 0,
              private_context: { device_id: 'device', token_hash: tokenHash(expoToken) },
            },
          ],
        };
      if (sql.includes('FROM notifications n'))
        return {
          rows: [
            {
              user_id: user,
              trip_id: trip,
              type: 'ACTIVITY_REMINDER',
              source_id: 'reminder',
              status: 'AVAILABLE',
              read_at: null,
              token: expoToken,
              active: true,
              device_user_id: user,
              session_family_id: 'family',
            },
          ],
        };
      if (sql.includes('FROM reminders'))
        return {
          rows: [
            { source_id: item, type: 'ACTIVITY', status: 'SENT', private_context: { source_at: at } },
          ],
        };
      if (params.length > 2 || sql.includes("status='SENT'")) updates.push([sql, ...params]);
      return { rows: [] };
    });
    const fetched = vi.fn(async () =>
      Response.json(
        reference
          ? { data: { [reference]: { status: 'ok' } } }
          : { data: { status: 'ok', id: 'ticket' } },
      ),
    );
    vi.stubGlobal('fetch', fetched);
    const service = new PushDeliveryService(
      {
        query,
        withTransaction: (work: (client: unknown) => unknown) => work({ query }),
      } as unknown as DatabaseProvider,
      {
        source: async () => ({ allowed: true, at, revision: 1 }),
        eligible: async () => true,
      } as unknown as DeliveryContextClient,
      { getPreference: async () => ({ push_enabled: true, group_overrides: {} }) } as never,
      new ConfigService({
        PUSH_DELIVERY_ENABLED: 'true',
        PUSH_DELIVERY_MODE: 'all',
        PUSH_DELIVERY_STARTED_AT: new Date(Date.parse(at) - 60_000).toISOString(),
        EXPO_PUSH_ACCESS_TOKEN: 'test',
      }),
    );
    await service.runOnce();
    return { fetched, last: updates.at(-1)! };
  }

  it('is sent within the grace period and refused after it', async () => {
    const sent = await push(Date.parse(at) + 5_000);
    expect(sent.fetched).toHaveBeenCalledOnce();
    expect(sent.last).toContain('ticket');
    const late = await push(Date.parse(at) + REMINDER_GRACE_MS + 1);
    expect(late.fetched).not.toHaveBeenCalled();
    expect(late.last).toContain('TOO_LATE');
  });

  it('still reads the receipt of a push sent in time', async () => {
    const receipt = await push(Date.parse(at) + REMINDER_GRACE_MS * 2, 'ticket');
    expect(receipt.last[0]).toContain("status='SENT'");
  });
});
