import { describe, expect, it, vi } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import { MembershipRepository } from '../src/membership/membership.repository';
import { LifecycleService } from '../src/operations/lifecycle.service';

const uuid = (n: number) => `${n}0000000-0000-4000-8000-000000000001`;
const [trip, owner, member, ownerMember, plainMember] = [1, 2, 3, 4, 5].map(uuid) as [
  string,
  string,
  string,
  string,
  string,
];
const clear = {
  blocked: false,
  blockers: [],
  waived_contribution_count: 2,
  waived_contribution_amount: '700000',
};
function setup(
  options: { archived?: boolean; enabled?: boolean; finance?: () => Promise<unknown> } = {},
) {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('FROM trip_members'))
      return {
        rows: [
          { id: ownerMember, user_id: owner, role: 'OWNER', left_at: null },
          { id: plainMember, user_id: member, role: 'MEMBER', left_at: null },
        ],
      };
    if (sql.includes('FROM trips'))
      return {
        rows: [
          {
            id: trip,
            archived_at: options.archived ? new Date() : null,
            closure_lock_id: null,
            membership_revision: 4,
            export_revision: 1,
            plan_version: 1,
          },
        ],
      };
    if (sql.includes('packing_items')) return { rows: [{ name: 'Lều', total: 1 }] };
    return { rows: [], rowCount: 0 };
  });
  const db = { withTransaction: (work: (client: unknown) => unknown) => work({ query }) };
  const finance = { preview: vi.fn(options.finance ?? (async () => clear)) };
  const service = new LifecycleService(
    new MembershipRepository(db as unknown as DatabaseProvider),
    finance as never,
    { get: () => String(options.enabled ?? true) } as never,
  );
  const run = (actor: string, memberId?: string) =>
    service.preview(
      { actor_user_id: actor, trip_id: trip, ...(memberId ? { member_id: memberId } : {}) },
      trip,
      Date.now() + 1000,
    );
  return { run, finance, query };
}

describe('departure preview', () => {
  it('tells a member what leaving waives and returns, without writing', async () => {
    const s = setup();
    await expect(s.run(member)).resolves.toMatchObject({
      member_id: plainMember,
      can_leave: true,
      blockers: [],
      waived_contribution_count: 2,
      waived_contribution_amount: '700000',
      packing_item_count: 1,
      packing_item_titles: ['Lều'],
      membership_revision: 4,
    });
    expect(s.query.mock.calls.some(([sql]) => /INSERT|UPDATE|DELETE/.test(sql))).toBe(false);
  });
  it('lets only the Owner look at somebody else', async () => {
    const s = setup();
    await expect(s.run(owner, plainMember)).resolves.toMatchObject({ user_id: member });
    await expect(s.run(member, ownerMember)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(s.run(uuid(9))).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
  });
  it('explains an Owner, an archived Trip and a disabled feature', async () => {
    await expect(setup().run(owner)).resolves.toMatchObject({
      can_leave: false,
      blockers: [{ kind: 'OWNER_MUST_TRANSFER', count: 1 }],
    });
    for (const [options, kind] of [
      [{ archived: true }, 'TRIP_ARCHIVED'],
      [{ enabled: false }, 'FEATURE_DISABLED'],
    ] as const) {
      const s = setup(options);
      const result = await s.run(member);
      expect(result).toMatchObject({ can_leave: false, blockers: [{ kind, count: 1 }] });
      expect(result.waived_contribution_count).toBeUndefined();
      expect(s.finance.preview).not.toHaveBeenCalled();
    }
  });
  it('merges Finance blockers, and fails when Finance cannot answer', async () => {
    const blocked = setup({
      finance: async () => ({
        ...clear,
        blocked: true,
        blockers: [{ kind: 'REFUNDS_OPEN', count: 2 }],
      }),
    });
    await expect(blocked.run(member)).resolves.toMatchObject({
      can_leave: false,
      blockers: [{ kind: 'REFUNDS_OPEN', count: 2 }],
    });
    const down = setup({ finance: async () => Promise.reject(new Error('down')) });
    await expect(down.run(member)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });
});
