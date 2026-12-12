import { describe, expect, it, vi } from 'vitest';
import { storedFinanceEvent } from '../outbox/finance-outbox.event';
import { HandoverRepository } from './handover.repository';
import type { HandoverRow } from '../projections/handover-response';

const fundId = '10000000-0000-4000-8000-000000000001';
const tripId = '10000000-0000-4000-8000-000000000002';
const ownerId = '10000000-0000-4000-8000-000000000003';
const nomineeId = '10000000-0000-4000-8000-000000000004';
const handoverId = '10000000-0000-4000-8000-000000000005';
const operationId = '10000000-0000-4000-8000-000000000006';
const correlationId = '10000000-0000-4000-8000-000000000007';
const row: HandoverRow = {
  id: handoverId,
  fund_id: fundId,
  old_holder_user_id: ownerId,
  new_holder_user_id: nomineeId,
  nominated_by_user_id: ownerId,
  status: 'NOMINATED',
  version: 1,
  snapshot_finance_version: null,
  snapshot: null,
  accepted_at: null,
  old_holder_confirmed_at: null,
  new_holder_confirmed_at: null,
  completed_at: null,
  cancelled_at: null,
  cancellation_reason: null,
  created_at: '2026-11-30T10:00:00.000Z',
  updated_at: '2026-11-30T10:00:00.000Z',
};

describe('handover nomination notification outbox', () => {
  it('persists an actionable event in the same transaction as the new handover', async () => {
    const calls: Array<{ sql: string; values?: unknown[] }> = [];
    const client = {
      query: vi.fn(async (sql: string, values?: unknown[]) => {
        calls.push({ sql, values });
        if (sql.includes('FROM funds'))
          return { rows: [{ holder_user_id: ownerId, status: 'OPEN', finance_version: 7 }] };
        if (sql.startsWith('SELECT id FROM fund_holder_handovers'))
          return { rows: [], rowCount: 0 };
        if (sql.startsWith('INSERT INTO fund_holder_handovers'))
          return { rows: [row], rowCount: 1 };
        return { rows: [], rowCount: 1 };
      }),
    };
    const result = await new HandoverRepository(client as never).execute(
      client as never,
      {
        scope: 'CREATE_HOLDER_HANDOVER',
        fundId,
        tripId,
        operationId,
        actor: ownerId,
        hash: 'a'.repeat(64),
        body: { newHolderUserId: nomineeId, expectedFinanceVersion: 7 },
      },
      {
        actorUserId: ownerId,
        ownerUserId: ownerId,
        activeMemberUserIds: new Set([ownerId, nomineeId]),
        tripArchived: false,
      },
      correlationId,
    );
    expect(result.handover?.id).toBe(handoverId);
    const outbox = calls.filter((call) => call.sql.includes('INSERT INTO outbox_events'));
    expect(outbox).toHaveLength(1);
    const values = outbox[0]!.values!;
    expect(outbox[0]!.sql).toContain("'HolderHandoverRequested',2");
    expect(values.slice(1)).toEqual([
      fundId,
      7,
      correlationId,
      JSON.stringify({
        fund_id: fundId,
        trip_id: tripId,
        handover_id: handoverId,
        finance_version: 7,
      }),
      operationId,
      tripId,
      ownerId,
    ]);
    expect(
      storedFinanceEvent({
        event_id: values[0] as string,
        event_type: 'HolderHandoverRequested',
        schema_version: 2,
        occurred_at: row.created_at,
        producer: 'Finance',
        aggregate_type: 'Fund',
        aggregate_id: fundId,
        aggregate_version: 7,
        correlation_id: correlationId,
        causation_id: null,
        operation_id: operationId,
        trip_id: tripId,
        actor_user_id: ownerId,
        system_actor: null,
        payload: JSON.parse(values[4] as string),
      }).payload,
    ).toMatchObject({ handover_id: handoverId });
  });

  it('fails the command when its notification event cannot be persisted', async () => {
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM funds'))
          return { rows: [{ holder_user_id: ownerId, status: 'OPEN', finance_version: 7 }] };
        if (sql.startsWith('SELECT id FROM fund_holder_handovers'))
          return { rows: [], rowCount: 0 };
        if (sql.startsWith('INSERT INTO fund_holder_handovers')) return { rows: [row] };
        if (sql.includes('INSERT INTO outbox_events')) throw new Error('outbox unavailable');
        return { rows: [], rowCount: 1 };
      }),
    };
    await expect(
      new HandoverRepository(client as never).execute(
        client as never,
        {
          scope: 'CREATE_HOLDER_HANDOVER',
          fundId,
          tripId,
          operationId,
          actor: ownerId,
          hash: 'a'.repeat(64),
          body: { newHolderUserId: nomineeId, expectedFinanceVersion: 7 },
        },
        {
          actorUserId: ownerId,
          ownerUserId: ownerId,
          activeMemberUserIds: new Set([ownerId, nomineeId]),
          tripArchived: false,
        },
        correlationId,
      ),
    ).rejects.toThrow('outbox unavailable');
    expect(client.query.mock.calls.some(([sql]) => sql.includes('finance_audit_logs'))).toBe(false);
  });
});
