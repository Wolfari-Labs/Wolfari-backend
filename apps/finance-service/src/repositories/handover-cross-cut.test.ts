import { describe, expect, it, vi } from 'vitest';
import { ExpenseRepository } from './expense.repository';
import { ClosureRepository } from './closure.repository';
import { ContributionCommandRepository } from './contribution-command.repository';
import { closureBlockerItems } from './closure-readiness';
import { PaymentInstructionRepository } from './payment-instruction.repository';
import { PaymentRepository } from './payment.repository';
import { LifecycleFinanceRepository } from './lifecycle-finance.repository';

const fund = '10000000-0000-4000-8000-000000000001';
const trip = '10000000-0000-4000-8000-000000000002';
const owner = '10000000-0000-4000-8000-000000000003';
const next = '10000000-0000-4000-8000-000000000004';
const operation = '10000000-0000-4000-8000-000000000005';
const authority = {
  actorUserId: owner,
  ownerUserId: owner,
  activeMemberUserIds: new Set([owner, next]),
  tripArchived: false,
};

describe('handover guards in financial writers', () => {
  it.each(['CREATE_EXPENSE', 'SUBMIT_EXPENSE', 'UPDATE_EXPENSE'] as const)(
    'blocks %s under the Fund lock before any expense mutation',
    async (scope) => {
      const calls: { sql: string; values?: unknown[] }[] = [];
      const client = {
        query: vi.fn(async (sql: string, values?: unknown[]) => {
          calls.push({ sql, values });
          if (sql.includes('FROM funds'))
            return {
              rows: [
                {
                  id: fund,
                  holder_user_id: owner,
                  status: 'OPEN',
                  finance_version: 3,
                  current_balance: '100000',
                },
              ],
            };
          if (sql.includes('FROM fund_holder_handovers')) return { rows: [{ id: operation }] };
          throw new Error('Unexpected write after handover guard');
        }),
      };
      await expect(
        new ExpenseRepository(client as never).execute(
          client as never,
          {
            scope,
            operationId: operation,
            actor: owner,
            tripId: trip,
            fundId: fund,
            expenseId: operation,
            hash: 'a'.repeat(64),
            body: { amount: 1n, expectedFinanceVersion: 3 },
          } as never,
          authority,
          operation,
        ),
      ).rejects.toThrow('STATE_CONFLICT');
      expect(calls).toHaveLength(2);
      expect(calls[0]?.sql).toContain('FOR UPDATE');
      expect(calls[1]?.values).toEqual([fund, ['ACCEPTED']]);
    },
  );

  it('blocks a new contribution request only while a handover is ACCEPTED, under the Fund lock', async () => {
    const calls: { sql: string; values?: unknown[] }[] = [];
    const client = {
      query: vi.fn(async (sql: string, values?: unknown[]) => {
        calls.push({ sql, values });
        if (sql.includes('FROM funds'))
          return { rows: [{ holder_user_id: owner, status: 'OPEN', finance_version: 3 }] };
        if (sql.includes('FROM fund_holder_handovers')) return { rows: [{ id: operation }] };
        throw new Error('Unexpected query after handover guard');
      }),
    };
    await expect(
      new ContributionCommandRepository().create(
        client as never,
        {
          scope: 'CREATE_CONTRIBUTION_REQUEST',
          operationId: operation,
          actor: owner,
          tripId: trip,
          fundId: fund,
          hash: 'a'.repeat(64),
          body: { contributions: [], expectedFinanceVersion: 3 },
        } as never,
        authority,
        operation,
      ),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT', reason: 'HANDOVER_IN_PROGRESS' });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.sql).toContain('FOR UPDATE');
    expect(calls[1]?.values).toEqual([fund, ['ACCEPTED']]);
  });

  it('blocks closure even for a merely nominated handover before capturing a snapshot', async () => {
    const calls: { sql: string; values?: unknown[] }[] = [];
    const client = {
      query: vi.fn(async (sql: string, values?: unknown[]) => {
        calls.push({ sql, values });
        if (sql.includes('FROM funds'))
          return {
            rows: [
              {
                id: fund,
                trip_id: trip,
                holder_user_id: owner,
                status: 'OPEN',
                finance_version: 3,
                current_balance: '0',
              },
            ],
          };
        if (sql.includes('FROM fund_holder_handovers')) return { rows: [{ id: operation }] };
        throw new Error('Unexpected query after closure handover guard');
      }),
    };
    await expect(
      new ClosureRepository(client as never).execute(
        client as never,
        {
          scope: 'CREATE_CLOSURE',
          operationId: operation,
          actor: owner,
          tripId: trip,
          fundId: fund,
          hash: 'a'.repeat(64),
          body: { expectedFinanceVersion: 3 },
        } as never,
        authority,
        operation,
      ),
    ).rejects.toThrow('STATE_CONFLICT');
    expect(calls).toHaveLength(2);
    expect(calls[0]?.sql).toContain('FOR UPDATE');
    expect(calls[1]?.values).toEqual([fund, ['NOMINATED', 'ACCEPTED']]);
  });

  describe('a contribution issued before the Fund came back to the same Holder', () => {
    const handedOver =
      /fund_holder_handovers done WHERE done\.fund_id=c\.fund_id\s+AND done\.status='COMPLETED' AND CASE\s+WHEN c\.destination_snapshot \? 'issued_finance_version'\s+THEN done\.snapshot_finance_version>\(c\.destination_snapshot->>'issued_finance_version'\)::int\s+ELSE done\.completed_at>c\.created_at END/;
    const row = {
      fund_id: fund,
      trip_id: trip,
      request_id: operation,
      member_user_id: next,
      amount: '500000',
      contribution_status: 'PENDING',
      contribution_version: 1,
      request_status: 'OPEN',
      holder_user_id: owner,
      fund_status: 'OPEN',
      finance_version: 3,
      destination_snapshot: {
        schema_version: 1,
        fund_id: fund,
        destination_id: operation,
        destination_version: 1,
        destination_type: 'VIETQR',
        holder_user_id: owner,
        confirmed_by_holder_at: '2026-11-12T00:00:00Z',
        recipient: { bank_code: 'VCB', account_number: '001', account_name: 'LAN' },
      },
    };
    const pay = (issued: boolean) => {
      const writes: string[] = [];
      const reads: string[] = [];
      const client = {
        query: vi.fn(async (sql: string) => {
          (/^\s*(INSERT|UPDATE)/.test(sql) ? writes : reads).push(sql);
          if (sql.includes('AS issued_before_handover'))
            return { rows: [{ ...row, issued_before_handover: issued }], rowCount: 1 };
          // An open payOS link from before the handover would otherwise be handed out again.
          if (sql.includes("p.provider='PAYOS'"))
            return { rows: [{ id: operation, status: 'PENDING' }], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        }),
      };
      const run = new PaymentRepository(client as never).execute(
        client as never,
        {
          scope: 'CREATE_PAYMENT_ATTEMPT',
          operationId: operation,
          actor: next,
          tripId: trip,
          fundId: fund,
          contributionId: operation,
          hash: 'a'.repeat(64),
          body: { provider: 'PAYOS', expectedVersion: 1, expectedFinanceVersion: 3 },
        } as never,
        { ...authority, actorUserId: next },
        operation,
      );
      return { run, writes, reads };
    };
    it('gets no new payment attempt and no old payment link', async () => {
      const stale = pay(true);
      await expect(stale.run).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
        reason: 'DESTINATION_HOLDER_CHANGED',
      });
      expect(stale.writes).toEqual([]);
      expect(stale.reads.some((sql) => handedOver.test(sql))).toBe(true);
    });
    it('is waiting for the Owner, not the member, before a closure', async () => {
      const query = vi.fn().mockResolvedValue({ rows: [] });
      await closureBlockerItems({ query } as never, fund, 'CONTRIBUTIONS_OPEN', {
        holderUserId: owner,
        currentBalance: '0',
        fundStatus: 'OPEN',
        financeVersion: 3,
      });
      expect(query.mock.calls[0]![0]).toMatch(handedOver);
    });
    it('is computed in the same read as the payment instruction', async () => {
      const query = vi.fn().mockResolvedValue({ rows: [] });
      await new PaymentInstructionRepository({ query } as never).read(operation, next, fund);
      expect(query.mock.calls[0]![0]).toMatch(handedOver);
    });
  });

  it('blocks departure of the incoming Holder before waiving contributions', async () => {
    const calls: { sql: string; values?: unknown[] }[] = [];
    const client = {
      query: vi.fn(async (sql: string, values?: unknown[]) => {
        calls.push({ sql, values });
        if (sql.startsWith('SELECT id,holder_user_id'))
          return {
            rows: [{ id: fund, holder_user_id: owner, status: 'OPEN', finance_version: 3 }],
            rowCount: 1,
          };
        if (sql.includes('FROM fund_holder_handovers'))
          return { rows: [{ id: operation }], rowCount: 1 };
        if (sql.startsWith('SELECT id,status,version,amount::text FROM contributions'))
          return { rows: [{ id: operation, status: 'PENDING', version: 1 }], rowCount: 1 };
        if (sql.startsWith('SELECT (SELECT count(*)')) return { rows: [{ n: 0 }], rowCount: 1 };
        if (sql.includes('INSERT INTO command_receipts'))
          return {
            rows: [
              {
                operation_id: operation,
                actor_user_id: values![1],
                command_scope: values![2],
                request_hash: values![3],
                status: values![4],
                response: JSON.parse(values![5] as string),
                completed_at: new Date(),
              },
            ],
            rowCount: 1,
          };
        return { rows: [], rowCount: 0 };
      }),
    };
    const db = { withTransaction: vi.fn((work) => work(client)) };
    const result = await new LifecycleFinanceRepository(db as never).execute(
      {
        operation_id: operation,
        request_hash: 'a'.repeat(64),
        operation_type: 'LEAVE_MEMBER',
        authorization_context: {
          actor: { actor_user_id: next },
          trip_id: trip,
          context_revision: 3,
          active_user_ids: [owner, next],
          command_scope: 'LEAVE_MEMBER',
        },
        membership_target: { membership_id: next, user_id: next, reason: 'Leaving' },
      },
      operation,
    );
    expect(result.outcome?.error_code).toBe('FINANCE_OBLIGATION_BLOCKED');
    const lockIndex = calls.findIndex((call) => call.sql.startsWith('SELECT id,holder_user_id'));
    const handoverIndex = calls.findIndex((call) =>
      call.sql.includes('FROM fund_holder_handovers'),
    );
    expect(calls[lockIndex]?.sql).toContain('FOR UPDATE');
    expect(handoverIndex).toBeGreaterThan(lockIndex);
    expect(calls[handoverIndex]?.values).toEqual([fund, next]);
    expect(calls.some((call) => call.sql.startsWith('UPDATE contributions'))).toBe(false);
    expect(calls.some((call) => call.sql.startsWith('UPDATE funds'))).toBe(false);
  });
});
