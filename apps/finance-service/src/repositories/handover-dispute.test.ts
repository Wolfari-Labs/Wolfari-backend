import { describe, expect, it, vi } from 'vitest';
import { HandoverRepository, type HandoverWriteCommand } from './handover.repository';

const fundId = '10000000-0000-4000-8000-000000000001';
const tripId = '10000000-0000-4000-8000-000000000002';
const lan = '10000000-0000-4000-8000-000000000003';
const binh = '10000000-0000-4000-8000-000000000004';
const handoverId = '10000000-0000-4000-8000-000000000005';
const operationId = '10000000-0000-4000-8000-000000000006';
const owner = '10000000-0000-4000-8000-000000000007';

/** One handover in memory; the audit log decides whether a confirmation is outstanding. */
function setup() {
  let row: Record<string, unknown> = {
    id: handoverId,
    fund_id: fundId,
    old_holder_user_id: lan,
    new_holder_user_id: binh,
    nominated_by_user_id: owner,
    status: 'ACCEPTED',
    version: 2,
    snapshot_finance_version: 7,
    snapshot: null,
    accepted_at: '2026-11-30T10:00:00.000Z',
    old_holder_confirmed_at: null,
    new_holder_confirmed_at: null,
    completed_at: null,
    cancelled_at: null,
    cancellation_reason: null,
    created_at: '2026-11-30T10:00:00.000Z',
    updated_at: '2026-11-30T10:00:00.000Z',
  };
  const audit: {
    action: unknown;
    to: number;
    details: Record<string, unknown>;
    reason: unknown;
  }[] = [];
  const writes: string[] = [];
  const latest = (action: string) =>
    Math.max(0, ...audit.filter((item) => item.action === action).map((item) => item.to));
  const capture = { snapshot: { current_balance: '800000' }, fingerprint_source: {} };
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    if (/^\s*(INSERT|UPDATE)/.test(sql)) writes.push(sql);
    if (sql.startsWith('SELECT holder_user_id'))
      return { rows: [{ holder_user_id: lan, status: 'OPEN', finance_version: 7 }] };
    if (sql.includes('fingerprint_source')) return { rows: [capture] };
    if (sql.includes('AS confirmation_outstanding')) {
      const outstanding = latest('CONFIRM_HOLDER_HANDOVER') > latest('DISPUTE_HOLDER_HANDOVER');
      return { rows: [{ ...row, confirmation_outstanding: outstanding }] };
    }
    if (sql.startsWith('UPDATE fund_holder_handovers')) {
      row = { ...row, version: Number(row.version) + 1 };
      if (sql.includes("status='CANCELLED'")) row.status = 'CANCELLED';
      else if (sql.includes("status='ACCEPTED'"))
        row = {
          ...row,
          snapshot: JSON.parse(String(values[2])),
          old_holder_confirmed_at: null,
          new_holder_confirmed_at: null,
        };
      else if (sql.includes('CASE WHEN'))
        row[values[1] ? 'old_holder_confirmed_at' : 'new_holder_confirmed_at'] =
          '2026-11-30T11:00:00.000Z';
      else row = { ...row, old_holder_confirmed_at: null, new_holder_confirmed_at: null };
      return { rows: [row] };
    }
    if (sql.includes('INSERT INTO finance_audit_logs'))
      audit.push({
        action: values[2],
        to: Number(values[5]),
        details: JSON.parse(String(values[7])),
        reason: values[8],
      });
    return { rows: [], rowCount: 1 };
  });
  const run = async (scope: HandoverWriteCommand['scope'], actor: string, reason?: string) =>
    (
      await new HandoverRepository({ query } as never).execute(
        { query } as never,
        {
          scope,
          fundId,
          handoverId,
          tripId,
          operationId,
          actor,
          hash: 'a'.repeat(64),
          body: {
            expectedVersion: Number(row.version),
            expectedFinanceVersion: 7,
            expectedSnapshotFinanceVersion: 7,
            reason,
          },
        } as never,
        {
          actorUserId: actor,
          ownerUserId: owner,
          activeMemberUserIds: new Set([lan, binh, owner]),
          tripArchived: false,
        },
        operationId,
      )
    ).handover!;
  return { run, audit, writes };
}

describe('cancelling and disputing a handover', () => {
  it('keeps cancel locked through a refresh until a party disputes the confirmation', async () => {
    const s = setup();
    await s.run('REFRESH_HOLDER_HANDOVER', owner);
    expect(await s.run('CONFIRM_HOLDER_HANDOVER', lan)).toMatchObject({
      status: 'ACCEPTED',
      confirmation_outstanding: true,
    });
    const refreshed = await s.run('REFRESH_HOLDER_HANDOVER', binh);
    expect(refreshed.old_holder_confirmed_at).toBeUndefined();
    expect(refreshed.confirmation_outstanding).toBe(true);
    for (const actor of [owner, lan, binh])
      await expect(s.run('CANCEL_HOLDER_HANDOVER', actor, 'Thôi')).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
        reason: 'HANDOVER_CONFIRMED',
      });
    const writes = s.writes.length;
    const disputed = await s.run('DISPUTE_HOLDER_HANDOVER', binh, 'Chưa nhận được tiền');
    expect(disputed).toMatchObject({
      status: 'ACCEPTED',
      confirmation_outstanding: false,
      finance_version: 7,
      version: Number(refreshed.version) + 1,
    });
    const written = s.writes.slice(writes);
    expect(written.some((sql) => /UPDATE funds|fund_transactions/.test(sql))).toBe(false);
    expect(s.audit.at(-1)).toMatchObject({
      action: 'DISPUTE_HOLDER_HANDOVER',
      reason: 'Chưa nhận được tiền',
      details: { reason: 'Chưa nhận được tiền' },
    });
    expect((await s.run('CANCEL_HOLDER_HANDOVER', owner, 'Thôi')).status).toBe('CANCELLED');
  });
  it('locks cancel again when a party confirms after a dispute', async () => {
    const s = setup();
    await s.run('REFRESH_HOLDER_HANDOVER', owner);
    await s.run('CONFIRM_HOLDER_HANDOVER', binh);
    await s.run('DISPUTE_HOLDER_HANDOVER', lan, 'Tôi chưa giao tiền');
    await expect(s.run('DISPUTE_HOLDER_HANDOVER', lan, 'Lần nữa')).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    await s.run('CONFIRM_HOLDER_HANDOVER', lan);
    await expect(s.run('CANCEL_HOLDER_HANDOVER', binh, 'Thôi')).rejects.toMatchObject({
      reason: 'HANDOVER_CONFIRMED',
    });
  });
  it('writes who cancelled and why where the Fund history reads it', async () => {
    const s = setup();
    await s.run('CANCEL_HOLDER_HANDOVER', binh, 'Không tiếp nhận lúc này');
    expect(s.audit).toMatchObject([
      {
        action: 'CANCEL_HOLDER_HANDOVER',
        reason: 'Không tiếp nhận lúc này',
        details: { reason: 'Không tiếp nhận lúc này' },
      },
    ]);
    const other = setup();
    await other.run('REFRESH_HOLDER_HANDOVER', owner);
    expect(other.audit[0]!.reason).toBeNull();
  });
});
