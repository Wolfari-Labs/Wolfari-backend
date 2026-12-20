import { randomUUID } from 'node:crypto';
import type { DatabaseProvider } from '@wolfari/database';
import { describe, expect, it, vi } from 'vitest';
import type { QueryClient } from '../trip-common';
import { assertDssBounds } from './dss-bounds';
import { DssRouteService } from './dss-route.service';
import { ACCESS_SQL } from './plan.projection';
import { RecommendationService } from './recommendation.service';
import type { TravelClient } from './travel.client';

const trip = randomUUID();
const requester = randomUUID();
const other = randomUUID();
const id = randomUUID();
const date = '2026-12-07';
const access = {
  id: trip,
  plan_version: 4,
  start_at: date + 'T09:00:00+07:00',
  end_at: date + 'T13:00:00+07:00',
  timezone: 'Asia/Ho_Chi_Minh',
  archived_at: null,
  plan_edit_policy: 'SELECTED_MEMBERS',
  role: 'MEMBER',
};
const window = { starts_at: access.start_at, ends_at: access.end_at };
const days = [{ scheduled_date: date, available_windows: [window] }];

function fixture(
  opts: {
    editor?: boolean;
    revoked?: boolean;
    status?: string;
    expired?: boolean;
    expiresDuringUpdate?: boolean;
    reason?: string;
  } = {},
) {
  const row = {
    id,
    trip_id: trip,
    requested_by_user_id: requester,
    status: opts.status ?? 'PREVIEWED',
    expired: !!opts.expired,
    created_at: date + 'T10:00:00Z',
    expires_at: date + 'T10:30:00Z',
    proposal: { scope: { days }, decision: { apply_groups: [{ item_id: 'a'.repeat(24) }] } },
    base_plan_version: 4,
  };
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.startsWith(ACCESS_SQL))
      return { rows: opts.revoked ? [] : [{ ...access, selected_editor: !!opts.editor }] };
    if (sql.startsWith('WITH days')) return { rows: opts.reason ? [{ reason: opts.reason }] : [] };
    if (sql.startsWith('SELECT trip_id FROM recommendation_receipts'))
      return { rows: [{ trip_id: trip }] };
    if (sql.includes('FROM recommendation_receipts')) return { rows: [row] };
    if (sql.startsWith('UPDATE recommendation_receipts')) {
      expect(params).toEqual([id]);
      if (opts.expiresDuringUpdate) return { rows: [] };
      row.status = 'REJECTED';
      return { rows: [row] };
    }
    return { rows: [] };
  });
  const client = { query } as unknown as QueryClient;
  const db = {
    withTransaction: async (work: (tx: QueryClient) => Promise<unknown>) => work(client),
  } as DatabaseProvider;
  const dss = vi.fn();
  const travel = { dss } as unknown as TravelClient;
  const service = new RecommendationService(db, travel);
  const route = new DssRouteService(db, travel);
  const ignore = (actor: string) => service.ignore({ actor_user_id: actor, recommendation_id: id });
  const writes = () => query.mock.calls.filter(([sql]) => /^(UPDATE|INSERT|DELETE)/.test(sql));
  return { client, query, dss, route, ignore, writes };
}

describe('Trip DSS bounds', () => {
  it('checks dated visits, windows and actual time patches together, without touching context', async () => {
    const h = fixture();
    await assertDssBounds(h.client, access, [], [{ type: 'REORDER', activity_ids: [id] }]);
    expect(h.query).not.toHaveBeenCalled();
    await assertDssBounds(
      h.client,
      access,
      [date],
      [
        {
          type: 'CREATE_ACTIVITY',
          candidate_visit_id: id,
          selected_location_id: randomUUID(),
          scheduled_date: '2026-12-08',
          duration_minutes: 20,
        },
        { type: 'SET_TIME', activity_id: id, ...window },
      ],
      { days },
    );
    expect(h.query).toHaveBeenCalledTimes(1);
    expect(h.query.mock.calls[0]![1]).toEqual([
      [date, '2026-12-08'],
      access.timezone,
      access.start_at,
      access.end_at,
      [window.starts_at, window.starts_at],
      [window.ends_at, window.ends_at],
      [date, null],
    ]);
  });

  it.each(['OUTSIDE_TRIP', 'INVALID_AVAILABLE_WINDOWS'])(
    'rejects %s before Travel',
    async (reason) => {
      const h = fixture({ reason });
      const request = {
        expected_plan_version: 4,
        travel_mode: 'DRIVING',
        apply_mode: 'ORDER_ONLY',
        days: [{ ...days[0], requested: [{ activity_id: id }] }],
      };
      await expect(
        h.route.preview(
          { actor_user_id: requester, trip_id: trip, request_json: JSON.stringify(request) },
          randomUUID(),
          Date.now() + 8000,
        ),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', status: 400, details: { reason } });
      expect(h.dss).not.toHaveBeenCalled();
      expect(h.writes()).toEqual([]);
    },
  );

  it('requires a new preview when a previously valid decision is now outside the trip', async () => {
    const h = fixture({ reason: 'OUTSIDE_TRIP' });
    await expect(
      assertDssBounds(h.client, access, [], [], { days, recheck: true }),
    ).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      status: 409,
      details: { reason: 'NEW_PREVIEW_REQUIRED' },
    });
  });
});

describe('Ignore route-order', () => {
  it.each([
    [requester, false],
    [other, true],
  ] as const)(
    'allows the requester or a current editor and is idempotent',
    async (actor, editor) => {
      const h = fixture({ editor });
      const first = await h.ignore(actor);
      expect(first).toMatchObject({
        id,
        type: 'ROUTE_ORDER',
        status: 'REJECTED',
        can_apply: false,
      });
      expect(await h.ignore(actor)).toEqual(first);
      expect(h.writes()).toHaveLength(1);
      const sql = h.query.mock.calls.map(([text]) => text);
      const tripLock = sql.findIndex(
        (s) => s.includes('FROM trips WHERE') && s.includes('FOR UPDATE'),
      );
      const memberLock = sql.findIndex((s) => s.includes('FOR UPDATE OF m'));
      const receiptLock = sql.findIndex(
        (s) => s.includes('FROM recommendation_receipts') && s.includes('FOR UPDATE'),
      );
      expect(tripLock).toBeGreaterThanOrEqual(0);
      expect(memberLock).toBeGreaterThan(tripLock);
      expect(receiptLock).toBeGreaterThan(memberLock);
    },
  );

  it('checks current access and ownership even on a replay', async () => {
    for (const status of ['PREVIEWED', 'REJECTED']) {
      const h = fixture({ status });
      await expect(h.ignore(other)).rejects.toMatchObject({ status: 403 });
      expect(h.writes()).toEqual([]);
    }
    const left = fixture({ revoked: true, status: 'REJECTED' });
    await expect(left.ignore(requester)).rejects.toMatchObject({ status: 404 });
    expect(left.writes()).toEqual([]);
  });

  it.each([
    { status: 'APPLIED', reason: 'APPLIED' },
    { status: 'EXPIRED', reason: 'EXPIRED' },
    { expired: true, reason: 'EXPIRED' },
    { expiresDuringUpdate: true, reason: 'EXPIRED' },
  ])('refuses a consumed or expired preview %j', async (options) => {
    const h = fixture(options);
    await expect(h.ignore(requester)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      status: 409,
      details: { reason: options.reason },
    });
  });
});
