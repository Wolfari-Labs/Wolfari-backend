import {
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Param,
  Post,
  Put,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ADMIN_JOB_RETRIED,
  adminData,
  AdminError,
  adminErrorCode,
  AdminErrors,
  adminFields,
  adminGuard,
  adminId,
  adminPage,
  adminPageOf,
  AdminOperator,
  AdminProviders,
  adminReason,
  currentCorrelationId,
  isMinioMetricsEndpoint,
} from '@wolfari/common';
import { DatabaseProvider } from '@wolfari/database';
import { connect } from 'amqplib';
import { configuredPushScope, pushDelivery, rolloutStart } from './delivery/push-scope';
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
const STATES = ['FAILED', 'RETRYING', 'WAITING', 'SKIPPED', 'SENT'];
/**
 * The workers also store FAILED when they decide not to send: the notice was read, the link
 * expired, the recipient opted out or left. Nothing is broken then, so these are SKIPPED.
 */
const NOT_NEEDED = [
  'TOKEN_INVALID',
  'SOURCE_INVALID_OR_SUPPRESSED',
  'SUPPRESSED',
  'PREFERENCE_DISABLED',
  'RECIPIENT_UNAVAILABLE',
  'SOURCE_UNAVAILABLE',
  'SOURCE_CHANGED',
  'TOO_LATE',
  'ACCESS_REVOKED',
  'DeviceNotRegistered',
];
/** Expo refused the message itself, so nothing was delivered and it must be sent anew. */
const PUSH_REFUSED = [
  'MessageRateExceeded',
  'ProviderError',
  'PROVIDER_ERROR',
  'InvalidCredentials',
  'MismatchSenderId',
  'MessageTooBig',
];
const list = (codes: string[]) => codes.map((code) => `'${code}'`).join();
const jobError = (value: string | null) =>
  value !== null && [...NOT_NEEDED, ...PUSH_REFUSED].includes(value)
    ? value
    : adminErrorCode(value);
/**
 * One shape for the three job tables. RETRYING: failed at least once and will run again.
 * SKIPPED: not done and no longer needed. A push is worth sending for a day, like in
 * PushDeliveryService; a price check is replaced by the next one of its group.
 * Recipients, titles and provider references stay here. `done` adds what was sent.
 */
const jobs = (done = false) => `(
  SELECT d.id,d.channel::text AS kind,n.type::text AS type,n.user_id,CASE
      WHEN d.status='SENT' THEN 'SENT'
      WHEN d.status='FAILED' AND (d.last_error IN (${list(NOT_NEEDED)})
        OR (d.channel='PUSH' AND n.created_at<now()-interval '24 hours')) THEN 'SKIPPED'
      WHEN d.status='FAILED' THEN 'FAILED'
      WHEN d.attempt_count>0 AND d.last_error IS NOT NULL THEN 'RETRYING' ELSE 'WAITING' END AS state,
    d.attempt_count,d.last_error AS error,d.created_at,d.next_attempt_at AS due_at,d.sent_at
  FROM notification_deliveries d JOIN notifications n ON n.id=d.notification_id
  ${done ? '' : "WHERE d.status<>'SENT'"}
  UNION ALL
  SELECT id,'REMINDER',type::text,user_id,CASE WHEN status='FAILED' THEN 'FAILED'
      WHEN attempt_count>0 THEN 'RETRYING' ELSE 'WAITING' END,
    attempt_count,last_error,created_at,remind_at,NULL
  FROM reminders WHERE status IN ('PENDING','PROCESSING','FAILED')
  UNION ALL
  SELECT a.id,'PRICE',NULL,NULL,CASE
      WHEN a.status='FAILED' AND (NOT g.active OR EXISTS(SELECT 1 FROM price_query_attempts later
        WHERE later.query_group_id=a.query_group_id AND later.scheduled_slot>a.scheduled_slot
          AND later.status IN ('SUCCEEDED','NO_RESULT'))) THEN 'SKIPPED'
      WHEN a.status='FAILED' THEN 'FAILED'
      WHEN a.attempt_count>1 THEN 'RETRYING' ELSE 'WAITING' END,
    a.attempt_count,a.error_code,a.created_at,a.scheduled_slot,NULL
  FROM price_query_attempts a JOIN price_query_groups g ON g.id=a.query_group_id
  WHERE a.status IN ('PENDING','RUNNING','FAILED')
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
    const container =
      this.config.get('NODE_ENV') !== 'production' &&
      this.config.get('WOLFARI_INTERNAL_NETWORK') === 'container';
    const token = this.config.get<string>('ADMIN_MINIO_METRICS_TOKEN');
    if (!isMinioMetricsEndpoint(url, container) || !token || !/^[A-Za-z0-9._~+/-]+=*$/.test(token))
      return null;
    const result = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
      headers: { Authorization: 'Bearer ' + token },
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
        count(*) FILTER(WHERE state='FAILED')::int AS failed FROM ${jobs()} GROUP BY kind`,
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

  private async retryablePush(ids: string[], db: Pick<DatabaseProvider, 'query'> = this.db) {
    // Offline queue maintenance cannot send anything. A subsequent activation
    // rechecks the original timestamp, even if a stale job has been requeued.
    if (!ids.length || this.config.get('PUSH_DELIVERY_ENABLED') !== 'true') return new Set(ids);
    const scope = configuredPushScope(this.config);
    if (scope?.mode !== 'all') return new Set<string>();
    const { rows } = await db.query<{ id: string }>(
      `SELECT id FROM notification_deliveries
       WHERE channel='PUSH' AND status='FAILED' AND id=ANY($3::uuid[]) ${pushDelivery}`,
      [null, await rolloutStart(this.db, scope.startedAt, db), ids],
    );
    return new Set(rows.map((row) => row.id));
  }

  /** With `user_id`, everything meant for that account in any state, unless one is named. */
  async list(input: {
    kind?: string;
    state?: string;
    user_id?: string;
    limit?: string;
    cursor?: string;
  }) {
    const page = adminPage(input.limit, input.cursor);
    const user = input.user_id === undefined ? null : adminId(input.user_id, 'filter');
    const state = input.state ?? (user ? null : 'FAILED');
    if (
      (state !== null && !STATES.includes(state)) ||
      (input.kind !== undefined && !KINDS.includes(input.kind))
    )
      throw new AdminError('VALIDATION_FAILED', 400);
    const { rows } = await this.db.query<{
      id: string;
      kind: string;
      type: string | null;
      state: string;
      attempt_count: number;
      error: string | null;
      created_at: Date;
      due_at: Date;
      sent_at: Date | null;
      cursor_at: string;
    }>(
      `SELECT *,(created_at AT TIME ZONE 'UTC')::text AS cursor_at
       FROM ${jobs(state === null || state === 'SENT')}
       WHERE ($1::text IS NULL OR state=$1) AND ($2::text IS NULL OR kind=$2)
         AND ($6::uuid IS NULL OR user_id=$6)
         AND ($3::text IS NULL OR (created_at,id)<(($3::timestamp AT TIME ZONE 'UTC'),$4::uuid))
       ORDER BY created_at DESC,id DESC LIMIT $5`,
      [state, input.kind ?? null, page.at, page.id, page.limit + 1, user],
    );
    const pushIds = await this.retryablePush(
      rows.filter((row) => row.kind === 'PUSH' && row.state === 'FAILED').map((row) => row.id),
    );
    return adminPageOf(rows, page.limit, (row) => ({
      id: row.id,
      kind: row.kind,
      type: row.type,
      state: row.state,
      attempt_count: row.attempt_count,
      error: jobError(row.error),
      retryable: row.state === 'FAILED' && row.kind !== 'PRICE' && (row.kind !== 'PUSH' || pushIds.has(row.id)),
      created_at: row.created_at.toISOString(),
      due_at: ['RETRYING', 'WAITING'].includes(row.state) ? row.due_at.toISOString() : null,
      sent_at: row.sent_at?.toISOString() ?? null,
    }));
  }

  /**
   * Puts a failed job back in its worker's queue. The worker checks the recipient, the source and
   * the time again before it sends, so a job that is no longer needed ends as SKIPPED. A push that
   * Expo accepted keeps its ticket: only the receipt is read again and nothing is sent twice.
   */
  async retry(actor: string, rawId: string, rawReason: unknown) {
    const id = adminId(rawId);
    const reason = adminReason(rawReason);
    return this.db.withTransaction(async (client) => {
      await client.query('SELECT 1 FROM notification_deliveries WHERE id=$1 FOR UPDATE', [id]);
      await client.query('SELECT 1 FROM reminders WHERE id=$1 FOR UPDATE', [id]);
      const job = (
        await client.query<{ kind: string; type: string | null; state: string }>(
          `SELECT kind,type,state FROM ${jobs(true)} WHERE id=$1`,
          [id],
        )
      ).rows[0];
      if (!job) throw new AdminError('RESOURCE_NOT_FOUND', 404);
      if (job.kind === 'PRICE' || (job.kind === 'PUSH' && !(await this.retryablePush([id], client)).has(id)))
        throw new AdminError('STATE_CONFLICT', 409, { reason: 'NOT_RETRYABLE' });
      if (job.state !== 'FAILED') throw new AdminError('STATE_CONFLICT', 409, { state: job.state });
      await client.query(
        job.kind === 'REMINDER'
          ? `UPDATE reminders SET status='PENDING',attempt_count=0,claim_owner=NULL,claim_until=NULL,
               last_error=NULL,updated_at=clock_timestamp() WHERE id=$1`
          : `UPDATE notification_deliveries SET status='PENDING',attempt_count=0,
               next_attempt_at=clock_timestamp(),claim_owner=NULL,claim_until=NULL,
               provider_reference=CASE WHEN last_error IN (${list(PUSH_REFUSED)}) THEN NULL
                 ELSE provider_reference END,
               last_error=NULL,private_context=private_context-'receipt_checks',
               updated_at=clock_timestamp() WHERE id=$1`,
        [id],
      );
      await client.query(
        `INSERT INTO admin_audit_logs(actor_user_id,action,target_type,target_id,reason,correlation_id,metadata)
         VALUES($1,$2,'JOB',$3,$4,$5,$6::jsonb)`,
        [
          actor,
          ADMIN_JOB_RETRIED,
          id,
          reason,
          currentCorrelationId() ?? null,
          JSON.stringify({ name: job.type ?? job.kind }),
        ],
      );
      return { id, state: 'WAITING' };
    });
  }
}

/** Operator console. Gateway only. */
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
        adminFields(query, [
          'action',
          'actor_user_id',
          'target_id',
          'from',
          'to',
          'limit',
          'cursor',
        ]),
      ),
    );
  }

  @Get('jobs')
  async jobs(@Query() query: unknown) {
    return adminData(
      await this.admin.list(adminFields(query, ['kind', 'state', 'user_id', 'limit', 'cursor'])),
    );
  }

  @Post('jobs/:id/retry')
  @HttpCode(200)
  async retry(@AdminOperator() operator: string, @Param('id') id: string, @Body() body: unknown) {
    return adminData(await this.admin.retry(operator, id, adminFields(body, ['reason']).reason));
  }
}
