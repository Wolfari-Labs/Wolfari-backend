import { expect, it, vi } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import { AdminService } from './admin.service';

const user = '00000000-0000-4000-8000-000000000001';
const family = '00000000-0000-4000-8000-000000000002';
const actor = '00000000-0000-4000-8000-000000000003';
const reason = 'Lost a phone yesterday';

function setup(count: number) {
  const query = vi
    .fn()
    .mockResolvedValueOnce({ rows: [{ system_role: 'USER' }] })
    .mockResolvedValueOnce({ rowCount: count });
  const service = new AdminService({
    withTransaction: (run: (c: unknown) => unknown) => run({ query }),
  } as unknown as DatabaseProvider);
  vi.spyOn(service, 'user').mockResolvedValue({} as never);
  return { service, query };
}

it('limits revocation to the target and family, and audits the change', async () => {
  const { service, query } = setup(1);
  await service.revokeSessions(actor, user, { reason, session_id: family });
  expect(query).toHaveBeenNthCalledWith(2, expect.stringContaining('user_id=$1 AND family_id=$2'), [
    user,
    family,
  ]);
  expect(query).toHaveBeenNthCalledWith(
    3,
    expect.stringContaining('INSERT INTO admin_audit_logs'),
    expect.arrayContaining([user, actor, reason, 'USER_SESSIONS_REVOKED']),
  );
});
it('never falls back to all sessions on invalid or stale IDs', async () => {
  for (const id of [undefined, '', family]) {
    const { service, query } = setup(0);
    await expect(service.revokeSessions(actor, user, { reason, session_id: id })).rejects.toThrow();
    expect(query).toHaveBeenCalledTimes(id === family ? 2 : 1);
  }
});
