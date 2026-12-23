import { Controller, Get, Injectable, Query, UseFilters, UseGuards } from '@nestjs/common';
import {
  adminData,
  AdminError,
  adminErrorCode,
  AdminErrors,
  adminFields,
  adminGuard,
  adminPage,
  adminPageOf,
} from '@wolfari/common';
import { DatabaseProvider } from '@wolfari/database';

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
  constructor(private readonly db: DatabaseProvider) {}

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

/** Operator console reads. Gateway only. Read-only: each worker owns its own retries. */
@Controller('internal/admin')
@UseGuards(adminGuard('GATEWAY_AUTOMATION_SECRET'))
@UseFilters(AdminErrors)
export class AutomationAdminController {
  constructor(private readonly admin: AutomationAdminService) {}

  @Get('queue')
  async queue() {
    return adminData(await this.admin.summary());
  }

  @Get('jobs')
  async jobs(@Query() query: unknown) {
    return adminData(
      await this.admin.list(adminFields(query, ['kind', 'state', 'limit', 'cursor'])),
    );
  }
}
