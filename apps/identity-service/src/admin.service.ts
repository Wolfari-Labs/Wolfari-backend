import { Injectable } from '@nestjs/common';
import {
  ADMIN_AUDIT_ACTIONS,
  ADMIN_EVENT_REPLAYED,
  AdminError,
  AdminOutbox,
  currentCorrelationId,
} from '@wolfari/common';
import { DatabaseProvider } from '@wolfari/database';
import type { PoolClient } from 'pg';
import { IdentityError } from './identity-error';

const fail = (code: string, status: number, details?: Record<string, unknown>): never => {
  throw new IdentityError(code, status, undefined, details);
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATUSES = ['ACTIVE', 'LOCKED', 'DELETION_PENDING', 'ANONYMIZED'];
/** The shared outbox helper speaks AdminError; this service's error filter does not. */
const asIdentityError = (error: unknown): never => {
  if (error instanceof AdminError)
    return fail(error.code, error.status, error.details ?? undefined);
  throw error;
};
export const ADMIN_ACTIONS = [
  'USER_LOCKED',
  'USER_UNLOCKED',
  'USER_SESSIONS_REVOKED',
  'ADMIN_GRANTED',
  'ADMIN_REVOKED',
  ADMIN_EVENT_REPLAYED,
] as const;
export type AdminAction = (typeof ADMIN_ACTIONS)[number];

/** Lower case, no accents, đ as d: "gia bao" finds "Gia Bảo". */
const folded = (column: string) =>
  `replace(regexp_replace(normalize(lower(${column}),NFD),'[\\u0300-\\u036f]','','g'),'đ','d')`;
const foldInput = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replaceAll('đ', 'd');

// The text form keeps PostgreSQL's microseconds; a JS Date would drop rows at page edges.
type Position = [string, string];
const encodeCursor = (at: string, id: string) =>
  Buffer.from(JSON.stringify([at, id])).toString('base64url');
function decodeCursor(cursor: string | undefined): Position | [null, null] {
  if (cursor === undefined) return [null, null];
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === 'string' &&
      /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?$/.test(value[0]) &&
      !Number.isNaN(Date.parse(value[0].replace(' ', 'T') + 'Z')) &&
      typeof value[1] === 'string' &&
      uuid.test(value[1])
    )
      return value as Position;
  } catch {
    // Reported below like any other malformed cursor.
  }
  return fail('VALIDATION_FAILED', 400);
}
function pageLimit(raw: string | undefined): number {
  if (raw === undefined) return 20;
  const limit = Number(raw);
  return /^\d{1,3}$/.test(raw) && limit >= 1 && limit <= 100
    ? limit
    : fail('VALIDATION_FAILED', 400);
}
function userId(value: unknown): string {
  return typeof value === 'string' && uuid.test(value)
    ? value.toLowerCase()
    : fail('RESOURCE_NOT_FOUND', 404);
}
export function adminReason(value: unknown): string {
  const reason = typeof value === 'string' ? value.trim() : '';
  const length = [...reason].length;
  // Line breaks are fine; other control characters would corrupt the log.
  if (length < 10 || length > 500 || /[^\P{Cc}\n\r\t]/u.test(reason))
    return fail('VALIDATION_FAILED', 400);
  return reason;
}
function dateBound(value: string | undefined): string | null {
  if (value === undefined) return null;
  const parsed = /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
  return Number.isNaN(parsed) ? fail('VALIDATION_FAILED', 400) : new Date(parsed).toISOString();
}

interface UserRow {
  id: string;
  email: string;
  full_name: string;
  system_role: 'USER' | 'ADMIN';
  status: string;
  email_verified_at: Date | null;
  created_at: Date;
  version: number;
  cursor_at: string;
}
const userColumns = `id,email,full_name,system_role,status,email_verified_at,created_at,version,
  (created_at AT TIME ZONE 'UTC')::text AS cursor_at`;
const projectUser = (row: UserRow) => ({
  id: row.id,
  email: row.email,
  full_name: row.full_name,
  system_role: row.system_role,
  status: row.status,
  email_verified_at: row.email_verified_at?.toISOString() ?? null,
  created_at: row.created_at.toISOString(),
  version: row.version,
});

interface AuditRow {
  id: string;
  action: string;
  target_type: string;
  target_id: string;
  target_name: string | null;
  detail: string | null;
  actor_user_id: string | null;
  actor_name: string | null;
  system_actor: string | null;
  reason: string;
  correlation_id: string | null;
  occurred_at: Date;
  cursor_at: string;
}

export async function writeAdminAudit(
  client: Pick<PoolClient, 'query'>,
  entry: {
    actorUserId: string | null;
    systemActor?: string;
    action: AdminAction;
    targetId: string;
    targetType?: 'USER' | 'EVENT';
    reason: string;
    metadata: Record<string, unknown>;
  },
) {
  await client.query(
    `INSERT INTO admin_audit_logs(actor_user_id,system_actor,action,target_type,target_id,reason,correlation_id,metadata)
     VALUES($1,$2,$3,$8,$4,$5,$6,$7)`,
    [
      entry.actorUserId,
      entry.systemActor ?? null,
      entry.action,
      entry.targetId,
      entry.reason,
      currentCorrelationId() ?? null,
      JSON.stringify(entry.metadata),
      entry.targetType ?? 'USER',
    ],
  );
}

/**
 * Account administration (FR-AD01). The controller has already required an ACTIVE account whose
 * role is ADMIN in the database. Each change and its audit row commit together or not at all.
 */
@Injectable()
export class AdminService {
  private readonly outbox: AdminOutbox;
  constructor(private readonly db: DatabaseProvider) {
    this.outbox = new AdminOutbox(db);
  }

  async queue() {
    return { events: await this.outbox.queue() };
  }

  events(input: { status?: string; limit?: string; cursor?: string }) {
    return this.outbox.list(input).catch(asIdentityError);
  }

  replay(actorId: string, id: string, reason: unknown) {
    return this.outbox
      .replay(id, reason, (client, event, text) =>
        writeAdminAudit(client as Pick<PoolClient, 'query'>, {
          actorUserId: actorId,
          action: ADMIN_EVENT_REPLAYED,
          targetType: 'EVENT',
          targetId: event.event_id,
          reason: text,
          metadata: { name: event.event_type },
        }),
      )
      .catch(asIdentityError);
  }

  async overview() {
    const { rows } = await this.db.query<Record<string, number>>(
      `SELECT count(*)::int AS total,
        count(*) FILTER(WHERE status='ACTIVE')::int AS active,
        count(*) FILTER(WHERE status='LOCKED')::int AS locked,
        count(*) FILTER(WHERE status='ACTIVE' AND email_verified_at IS NULL)::int AS unverified,
        count(*) FILTER(WHERE created_at>now()-interval '7 days')::int AS new_last_7_days
       FROM users WHERE status<>'ANONYMIZED'`,
    );
    return rows[0]!;
  }

  async users(input: {
    q?: string;
    status?: string;
    role?: string;
    verified?: string;
    limit?: string;
    cursor?: string;
  }) {
    const limit = pageLimit(input.limit);
    const [at, id] = decodeCursor(input.cursor);
    if (
      (input.status !== undefined && !STATUSES.includes(input.status)) ||
      (input.role !== undefined && !['USER', 'ADMIN'].includes(input.role)) ||
      (input.verified !== undefined && !['true', 'false'].includes(input.verified))
    )
      return fail('VALIDATION_FAILED', 400);
    const q = input.q?.trim() ?? '';
    if (q.length > 100) return fail('VALIDATION_FAILED', 400);
    const pattern = q ? `%${foldInput(q).replace(/[\\%_]/g, '\\$&')}%` : null;
    const { rows } = await this.db.query<UserRow>(
      `SELECT ${userColumns} FROM users
       WHERE ($1::text IS NULL OR status=$1)
         AND ($2::text IS NULL OR ${folded('full_name')} LIKE $2 OR ${folded('email')} LIKE $2)
         AND ($3::text IS NULL OR (created_at,id)<(($3::timestamp AT TIME ZONE 'UTC'),$4::uuid))
         AND ($6::text IS NULL OR system_role=$6)
         AND ($7::boolean IS NULL OR (email_verified_at IS NOT NULL)=$7)
       ORDER BY created_at DESC,id DESC LIMIT $5`,
      [
        input.status ?? null,
        pattern,
        at,
        id,
        limit + 1,
        input.role ?? null,
        input.verified ?? null,
      ],
    );
    const shown = rows.slice(0, limit);
    const last = shown.at(-1);
    return {
      items: shown.map(projectUser),
      next_cursor: rows.length > limit && last ? encodeCursor(last.cursor_at, last.id) : null,
    };
  }

  async user(rawId: unknown) {
    const id = userId(rawId);
    const { rows } = await this.db.query<
      UserRow & {
        sessions: { id: string; device: string | null; login_at: string }[] | null;
        google_linked: boolean;
        last_active_at: Date | null;
      }
    >(
      `SELECT ${userColumns},
        (SELECT json_agg(live ORDER BY login_at DESC) FROM (
           SELECT family_id AS id, min(created_at) AS login_at, max(device_label) AS device
           FROM refresh_sessions WHERE user_id=users.id GROUP BY family_id
           HAVING bool_or(revoked_at IS NULL AND replaced_by_session_id IS NULL AND expires_at>now())
         ) live) AS sessions,
        (SELECT max(COALESCE(last_used_at,created_at)) FROM refresh_sessions s WHERE s.user_id=users.id) AS last_active_at,
        EXISTS(SELECT 1 FROM oauth_accounts o WHERE o.user_id=users.id AND provider='google') AS google_linked
       FROM users WHERE id=$1`,
      [id],
    );
    const row = rows[0] ?? fail('RESOURCE_NOT_FOUND', 404);
    return {
      ...projectUser(row),
      google_linked: row.google_linked,
      active_sessions: row.sessions?.length ?? 0,
      sessions: row.sessions ?? [],
      last_active_at: row.last_active_at?.toISOString() ?? null,
    };
  }

  async setStatus(
    actorId: string,
    rawId: unknown,
    status: 'ACTIVE' | 'LOCKED',
    input: Record<string, unknown>,
  ) {
    const id = userId(rawId);
    const reason = adminReason(input.reason);
    const expected = input.expected_version;
    if (!Number.isSafeInteger(expected) || Number(expected) < 1)
      return fail('VALIDATION_FAILED', 400);
    await this.db.withTransaction(async (client) => {
      const target = await this.lockTarget(client, id);
      if (target.version !== expected)
        return fail('VERSION_CONFLICT', 409, { current_version: target.version });
      if (target.status !== (status === 'LOCKED' ? 'ACTIVE' : 'LOCKED'))
        return fail('STATE_CONFLICT', 409, { status: target.status });
      await client.query(
        'UPDATE users SET status=$2,version=version+1,updated_at=now() WHERE id=$1',
        [id, status],
      );
      // Unlocking never brings old sessions back: they were revoked when the account was locked.
      const sessions = status === 'LOCKED' ? await this.revokeAll(client, id) : 0;
      await writeAdminAudit(client, {
        actorUserId: actorId,
        action: status === 'LOCKED' ? 'USER_LOCKED' : 'USER_UNLOCKED',
        targetId: id,
        reason,
        metadata: {
          from_version: target.version,
          to_version: target.version + 1,
          ...(status === 'LOCKED' ? { sessions_revoked: sessions } : {}),
        },
      });
    });
    return this.user(id);
  }

  async revokeSessions(actorId: string, rawId: unknown, input: Record<string, unknown>) {
    const id = userId(rawId);
    const reason = adminReason(input.reason);
    await this.db.withTransaction(async (client) => {
      await this.lockTarget(client, id);
      let sessions: number;
      if ('session_id' in input) {
        const family = userId(input.session_id);
        const result = await client.query(
          'UPDATE refresh_sessions SET revoked_at=now() WHERE user_id=$1 AND family_id=$2 AND revoked_at IS NULL AND replaced_by_session_id IS NULL AND expires_at>now()',
          [id, family],
        );
        if (!result.rowCount) return fail('RESOURCE_NOT_FOUND', 404);
        sessions = 1;
      } else sessions = await this.revokeAll(client, id);
      await writeAdminAudit(client, {
        actorUserId: actorId,
        action: 'USER_SESSIONS_REVOKED',
        targetId: id,
        reason,
        metadata: { sessions_revoked: sessions, scope: 'session_id' in input ? 'single' : 'all' },
      });
    });
    return this.user(id);
  }

  /** Display names by id; an unknown id is simply absent. */
  async names(raw: string | undefined): Promise<Record<string, string>> {
    const ids = raw?.split(',') ?? [];
    if (!ids.length || ids.length > 300 || !ids.every((id) => uuid.test(id)))
      return fail('VALIDATION_FAILED', 400);
    const { rows } = await this.db.query<{ id: string; full_name: string }>(
      'SELECT id,full_name FROM users WHERE id=ANY($1::uuid[])',
      [ids],
    );
    return Object.fromEntries(rows.map((row) => [row.id, row.full_name]));
  }

  async audit(input: {
    action?: string;
    actor_user_id?: string;
    target_id?: string;
    from?: string;
    to?: string;
    limit?: string;
    cursor?: string;
  }) {
    const limit = pageLimit(input.limit);
    const [at, id] = decodeCursor(input.cursor);
    if (
      (input.action !== undefined && !ADMIN_AUDIT_ACTIONS.includes(input.action)) ||
      (input.actor_user_id !== undefined && !uuid.test(input.actor_user_id)) ||
      (input.target_id !== undefined && !uuid.test(input.target_id))
    )
      return fail('VALIDATION_FAILED', 400);
    const { rows } = await this.db.query<AuditRow>(
      `SELECT a.id,a.action,a.target_type,a.target_id,t.full_name AS target_name,a.metadata->>'name' AS detail,a.actor_user_id,
        u.full_name AS actor_name,a.system_actor,a.reason,a.correlation_id,a.occurred_at,
        (a.occurred_at AT TIME ZONE 'UTC')::text AS cursor_at
       FROM admin_audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id
         LEFT JOIN users t ON a.target_type='USER' AND t.id::text=a.target_id
       WHERE ($1::text IS NULL OR a.action=$1) AND ($2::uuid IS NULL OR a.actor_user_id=$2)
         AND ($3::text IS NULL OR a.target_id=$3)
         AND ($4::timestamptz IS NULL OR a.occurred_at>=$4) AND ($5::timestamptz IS NULL OR a.occurred_at<$5)
         AND ($6::text IS NULL OR (a.occurred_at,a.id)<(($6::timestamp AT TIME ZONE 'UTC'),$7::uuid))
       ORDER BY a.occurred_at DESC,a.id DESC LIMIT $8`,
      [
        input.action ?? null,
        input.actor_user_id ?? null,
        input.target_id?.toLowerCase() ?? null,
        dateBound(input.from),
        dateBound(input.to),
        at,
        id,
        limit + 1,
      ],
    );
    const shown = rows.slice(0, limit);
    const last = shown.at(-1);
    return {
      items: shown.map((row) => ({
        id: row.id,
        cursor: encodeCursor(row.cursor_at, row.id),
        action: row.action,
        detail: row.detail,
        target: { type: row.target_type, id: row.target_id, name: row.target_name },
        actor: row.actor_user_id
          ? { type: 'USER', id: row.actor_user_id, name: row.actor_name }
          : { type: 'SYSTEM', id: null, name: row.system_actor },
        reason: row.reason,
        correlation_id: row.correlation_id,
        occurred_at: row.occurred_at.toISOString(),
      })),
      next_cursor: rows.length > limit && last ? encodeCursor(last.cursor_at, last.id) : null,
    };
  }

  /** Administrators, the caller included, are managed only with the server-side command. */
  private async lockTarget(client: PoolClient, id: string) {
    const { rows } = await client.query<Pick<UserRow, 'status' | 'version' | 'system_role'>>(
      'SELECT status,version,system_role FROM users WHERE id=$1 FOR UPDATE',
      [id],
    );
    const target = rows[0] ?? fail('RESOURCE_NOT_FOUND', 404);
    if (target.system_role === 'ADMIN')
      return fail('PERMISSION_DENIED', 403, { reason: 'TARGET_IS_ADMIN' });
    return target;
  }

  private async revokeAll(client: PoolClient, id: string): Promise<number> {
    const { rows } = await client.query<{ n: number }>(
      `WITH revoked AS (UPDATE refresh_sessions SET revoked_at=now()
         WHERE user_id=$1 AND revoked_at IS NULL
         RETURNING family_id,replaced_by_session_id,expires_at)
       SELECT count(DISTINCT family_id)::int AS n FROM revoked
       WHERE replaced_by_session_id IS NULL AND expires_at>now()`,
      [id],
    );
    return rows[0]!.n;
  }
}
