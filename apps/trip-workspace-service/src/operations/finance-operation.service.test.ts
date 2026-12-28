import { describe, expect, it, vi } from 'vitest';
import { FinanceOperationService } from './finance-operation.service';

const id = '10000000-0000-4000-8000-000000000001';
const member = '10000000-0000-4000-8000-000000000002';
function setup(trip: object = {}, unfinished: string[] = [], actor = id) {
  const query = vi.fn(async (sql: string) => {
    if (sql.startsWith('SELECT state FROM trip_operations'))
      return { rows: unfinished.map((state) => ({ state })), rowCount: unfinished.length };
    return { rows: [], rowCount: 0 };
  });
  const repo = {
    db: { withTransaction: (work: (client: object) => unknown) => work({ query }) },
    lockTrip: vi.fn().mockResolvedValue({
      trip: { archived_at: null, closure_lock_id: null, membership_revision: 3, ...trip },
      members: [
        { user_id: id, role: 'OWNER', left_at: null },
        { user_id: member, role: 'MEMBER', left_at: null },
      ],
    }),
    actor: vi.fn(),
  };
  const service = new FinanceOperationService(repo as never, {} as never);
  const begin = (command = 'CREATE_EXPENSE') =>
    service.begin(
      {
        operation_id: id,
        trip_id: id,
        actor: { actor_user_id: actor },
        command,
        request_hash: 'a'.repeat(64),
      },
      id,
    );
  return { begin, query, repo };
}

describe('Finance command guard', () => {
  it.each([
    ['TRIP_ARCHIVED', { archived_at: new Date() }, []],
    ['CLOSURE_PENDING', { closure_lock_id: id }, []],
    ['OPERATION_IN_PROGRESS', {}, ['PROCESSING']],
    ['OPERATION_IN_PROGRESS', {}, ['PENDING_RECOVERY']],
    ['OPERATION_NEEDS_REVIEW', {}, ['NEEDS_REVIEW']],
  ])('says why it refuses: %s', async (reason, trip, unfinished) => {
    const s = setup(trip, unfinished);
    await expect(s.begin()).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      status: 409,
      details: { reason },
    });
    expect(s.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO'))).toBe(false);
  });
  it('lets a closure command through its own lock and refuses it without one', async () => {
    await expect(setup({ closure_lock_id: id }).begin('CONFIRM_CLOSURE')).resolves.toMatchObject({
      closure_lock_id: id,
    });
    await expect(setup().begin('CONFIRM_CLOSURE')).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: null,
    });
  });
  it('accepts a dispute from a party who is not the Owner and starts the operation', async () => {
    const s = setup({}, [], member);
    await expect(s.begin('DISPUTE_HOLDER_HANDOVER')).resolves.toMatchObject({ owner_user_id: id });
    expect(s.repo.actor).toHaveBeenCalledWith(expect.any(Array), member, false);
    expect(s.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO trip_operations'))).toBe(
      true,
    );
  });
  it('recovers a dispute that Finance committed without telling Trip', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    await new FinanceOperationService({ db: { query } } as never, {} as never).recoverDue();
    expect(query.mock.calls[0]![0]).toContain("'DISPUTE_HOLDER_HANDOVER'");
  });
});
