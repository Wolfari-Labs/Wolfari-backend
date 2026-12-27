import { Injectable } from '@nestjs/common';
import {
  ADMIN_EVENT_REPLAYED,
  ADMIN_OPERATION_RETRIED,
  ADMIN_SUPPORT_VIEWED,
  AdminError,
  AdminOutbox,
  adminAction,
  adminCursor,
  adminId,
  adminInstant,
  adminPage,
  adminPageOf,
  adminReason,
  currentCorrelationId,
  foldedPattern,
  foldedSql,
} from '@wolfari/common';
import { DatabaseProvider } from '@wolfari/database';
import { isLifecycle } from './membership/membership.domain';
import { MembershipRepository } from './membership/membership.repository';
import { FinanceOperationService, isFundCommand } from './operations/finance-operation.service';
import { TripError } from './trip.errors';
import { randomUUID } from 'node:crypto';

const STATUSES = ['ACTIVE', 'ARCHIVED', 'DELETED'];
const statusSql = `CASE WHEN t.deleted_at IS NOT NULL THEN 'DELETED'
  WHEN t.archived_at IS NOT NULL THEN 'ARCHIVED' ELSE 'ACTIVE' END`;
const ownerSql = `(SELECT user_id FROM trip_members WHERE trip_id=t.id AND role='OWNER' AND left_at IS NULL)`;
const membersSql = `(SELECT count(*)::int FROM trip_members WHERE trip_id=t.id AND left_at IS NULL)`;
const summarySql = `t.id,t.name,t.start_at,t.end_at,t.timezone,t.created_at,${statusSql} AS status,
  ${ownerSql} AS owner_user_id,${membersSql} AS member_count`;
const PLAN_ROWS = 200;

interface TripRow {
  id: string;
  name: string;
  start_at: Date;
  end_at: Date;
  timezone: string;
  created_at: Date;
  status: string;
  owner_user_id: string | null;
  member_count: number;
}
const project = (row: TripRow) => ({
  id: row.id,
  name: row.name,
  start_at: row.start_at.toISOString(),
  end_at: row.end_at.toISOString(),
  timezone: row.timezone,
  status: row.status,
  owner_user_id: row.owner_user_id,
  member_count: row.member_count,
  created_at: row.created_at.toISOString(),
});

/** Read-only view of trips for operators. The only thing it ever writes is the audit row. */
@Injectable()
export class TripAdminService {
  private readonly outbox: AdminOutbox;
  constructor(
    private readonly db: DatabaseProvider,
    private readonly membership: MembershipRepository,
    private readonly fundOperations: FinanceOperationService,
  ) {
    this.outbox = new AdminOutbox(db);
  }

  async queue() {
    const { rows } = await this.db.query<{ needs_review: number; recovering: number }>(
      `SELECT count(*) FILTER(WHERE state='NEEDS_REVIEW')::int AS needs_review,
        count(*) FILTER(WHERE state='PENDING_RECOVERY')::int AS recovering
       FROM trip_operations WHERE state IN ('NEEDS_REVIEW','PENDING_RECOVERY')`,
    );
    return { events: await this.outbox.queue(), operations: rows[0]! };
  }

  events(input: { status?: string; limit?: string; cursor?: string }) {
    return this.outbox.list(input);
  }

  replay(actor: string, id: string, reason: unknown) {
    return this.outbox.replay(id, reason, (client, event, text) =>
      event.trip_id
        ? this.record(client, event.trip_id, actor, ADMIN_EVENT_REPLAYED, text, {
            type: 'EVENT',
            id: event.event_id,
            name: event.event_type,
          })
        : Promise.reject(new AdminError('STATE_CONFLICT', 409)),
    );
  }

  /** Operations that did not finish. Their payload and outcome stay here. */
  async operations(input: { state?: string; limit?: string; cursor?: string }) {
    const page = adminPage(input.limit, input.cursor);
    const state = input.state ?? 'NEEDS_REVIEW';
    if (!['NEEDS_REVIEW', 'PENDING_RECOVERY'].includes(state))
      throw new AdminError('VALIDATION_FAILED', 400);
    const { rows } = await this.db.query<{
      id: string;
      trip_id: string;
      trip_name: string | null;
      operation_type: string;
      actor_user_id: string | null;
      state: string;
      retry_count: number;
      started_at: Date;
      updated_at: Date;
      next_retry_at: Date | null;
      cursor_at: string;
    }>(
      `SELECT o.operation_id AS id,o.trip_id,t.name AS trip_name,o.operation_type,o.actor_user_id,
        o.state,o.retry_count,o.started_at,o.updated_at,o.next_retry_at,
        (o.started_at AT TIME ZONE 'UTC')::text AS cursor_at
       FROM trip_operations o LEFT JOIN trips t ON t.id=o.trip_id
       WHERE o.state=$1
         AND ($2::text IS NULL OR (o.started_at,o.operation_id)<(($2::timestamp AT TIME ZONE 'UTC'),$3::uuid))
       ORDER BY o.started_at DESC,o.operation_id DESC LIMIT $4`,
      [state, page.at, page.id, page.limit + 1],
    );
    return adminPageOf(rows, page.limit, (row) => ({
      operation_id: row.id,
      type: row.operation_type,
      state: row.state,
      trip_id: row.trip_id,
      trip_name: row.trip_name,
      actor_user_id: row.actor_user_id,
      retry_count: row.retry_count,
      started_at: row.started_at.toISOString(),
      updated_at: row.updated_at.toISOString(),
      next_retry_at: row.next_retry_at?.toISOString() ?? null,
    }));
  }

  /** The recovery workers run it again under the same operation id; receipts stop a second effect. */
  async retry(actor: string, rawId: string, rawReason: unknown) {
    const id = adminId(rawId);
    const reason = adminReason(rawReason);
    const { rows } = await this.db.query<{ operation_type: string }>(
      'SELECT operation_type FROM trip_operations WHERE operation_id=$1',
      [id],
    );
    const type = rows[0]?.operation_type;
    if (!type) throw new AdminError('RESOURCE_NOT_FOUND', 404);
    const owner = isLifecycle(type)
      ? this.membership
      : isFundCommand(type)
        ? this.fundOperations
        : null;
    if (!owner) throw new AdminError('STATE_CONFLICT', 409, { reason: 'NOT_RETRYABLE' });
    try {
      await owner.retryNeedsReview(id, true, (client, tripId) =>
        this.record(client, tripId, actor, ADMIN_OPERATION_RETRIED, reason, {
          type: 'OPERATION',
          id,
          name: type,
        }),
      );
    } catch (error) {
      if (error instanceof TripError) throw new AdminError(error.code, error.status);
      throw error;
    }
    return { operation_id: id, state: 'PENDING_RECOVERY' };
  }

  private record(
    client: { query(sql: string, params: unknown[]): Promise<unknown> },
    tripId: string,
    actor: string,
    action: string,
    reason: string,
    entity: { type: string; id: string; name: string },
  ) {
    return client.query(
      `INSERT INTO trip_audit_logs(trip_id,actor_user_id,action,entity_type,entity_id,reason,correlation_id,details)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        tripId,
        actor,
        action,
        entity.type,
        entity.id,
        reason,
        currentCorrelationId() ?? randomUUID(),
        JSON.stringify({ name: entity.name }),
      ],
    );
  }

  async overview() {
    const { rows } = await this.db.query<Record<string, number>>(
      `SELECT count(*) FILTER(WHERE archived_at IS NULL)::int AS active,
        count(*) FILTER(WHERE archived_at IS NOT NULL)::int AS archived,
        count(*) FILTER(WHERE created_at>now()-interval '7 days')::int AS new_last_7_days
       FROM trips WHERE deleted_at IS NULL`,
    );
    return rows[0]!;
  }

  /** Trips that would be left with a locked owner. */
  async ownedTrips(rawUserId: string) {
    const { rows } = await this.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM trip_members m JOIN trips t ON t.id=m.trip_id
       WHERE m.user_id=$1 AND m.role='OWNER' AND m.left_at IS NULL
         AND t.deleted_at IS NULL AND t.archived_at IS NULL`,
      [adminId(rawUserId)],
    );
    return rows[0]!.n;
  }

  async list(input: {
    q?: string;
    status?: string;
    member_user_id?: string;
    limit?: string;
    cursor?: string;
  }) {
    const page = adminPage(input.limit, input.cursor);
    if (input.status !== undefined && !STATUSES.includes(input.status))
      throw new AdminError('VALIDATION_FAILED', 400);
    const member =
      input.member_user_id === undefined ? null : adminId(input.member_user_id, 'filter');
    const { rows } = await this.db.query<TripRow & { cursor_at: string }>(
      `SELECT ${summarySql},(t.created_at AT TIME ZONE 'UTC')::text AS cursor_at FROM trips t
       WHERE ($1::text IS NULL OR ${foldedSql('t.name')} LIKE $1 OR t.id::text=$2)
         AND ($3::text IS NULL OR ${statusSql}=$3)
         AND ($4::uuid IS NULL OR EXISTS(SELECT 1 FROM trip_members m
           WHERE m.trip_id=t.id AND m.user_id=$4 AND m.left_at IS NULL))
         AND ($5::text IS NULL OR (t.created_at,t.id)<(($5::timestamp AT TIME ZONE 'UTC'),$6::uuid))
       ORDER BY t.created_at DESC,t.id DESC LIMIT $7`,
      [
        foldedPattern(input.q),
        input.q?.trim().toLowerCase() ?? null,
        input.status ?? null,
        member,
        page.at,
        page.id,
        page.limit + 1,
      ],
    );
    return adminPageOf(rows, page.limit, project);
  }

  async detail(rawId: string) {
    const { rows } = await this.db.query<
      TripRow & {
        plan_edit_policy: string;
        plan_version: number;
        closing: boolean;
        activity_count: number;
        pending_invitations: number;
        updated_at: Date;
        archived_at: Date | null;
        deleted_at: Date | null;
        operation: { type: string; state: string; started_at: string } | null;
      }
    >(
      `SELECT ${summarySql},t.plan_edit_policy,t.plan_version,t.closure_lock_id IS NOT NULL AS closing,
        t.updated_at,t.archived_at,t.deleted_at,
        (SELECT count(*)::int FROM activities WHERE trip_id=t.id) AS activity_count,
        (SELECT count(*)::int FROM invitations WHERE trip_id=t.id AND status='PENDING' AND expires_at>now())
          AS pending_invitations,
        (SELECT jsonb_build_object('type',operation_type,'state',state,'started_at',started_at)
         FROM trip_operations WHERE trip_id=t.id
           AND state IN ('PROCESSING','PENDING_RECOVERY','NEEDS_REVIEW')) AS operation
       FROM trips t WHERE t.id=$1`,
      [adminId(rawId)],
    );
    const row = rows[0];
    if (!row) throw new AdminError('RESOURCE_NOT_FOUND', 404);
    return {
      ...project(row),
      plan_edit_policy: row.plan_edit_policy,
      plan_version: row.plan_version,
      closing: row.closing,
      activity_count: row.activity_count,
      pending_invitations: row.pending_invitations,
      updated_at: row.updated_at.toISOString(),
      archived_at: row.archived_at?.toISOString() ?? null,
      deleted_at: row.deleted_at?.toISOString() ?? null,
      operation: row.operation && {
        ...row.operation,
        started_at: new Date(row.operation.started_at).toISOString(),
      },
    };
  }

  /**
   * Members and timeline for one support case. The audit row is written first and commits with
   * the reads, so there is no answer without it. Free text, places' addresses and files stay out.
   */
  async supportView(actor: string, rawId: string, rawReason: unknown) {
    const id = adminId(rawId);
    const reason = adminReason(rawReason);
    return this.db.withTransaction(async (client) => {
      const trip = await client.query('SELECT 1 FROM trips WHERE id=$1', [id]);
      if (!trip.rowCount) throw new AdminError('RESOURCE_NOT_FOUND', 404);
      await client.query(
        `INSERT INTO trip_audit_logs(trip_id,actor_user_id,action,entity_type,entity_id,reason,details,correlation_id)
         VALUES($1,$2,$3,'Trip',$1,$4,'{"scope":"PLAN"}',$5)`,
        [id, actor, ADMIN_SUPPORT_VIEWED, reason, currentCorrelationId() ?? randomUUID()],
      );
      const members = await client.query<{ user_id: string; role: string; joined_at: Date }>(
        `SELECT user_id,role,joined_at FROM trip_members WHERE trip_id=$1 AND left_at IS NULL
         ORDER BY role DESC,joined_at,id LIMIT ${PLAN_ROWS + 1}`,
        [id],
      );
      const activities = await client.query<{
        id: string;
        title: string;
        status: string;
        starts_at: Date | null;
        ends_at: Date | null;
        scheduled_date: string | null;
        location_name: string | null;
      }>(
        `SELECT a.id,a.title,a.status,a.starts_at,a.ends_at,a.scheduled_date::text AS scheduled_date,
          l.name AS location_name
         FROM activities a LEFT JOIN selected_locations l ON l.id=a.selected_location_id
         WHERE a.trip_id=$1 ORDER BY a.position LIMIT ${PLAN_ROWS + 1}`,
        [id],
      );
      return {
        members: members.rows.slice(0, PLAN_ROWS).map((row) => ({
          user_id: row.user_id,
          role: row.role,
          joined_at: row.joined_at.toISOString(),
        })),
        activities: activities.rows.slice(0, PLAN_ROWS).map((row) => ({
          ...row,
          starts_at: row.starts_at?.toISOString() ?? null,
          ends_at: row.ends_at?.toISOString() ?? null,
        })),
        truncated: members.rows.length > PLAN_ROWS || activities.rows.length > PLAN_ROWS,
      };
    });
  }

  /** Console actions recorded here. Members' own history of the trip is not the console's business. */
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
    const { rows } = await this.db.query<{
      id: string;
      trip_id: string;
      trip_name: string;
      action: string;
      detail: string | null;
      actor_user_id: string;
      reason: string;
      correlation_id: string;
      occurred_at: Date;
      cursor_at: string;
    }>(
      `SELECT a.id,a.trip_id,t.name AS trip_name,a.action,a.details->>'name' AS detail,a.actor_user_id,a.reason,a.correlation_id,a.occurred_at,
        (a.occurred_at AT TIME ZONE 'UTC')::text AS cursor_at
       FROM trip_audit_logs a JOIN trips t ON t.id=a.trip_id
       WHERE a.action IN ('${ADMIN_SUPPORT_VIEWED}','${ADMIN_EVENT_REPLAYED}','${ADMIN_OPERATION_RETRIED}') AND ($1::uuid IS NULL OR a.actor_user_id=$1)
         AND ($2::uuid IS NULL OR a.trip_id=$2)
         AND ($3::timestamptz IS NULL OR a.occurred_at>=$3) AND ($4::timestamptz IS NULL OR a.occurred_at<$4)
         AND ($5::text IS NULL OR (a.occurred_at,a.id)<(($5::timestamp AT TIME ZONE 'UTC'),$6::uuid))
         AND ($8::text IS NULL OR a.action=$8)
       ORDER BY a.occurred_at DESC,a.id DESC LIMIT $7`,
      [
        input.actor_user_id === undefined ? null : adminId(input.actor_user_id, 'filter'),
        input.target_id === undefined ? null : adminId(input.target_id, 'filter'),
        adminInstant(input.from),
        adminInstant(input.to),
        page.at,
        page.id,
        page.limit + 1,
        adminAction(input.action),
      ],
    );
    return adminPageOf(rows, page.limit, (row) => ({
      id: row.id,
      cursor: adminCursor(row),
      action: row.action,
      detail: row.detail,
      target: { type: 'TRIP', id: row.trip_id, name: row.trip_name },
      actor: { type: 'USER', id: row.actor_user_id, name: null },
      reason: row.reason,
      correlation_id: row.correlation_id,
      occurred_at: row.occurred_at.toISOString(),
    }));
  }
}
