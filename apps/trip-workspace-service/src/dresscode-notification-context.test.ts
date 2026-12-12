import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { DatabaseProvider } from '@wolfari/database';
import { DresscodeNotificationContextService } from './dresscode-notification-context';

const trip = randomUUID(),
  user = randomUUID(),
  audit = randomUUID(),
  proposal = randomUUID();
const row = (action = 'DECISION_CONFIRMED') => ({
  id: audit,
  proposal_id: proposal,
  action,
  created_at: new Date(),
  details: {},
  status: 'CONFIRMED',
  has_active_decision: true,
});
function setup(rows = [row()], tripRow: unknown = { plan_version: 8, archived_at: null }) {
  const query = vi.fn(async (sql: string) => ({
    rows: sql.includes('SELECT plan_version')
      ? tripRow
        ? [tripRow]
        : []
      : sql.includes('SELECT a.id,a.proposal_id')
        ? rows
        : sql.includes('FROM trip_members')
          ? [{ user_id: user }]
          : [],
  }));
  return {
    query,
    service: new DresscodeNotificationContextService({
      withTransaction: async (work: (client: unknown) => unknown) => work({ query }),
    } as unknown as DatabaseProvider),
  };
}
describe('Trip dresscode notification authorization context', () => {
  it('uses exact committed version and current membership without leaking instructions', async () => {
    const h = setup();
    const result = await h.service.get({ tripId: trip, sourceVersion: 8 });
    expect(result.notifications).toMatchObject([
      { source_id: audit, type: 'DRESSCODE_CONFIRMED', recipient_ids: [user] },
    ]);
    expect(
      h.query.mock.calls.find(([sql]) => sql.includes('SELECT a.id,a.proposal_id'))?.[0],
    ).toContain('a.plan_version=$2');
    const membershipSql = h.query.mock.calls.find(([sql]) =>
      sql.includes('FROM trip_members'),
    )?.[0];
    expect(membershipSql).toContain('m.left_at IS NULL');
    expect(membershipSql).toContain('m.joined_at<=$2');
  });
  it('suppresses archived, deleted and superseded decisions', async () => {
    for (const tripRow of [null, { plan_version: 8, archived_at: new Date() }]) {
      const result = await setup([row()], tripRow).service.get({ tripId: trip, sourceVersion: 8 });
      expect(result.notifications).toEqual([]);
    }
    expect(
      (
        await setup([{ ...row(), has_active_decision: false }]).service.get({
          tripId: trip,
          sourceVersion: 8,
        })
      ).notifications,
    ).toEqual([]);
  });
  it('retries a future revision and requires a valid Automation transport hint', async () => {
    await expect(setup().service.get({ tripId: trip, sourceVersion: 9 })).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
    await expect(
      setup().service.get({ tripId: trip, sourceVersion: 8, changedIds: ['invalid'] }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
  it('only addresses the snapshotted poll electorate while the poll remains open', async () => {
    const poll = randomUUID();
    const h = setup([{ ...row('POLL_OPENED'), status: 'VOTING', details: { poll_id: poll } }]);
    expect((await h.service.get({ tripId: trip, sourceVersion: 8 })).notifications[0]?.type).toBe(
      'DRESSCODE_POLL_OPENED',
    );
    expect(h.query.mock.calls.find(([sql]) => sql.includes('FROM trip_members'))?.[0]).toContain(
      "poll.status='OPEN'",
    );
    expect(h.query.mock.calls.find(([sql]) => sql.includes('FROM trip_members'))?.[0]).toContain(
      'dresscode_poll_electorate',
    );
  });
  it('retains a cancellation notice after the activity-specific decision has stopped', async () => {
    const h = setup([
      { ...row('ACTIVITY_CANCELLED'), status: 'CANCELLED', has_active_decision: false },
    ]);
    expect((await h.service.get({ tripId: trip, sourceVersion: 8 })).notifications[0]?.type).toBe(
      'DRESSCODE_CANCELLED',
    );
  });
  it('rechecks the source at delivery time, including poll deadline and current membership', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ allowed: false }] });
    const service = new DresscodeNotificationContextService({
      query,
      withTransaction: async (work: (client: unknown) => unknown) => work({ query }),
    } as unknown as DatabaseProvider);
    expect(
      (await service.get({ tripId: trip, sourceId: audit, recipientUserId: user })).allowed,
    ).toBe(false);
    const sql = query.mock.calls[0]![0] as string;
    expect(sql).toContain('poll.closes_at>clock_timestamp()');
    expect(sql).toContain('m.left_at IS NULL');
    expect(sql).toContain("d.id::text=a.details->>'decision_id'");
    query.mockResolvedValue({ rows: [{ allowed: true }] });
    expect(
      (await service.get({ tripId: trip, sourceId: audit, recipientUserId: user })).allowed,
    ).toBe(true);
  });
  it('checks typed sources after a legacy miss and keeps the legacy authorization shortcut', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ allowed: false }] });
    const typedQuery = vi.fn().mockResolvedValue({ rows: [{ allowed: true }] });
    const withTransaction = vi.fn(async (work: (client: unknown) => unknown) =>
      work({ query: typedQuery }),
    );
    const service = new DresscodeNotificationContextService({
      query,
      withTransaction,
    } as unknown as DatabaseProvider);
    expect(
      (await service.get({ tripId: trip, sourceId: audit, recipientUserId: user })).allowed,
    ).toBe(true);
    expect(withTransaction).toHaveBeenCalledTimes(1);
    expect(typedQuery.mock.calls[0]?.[1]).toEqual([
      trip,
      audit,
      user,
      [
        'DRESSCODE_V11_DECIDE',
        'DRESSCODE_V11_OPEN_POLL',
        'DRESSCODE_V11_SET_SESSION',
        'DRESSCODE_V11_CONTEXT_CHANGED',
      ],
    ]);

    query.mockResolvedValue({ rows: [{ allowed: true }] });
    expect(
      (await service.get({ tripId: trip, sourceId: audit, recipientUserId: user })).allowed,
    ).toBe(true);
    expect(withTransaction).toHaveBeenCalledTimes(1);
  });
});
