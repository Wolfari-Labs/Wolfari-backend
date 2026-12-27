import {
  Body,
  Controller,
  Get,
  Injectable,
  Param,
  Put,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  adminData,
  AdminError,
  adminErrorCode,
  AdminErrors,
  adminFields,
  adminGuard,
  adminPage,
  adminPageOf,
  AdminOperator,
  AdminProviders,
} from '@wolfari/common';
import { DatabaseProvider } from '@wolfari/database';
import { connect } from 'amqplib';
import {
  configuredFlightProvider,
  FLIGHT_PRICE_RULE,
  liveFlightProviderReady,
} from './price-watch/price-watch-settings';

/** Every consumer of this service parks what it gave up on in `<queue>.dlq`. */
export const DEAD_LETTERS = {
  ACCOUNT_EMAIL: 'wolfari.automation.account-email.v1.dlq',
  INVITATION: 'wolfari.automation.invitations.v1.dlq',
  PRICE_WATCH: 'wolfari.automation.price-watch.v1.dlq',
  DRESSCODE: 'wolfari.automation.dresscode-notifications.v1.dlq',
  FINANCE: 'wolfari.automation.finance-notifications.v1.dlq',
};
const KINDS = ['EMAIL', 'PUSH', 'REMINDER', 'PRICE'];
/**
 * One shape for the three job tables. RETRYING: failed at least once and will run again.
 * Recipients, titles and provider references stay here.
 */
const JOBS = `(
  SELECT id,channel::text AS kind,CASE WHEN status='FAILED' THEN 'FAILED'
      WHEN status IN ('PENDING','SENDING') AND attempt_count>0 THEN 'RETRYING'
      WHEN status IN ('PENDING','SENDING') THEN 'WAITING' END AS state,
    attempt_count,last_error AS error,created_at,next_attempt_at AS due_at
  FROM notification_deliveries WHERE status<>'SENT'
  UNION ALL
  SELECT id,'REMINDER',CASE WHEN status='FAILED' THEN 'FAILED'
      WHEN attempt_count>0 THEN 'RETRYING' ELSE 'WAITING' END,
    attempt_count,last_error,created_at,remind_at
  FROM reminders WHERE status IN ('PENDING','PROCESSING','FAILED')
  UNION ALL
  SELECT id,'PRICE',CASE WHEN status='FAILED' THEN 'FAILED'
      WHEN attempt_count>1 THEN 'RETRYING' ELSE 'WAITING' END,
    attempt_count,error_code,created_at,scheduled_slot
  FROM price_query_attempts WHERE status IN ('PENDING','RUNNING','FAILED')
) jobs`;

@Injectable()
export class AutomationAdminService {
  readonly settings: AdminProviders;
  constructor(
    private readonly db: DatabaseProvider,
    private readonly config: ConfigService,
  ) {
    this.settings = new AdminProviders(db, [FLIGHT_PRICE_RULE]);
  }

  /** Message counts only, nothing is consumed. Null: the broker did not answer. */
  async deadLetters(ready = false): Promise<Record<string, number | null> | null> {
    const url = this.config.get<string>('RABBITMQ_URL');
    const connection = url && (await connect(url, { timeout: 2000 }).catch(() => null));
    if (!connection) return null;
    connection.on('error', () => {});
    try {
      return Object.fromEntries(
        await Promise.all(
          Object.entries(DEAD_LETTERS).map(async ([name, queue]) => {
            // A missing queue closes its channel, so each count has its own.
            const channel = await connection.createChannel();
            channel.on('error', () => {});
            const count = await channel
              .checkQueue(ready ? queue.replace(/\.dlq$/, '') : queue)
              .then(
                (found) => found.messageCount,
                () => null,
              );
            return [name, count] as const;
          }),
        ),
      );
    } catch {
      return null;
    } finally {
      await connection.close().catch(() => {});
    }
  }

  async database() {
    const { rows } = await this.db.query<{ bytes: number; connections: number }>(`
      SELECT sum(pg_database_size(datname))::float8 AS bytes,
             sum(numbackends)::int AS connections
      FROM pg_stat_database WHERE datname IS NOT NULL AND datname NOT IN ('postgres','template0','template1')
        AND has_database_privilege(datname,'CONNECT')`);
    return rows[0] ?? null;
  }

  async minio() {
    const url = this.config.get<string>('ADMIN_MINIO_METRICS_URL');
    if (!url) return null;
    const token = this.config.get<string>('ADMIN_MINIO_METRICS_TOKEN');
    const result = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
      headers: token ? { Authorization: 'Bearer ' + token } : {},
    });
    if (!result.ok) return null;
    const line = (await result.text())
      .split('\n')
      .find((row) =>
        /^minio_(cluster_usage_total_bytes|cluster_usage_objects_total_bytes)(?:\{|\s)/.test(row),
      );
    const bytes = Number(line?.replace(/^\S+?(?:\{.*\})?\s+/, '').split(/\s/)[0]);
    return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
  }

  async providers() {
    const [settings, attempts] = await Promise.all([
      this.settings.list(),
      this.db.query<{ calls: number; last_call: Date | null; last_success: Date | null }>(
        `SELECT count(*) FILTER(WHERE started_at>=date_trunc('day',now(),'UTC'))::int AS calls,
          max(started_at) AS last_call,
          max(completed_at) FILTER(WHERE status IN ('SUCCEEDED','NO_RESULT')) AS last_success
         FROM price_query_attempts`,
      ),
    ]);
    const source = configuredFlightProvider(this.config);
    const used = attempts.rows[0];
    return settings.map((row) => ({
      ...row,
      source: source ?? null,
      configured: source === 'MOCK_FLIGHT' || liveFlightProviderReady(this.config, source),
      calls_today: used?.calls ?? 0,
      last_call_at: used?.last_call?.toISOString() ?? null,
      last_success_at: used?.last_success?.toISOString() ?? null,
    }));
  }

  async summary() {
    const { rows } = await this.db.query<Record<string, string | number>>(
      `SELECT kind,count(*) FILTER(WHERE state='WAITING')::int AS waiting,
        count(*) FILTER(WHERE state='RETRYING')::int AS retrying,
        count(*) FILTER(WHERE state='FAILED')::int AS failed FROM ${JOBS} GROUP BY kind`,
    );
    return Object.fromEntries(
      KINDS.map((kind) => {
        const row = rows.find((entry) => entry.kind === kind);
        return [
          kind,
          { waiting: row?.waiting ?? 0, retrying: row?.retrying ?? 0, failed: row?.failed ?? 0 },
        ];
      }),
    );
  }

  async list(input: { kind?: string; state?: string; limit?: string; cursor?: string }) {
    const page = adminPage(input.limit, input.cursor);
    const state = input.state ?? 'FAILED';
    if (
      !['FAILED', 'RETRYING', 'WAITING'].includes(state) ||
      (input.kind !== undefined && !KINDS.includes(input.kind))
    )
      throw new AdminError('VALIDATION_FAILED', 400);
    const { rows } = await this.db.query<{
      id: string;
      kind: string;
      state: string;
      attempt_count: number;
      error: string | null;
      created_at: Date;
      due_at: Date;
      cursor_at: string;
    }>(
      `SELECT *,(created_at AT TIME ZONE 'UTC')::text AS cursor_at FROM ${JOBS}
       WHERE state=$1 AND ($2::text IS NULL OR kind=$2)
         AND ($3::text IS NULL OR (created_at,id)<(($3::timestamp AT TIME ZONE 'UTC'),$4::uuid))
       ORDER BY created_at DESC,id DESC LIMIT $5`,
      [state, input.kind ?? null, page.at, page.id, page.limit + 1],
    );
    return adminPageOf(rows, page.limit, (row) => ({
      id: row.id,
      kind: row.kind,
      state: row.state,
      attempt_count: row.attempt_count,
      error: adminErrorCode(row.error),
      created_at: row.created_at.toISOString(),
      due_at: row.state === 'FAILED' ? null : row.due_at.toISOString(),
    }));
  }
}

/** Operator console. Gateway only. Jobs are read-only: each worker owns its own retries. */
@Controller('internal/admin')
@UseGuards(adminGuard('GATEWAY_AUTOMATION_SECRET'))
@UseFilters(AdminErrors)
export class AutomationAdminController {
  constructor(private readonly admin: AutomationAdminService) {}

  @Get('queue')
  async queue() {
    const [jobs, dead_letters, ready, database, minio] = await Promise.all([
      this.admin.summary(),
      this.admin.deadLetters(),
      this.admin.deadLetters(true),
      this.admin.database().catch(() => null),
      this.admin.minio().catch(() => null),
    ]);
    const counts = Object.values(ready ?? {});
    const queued =
      counts.length && counts.every((n) => n !== null)
        ? counts.reduce<number>((sum, n) => sum + (n ?? 0), 0)
        : null;
    return adminData({ jobs, dead_letters, queued, database, minio });
  }

  @Get('providers')
  async providers() {
    return adminData({ items: await this.admin.providers() });
  }

  @Put('configs/:module')
  async update(
    @Param('module') module: string,
    @Body() body: unknown,
    @AdminOperator() operator: string,
  ) {
    return adminData(await this.admin.settings.update(module, body, operator));
  }

  @Get('audit-logs')
  async audit(@Query() query: unknown) {
    return adminData(
      await this.admin.settings.audit(
        adminFields(query, ['actor_user_id', 'target_id', 'from', 'to', 'limit', 'cursor']),
      ),
    );
  }

  @Get('jobs')
  async jobs(@Query() query: unknown) {
    return adminData(
      await this.admin.list(adminFields(query, ['kind', 'state', 'limit', 'cursor'])),
    );
  }
}
