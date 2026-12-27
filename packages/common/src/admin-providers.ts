import {
  adminAction,
  adminCursor,
  AdminError,
  adminId,
  adminInstant,
  adminPage,
  adminPageOf,
  adminReason,
} from './admin-internal';
import { currentCorrelationId } from './correlation';

export const ADMIN_PROVIDER_UPDATED = 'ADMIN_PROVIDER_UPDATED';

type Row = Record<string, unknown>;
interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}
interface Database extends Queryable {
  withTransaction<T>(work: (client: Queryable) => Promise<T>): Promise<T>;
}

/** An outside service operators can switch off. `maxDailyLimit` null: its calls are not counted. */
export interface ProviderRule {
  provider: string;
  module: string;
  maxDailyLimit: number | null;
}

const limitOf = (rule: ProviderRule, config: unknown) => {
  const value = (config as { daily_limit?: unknown } | null | undefined)?.daily_limit;
  return rule.maxDailyLimit !== null &&
    Number.isInteger(value) &&
    (value as number) >= 1 &&
    (value as number) <= rule.maxDailyLimit
    ? (value as number)
    : rule.maxDailyLimit;
};

/** Read right before every call, never cached, so switching off works on the next call. */
export async function providerSetting(db: Queryable, rule: ProviderRule) {
  const row = (
    await db.query('SELECT enabled,config FROM provider_configs WHERE provider=$1 AND module=$2', [
      rule.provider,
      rule.module,
    ])
  ).rows?.[0] as { enabled?: boolean; config?: unknown } | undefined;
  return { enabled: row?.enabled !== false, dailyLimit: limitOf(rule, row?.config) };
}

/** Settings and their audit log, for a service that owns `provider_configs`. */
export class AdminProviders {
  constructor(
    private readonly db: Database,
    private readonly rules: readonly ProviderRule[],
  ) {}

  async list() {
    const { rows } = await this.db.query(
      'SELECT provider,module,enabled,config,version,updated_at FROM provider_configs',
    );
    return this.rules.map((rule) => {
      const row = (rows as Row[]).find(
        (entry) => entry.provider === rule.provider && entry.module === rule.module,
      );
      if (!row) throw new Error('PROVIDER_CONFIG_MISSING');
      return this.view(rule, row);
    });
  }

  private view(rule: ProviderRule, row: Row) {
    return {
      provider: rule.provider,
      module: rule.module,
      enabled: row.enabled as boolean,
      daily_limit: limitOf(rule, row.config),
      max_daily_limit: rule.maxDailyLimit,
      version: row.version as number,
      updated_at: (row.updated_at as Date).toISOString(),
    };
  }

  /** Only the listed fields exist; anything else, a key or token included, is refused unread. */
  async update(module: string, body: unknown, operator: string) {
    const input = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Row;
    const config = input.config as Row;
    const rule = this.rules.find((entry) => entry.module === module);
    if (!rule) throw new AdminError('RESOURCE_NOT_FOUND', 404);
    const reason = adminReason(input.reason);
    const limit = config?.daily_limit;
    if (
      Object.keys(input).some(
        (key) => !['config_key', 'enabled', 'config', 'expected_version', 'reason'].includes(key),
      ) ||
      input.config_key !== rule.provider ||
      typeof input.enabled !== 'boolean' ||
      !Number.isInteger(input.expected_version) ||
      !config ||
      typeof config !== 'object' ||
      Array.isArray(config) ||
      Object.keys(config).some((key) => key !== 'daily_limit') ||
      ('daily_limit' in config && (rule.maxDailyLimit === null || limitOf(rule, config) !== limit))
    )
      throw new AdminError('VALIDATION_FAILED', 400);
    return this.db.withTransaction(async (client) => {
      const row = (
        await client.query(
          'SELECT enabled,config,version FROM provider_configs WHERE provider=$1 AND module=$2 FOR UPDATE',
          [rule.provider, rule.module],
        )
      ).rows[0] as Row | undefined;
      if (!row) throw new AdminError('RESOURCE_NOT_FOUND', 404);
      if (row.version !== input.expected_version)
        throw new AdminError('VERSION_CONFLICT', 409, { current_version: row.version });
      const before = { enabled: row.enabled, daily_limit: limitOf(rule, row.config) };
      const after = { enabled: input.enabled, daily_limit: limitOf(rule, config) };
      const changed = (['enabled', 'daily_limit'] as const).filter(
        (key) => before[key] !== after[key],
      );
      if (!changed.length) throw new AdminError('STATE_CONFLICT', 409);
      const saved = (
        await client.query(
          `UPDATE provider_configs SET enabled=$3,config=$4::jsonb,updated_by_user_id=$5,
             updated_at=clock_timestamp(),version=version+1
           WHERE provider=$1 AND module=$2 RETURNING enabled,config,version,updated_at`,
          [rule.provider, rule.module, input.enabled, JSON.stringify(config), operator],
        )
      ).rows[0] as Row;
      await client.query(
        `INSERT INTO admin_audit_logs(actor_user_id,action,target_type,target_id,reason,correlation_id,metadata)
         VALUES($1,'${ADMIN_PROVIDER_UPDATED}','PROVIDER',$2,$3,$4,$5::jsonb)`,
        [
          operator,
          rule.provider,
          reason,
          currentCorrelationId() ?? null,
          JSON.stringify({
            before,
            after,
            name: changed.map((key) => `${key}=${after[key]}`).join(', '),
          }),
        ],
      );
      return this.view(rule, saved);
    });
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
    const page = adminPage(input.limit, input.cursor);
    // A provider key, or the id of a job.
    const target =
      input.target_id === undefined || /^[A-Z_]{1,50}$/.test(input.target_id)
        ? (input.target_id ?? null)
        : adminId(input.target_id, 'filter');
    const { rows } = await this.db.query(
      `SELECT id,action,metadata->>'name' AS detail,target_type,target_id,actor_user_id,reason,correlation_id,occurred_at,
         (occurred_at AT TIME ZONE 'UTC')::text AS cursor_at
       FROM admin_audit_logs
       WHERE ($1::uuid IS NULL OR actor_user_id=$1) AND ($2::text IS NULL OR target_id=$2)
         AND ($3::timestamptz IS NULL OR occurred_at>=$3) AND ($4::timestamptz IS NULL OR occurred_at<$4)
         AND ($5::text IS NULL OR (occurred_at,id)<(($5::timestamp AT TIME ZONE 'UTC'),$6::uuid))
         AND ($8::text IS NULL OR action=$8)
       ORDER BY occurred_at DESC,id DESC LIMIT $7`,
      [
        input.actor_user_id === undefined ? null : adminId(input.actor_user_id, 'filter'),
        target,
        adminInstant(input.from),
        adminInstant(input.to),
        page.at,
        page.id,
        page.limit + 1,
        adminAction(input.action),
      ],
    );
    return adminPageOf(
      rows as Array<Row & { id: string; cursor_at: string }>,
      page.limit,
      (row) => ({
        id: row.id,
        cursor: adminCursor(row),
        action: row.action,
        detail: row.detail,
        target: { type: row.target_type, id: row.target_id, name: null },
        actor: { type: 'USER', id: row.actor_user_id, name: null },
        reason: row.reason,
        correlation_id: row.correlation_id,
        occurred_at: (row.occurred_at as Date).toISOString(),
      }),
    );
  }
}
