import type { DatabaseProvider } from '@wolfari/database';
import { adminReason, writeAdminAudit } from './admin.service';

export class AdminRoleError extends Error {}

/** Grants or removes the ADMIN role. Server-side only: no HTTP or RPC route reaches this. */
export async function setAdminRole(
  db: Pick<DatabaseProvider, 'withTransaction'>,
  input: { email: string; grant: boolean; reason: string },
): Promise<string> {
  let reason: string;
  try {
    reason = adminReason(input.reason);
  } catch {
    throw new AdminRoleError('REASON_MUST_BE_10_TO_500_CHARACTERS');
  }
  return db.withTransaction(async (client) => {
    const { rows } = await client.query<{
      id: string;
      status: string;
      system_role: string;
      version: number;
      email_verified_at: Date | null;
    }>(
      `SELECT id,status,system_role,version,email_verified_at FROM users
       WHERE lower(email)=lower($1) FOR UPDATE`,
      [input.email.trim()],
    );
    const user = rows[0];
    if (!user) throw new AdminRoleError('ACCOUNT_NOT_FOUND');
    const role = input.grant ? 'ADMIN' : 'USER';
    if (user.system_role === role) throw new AdminRoleError('ROLE_UNCHANGED');
    if (input.grant && (user.status !== 'ACTIVE' || !user.email_verified_at))
      throw new AdminRoleError('ACCOUNT_MUST_BE_ACTIVE_WITH_VERIFIED_EMAIL');
    await client.query(
      'UPDATE users SET system_role=$2,version=version+1,updated_at=now() WHERE id=$1',
      [user.id, role],
    );
    await writeAdminAudit(client, {
      actorUserId: null,
      systemActor: 'OPERATOR_CLI',
      action: input.grant ? 'ADMIN_GRANTED' : 'ADMIN_REVOKED',
      targetId: user.id,
      reason,
      metadata: { from_version: user.version, to_version: user.version + 1 },
    });
    return user.id;
  });
}
