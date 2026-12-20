import { Injectable } from '@nestjs/common';
import { DatabaseProvider } from '@wolfari/database';
import type { ApplyGroup } from '@wolfari/dss-core';
import {
  captureDresscodeContext,
  syncTypedDresscodeContext,
  syncUpdatedDresscodeActivities,
} from '../dresscode/synchronization';
import {
  fail,
  insertReceipt,
  iso,
  lockOperation,
  MAX_INT32,
  positiveRevision,
  receiptById,
  uuid,
  verifyReceipt,
  type QueryClient,
} from '../trip-common';
import { isPlanEditor } from './plan.service';
import { insertPlanUpdated, type PlanChange } from './plan.events';
import { canonicalHash, invalid, parseJson, parseRoute, parseValidation } from './dss-input';
import { assertDssBounds } from './dss-bounds';
import { dssAccess, readDssSnapshot, replaceOrder } from './dss-snapshot';
import {
  hasNewConflict,
  mergeDependencies,
  projectGroups,
  validateDecision,
  visitId,
  type ProjectedRoute,
  type StoredRoute,
} from './dss-proposal';
import { validateTripSchedule } from './dss-validation';
import { TravelClient } from './travel.client';

interface RouteRow {
  id: string;
  trip_id: string;
  recommendation_type: string;
  proposal: StoredRoute;
  input_hash: string;
  evidence_hash: string;
  proposal_schema_version: string;
  status: string;
  created_at: Date | string;
  expires_at: Date | string;
  expired: boolean;
  base_plan_version: number;
  applied_plan_version: number | null;
  apply_outcome: Applied | null;
}
type Applied = {
  outcome: 'APPLIED' | 'NO_CHANGE';
  item_ids: readonly string[];
  created: { candidate_visit_id: string; activity_id: string }[];
};
type ApplyInput = {
  actor_user_id?: unknown;
  recommendation_id?: unknown;
  apply_request_id?: unknown;
  item_ids?: unknown;
  expected_plan_version?: unknown;
};
type Request = { actor_user_id?: unknown; trip_id?: unknown; request_json?: unknown };
function publicRoute(row: RouteRow, editor: boolean) {
  const { decision, scope } = row.proposal;
  const expired = row.status === 'PREVIEWED' && row.expired;
  return {
    ...decision,
    recommendation_id: row.id,
    id: row.id,
    trip_id: row.trip_id,
    type: 'ROUTE_ORDER',
    status: expired ? 'EXPIRED' : row.status,
    input_plan_version: row.base_plan_version,
    base_plan_version: row.base_plan_version,
    input_hash: row.input_hash,
    evidence_hash: row.evidence_hash,
    generated_at: iso(row.created_at),
    expires_at: iso(row.expires_at),
    scope,
    applicable: decision.apply_groups.length > 0,
    can_apply: editor && row.status === 'PREVIEWED' && !expired && decision.apply_groups.length > 0,
    applied_plan_version: row.applied_plan_version,
    ...(row.apply_outcome ? { applied: row.apply_outcome } : {}),
  };
}
const routeColumns =
  'id,trip_id,recommendation_type,proposal,input_hash,evidence_hash,proposal_schema_version,status,created_at,expires_at,base_plan_version,applied_plan_version,apply_outcome,(expires_at <= clock_timestamp()) AS expired';
function precondition(row: RouteRow, scopeVersion = row.base_plan_version) {
  if (row.status !== 'PREVIEWED') fail('STATE_CONFLICT', 409, { reason: row.status });
  if (row.expired) fail('STATE_CONFLICT', 409, { reason: 'EXPIRED' });
  if (row.base_plan_version !== scopeVersion) fail('VERSION_CONFLICT', 409);
}
export async function ignoreRouteIfPresent(
  client: QueryClient,
  recommendation: string,
  actor: string,
) {
  const target = (
    await client.query<{ trip_id: string }>(
      "SELECT trip_id FROM recommendation_receipts WHERE id=$1 AND recommendation_type='ROUTE_ORDER'",
      [recommendation],
    )
  ).rows[0];
  if (!target) return null;
  // Match Apply's trip -> membership -> recommendation lock order, including on replay.
  const access = await dssAccess(client, target.trip_id, actor, undefined, true);
  const row =
    (
      await client.query<RouteRow & { requested_by_user_id: string }>(
        `SELECT ${routeColumns},requested_by_user_id FROM recommendation_receipts
         WHERE id=$1 AND trip_id=$2 AND recommendation_type='ROUTE_ORDER' FOR UPDATE`,
        [recommendation, target.trip_id],
      )
    ).rows[0] ?? fail('RESOURCE_NOT_FOUND', 404);
  const editor =
    access.archived_at === null &&
    isPlanEditor(access.role, access.plan_edit_policy, access.selected_editor);
  if (row.requested_by_user_id !== actor && !editor) return fail('PERMISSION_DENIED', 403);
  if (row.status === 'REJECTED') return publicRoute(row, false);
  precondition(row);
  const rejected =
    (
      await client.query<RouteRow>(
        `UPDATE recommendation_receipts SET status='REJECTED'
         WHERE id=$1 AND expires_at > clock_timestamp() RETURNING ${routeColumns}`,
        [recommendation],
      )
    ).rows[0] ?? fail('STATE_CONFLICT', 409, { reason: 'EXPIRED' });
  return publicRoute(rejected, false);
}
function selected(row: RouteRow, ids: readonly string[]) {
  const { decision, scope, snapshot, integrity } = row.proposal;
  if (
    row.proposal_schema_version !== 'dss-route-v1' ||
    integrity !== canonicalHash({ decision, scope, snapshot }) ||
    row.input_hash !== canonicalHash({ scope, snapshot, versions: decision.versions }) ||
    row.evidence_hash !==
      canonicalHash({
        versions: decision.versions,
        evidence: decision.provider_evidence,
        decision_evidence_hash: decision.decision_evidence_hash ?? null,
      })
  )
    return fail('STATE_CONFLICT', 409, { reason: 'NEW_PREVIEW_REQUIRED' });
  const groups = decision.apply_groups.filter((g) => ids.includes(g.item_id));
  if (groups.length !== ids.length) return invalid('PARTIAL_DEPENDENCY_GROUP');
  const projected = projectGroups(snapshot, groups);
  if (scope.apply_mode === 'ORDER_AND_TIME' && hasNewConflict(snapshot, projected))
    return fail('STATE_CONFLICT', 409, { reason: 'NEW_PREVIEW_REQUIRED' });
  return { groups, projected };
}
async function mutate(
  client: QueryClient,
  row: RouteRow,
  actor: string,
  groups: readonly ApplyGroup[],
  p: ProjectedRoute,
) {
  const { snapshot, decision } = row.proposal;
  const current = (
    await client.query<{ id: string; position: number }>(
      'SELECT id,position FROM activities WHERE trip_id=$1 ORDER BY position,id',
      [row.trip_id],
    )
  ).rows;
  const positions = new Map(current.map((a) => [a.id, a.position]));
  const scoped = new Set(snapshot.activities.map((a) => a.id));
  if (
    canonicalHash(current.filter((a) => scoped.has(a.id)).map((a) => a.id)) !==
    canonicalHash(snapshot.activities.map((a) => a.id))
  )
    return fail('STATE_CONFLICT', 409, { reason: 'NEW_PREVIEW_REQUIRED' });
  let order = current.map((a) => a.id);
  for (const g of groups) order = replaceOrder(order, g.before_order, g.resulting_order);
  const changes: PlanChange[] = [];
  if (!p.timed.size && !p.created.size && order.every((id, i) => id === current[i]?.id))
    return changes;
  const outcomes = new Map(
    decision.day_results.flatMap((day) => day.outcomes.map((o) => [visitId(o), o] as const)),
  );
  for (const [position, id] of order.entries()) {
    if (p.created.has(id)) {
      const a = p.activities.get(id)!,
        location = snapshot.selected_locations.find((l) => l.id === a.selected_location_id)!,
        o = outcomes.get(id)!;
      if (o.status === 'UNPLACED')
        return fail('STATE_CONFLICT', 409, { reason: 'NEW_PREVIEW_REQUIRED' });
      await client.query(
        `INSERT INTO activities(id,trip_id,selected_location_id,title,position,starts_at,ends_at,scheduled_date,
        source,created_by_user_id,duration_minutes,duration_origin,duration_policy_version)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'DSS',$9,$10,$11,$12)`,
        [
          id,
          row.trip_id,
          a.selected_location_id,
          location.name,
          position,
          a.starts_at,
          a.ends_at,
          a.scheduled_date,
          actor,
          o.timing.duration_minutes,
          o.timing.duration_origin,
          o.timing.duration_policy_version,
        ],
      );
    } else if (p.timed.has(id)) {
      const a = p.activities.get(id)!;
      await client.query(
        'UPDATE activities SET position=$3,starts_at=$4,ends_at=$5,scheduled_date=NULL,updated_at=clock_timestamp() WHERE trip_id=$1 AND id=$2',
        [row.trip_id, id, position, a.starts_at, a.ends_at],
      );
    } else if (positions.get(id) !== position) {
      await client.query(
        'UPDATE activities SET position=$3,updated_at=clock_timestamp() WHERE trip_id=$1 AND id=$2',
        [row.trip_id, id, position],
      );
    } else continue;
    changes.push({ type: 'ACTIVITY', id, action: 'UPSERT' });
  }
  return changes;
}
@Injectable()
export class DssRouteService {
  constructor(
    private readonly db: DatabaseProvider,
    private readonly travel: TravelClient,
  ) {}
  async preview(input: Request, correlation: string, deadline: number, signal?: AbortSignal) {
    const actor = uuid(input.actor_user_id),
      trip = uuid(input.trip_id),
      scope = parseRoute(parseJson(input.request_json));
    const snapshot = await this.db.withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const a = await dssAccess(client, trip, actor, scope.expected_plan_version);
      await assertDssBounds(client, a, [], [], { days: scope.days });
      return readDssSnapshot(
        client,
        a,
        scope.days.map((d) => d.scheduled_date),
        scope,
      );
    });
    const raw = await this.travel.dss(
      'RecommendRouteOrder',
      snapshot,
      scope,
      correlation,
      deadline,
      signal,
    );
    const d = validateDecision(raw, scope, snapshot);
    const apply_groups = mergeDependencies(snapshot, d).filter(
      (g) =>
        scope.apply_mode !== 'ORDER_AND_TIME' ||
        !hasNewConflict(snapshot, projectGroups(snapshot, [g])),
    );
    const decision = { ...d, apply_groups };
    const inputHash = canonicalHash({ scope, snapshot, versions: d.versions });
    const evidenceHash = canonicalHash({
      versions: d.versions,
      evidence: d.provider_evidence,
      decision_evidence_hash: d.decision_evidence_hash ?? null,
    });
    const proposal: StoredRoute = {
      scope,
      snapshot,
      decision,
      integrity: canonicalHash({ decision, scope, snapshot }),
    };
    return this.db.withTransaction(async (client) => {
      const access = await dssAccess(client, trip, actor, scope.expected_plan_version, true);
      await assertDssBounds(
        client,
        access,
        [],
        apply_groups.flatMap((g) => g.operations),
        {
          days: scope.days,
          recheck: true,
        },
      );
      const result = await client.query<RouteRow>(
        `INSERT INTO recommendation_receipts(
        trip_id,requested_by_user_id,base_plan_version,proposal,status,rule_version,input_hash,evidence_hash,proposal_schema_version,recommendation_type,expires_at)
        VALUES($1,$2,$3,$4::jsonb,'PREVIEWED',$5,$6,$7,'dss-route-v1','ROUTE_ORDER',now()+interval '30 minutes') RETURNING ${routeColumns}`,
        [
          trip,
          actor,
          scope.expected_plan_version,
          JSON.stringify(proposal),
          d.versions.algorithm,
          inputHash,
          evidenceHash,
        ],
      );
      return publicRoute(
        result.rows[0]!,
        access.archived_at === null &&
          isPlanEditor(access.role, access.plan_edit_policy, access.selected_editor),
      );
    });
  }
  validate(input: Request, correlation: string, deadline: number, signal?: AbortSignal) {
    return validateTripSchedule(
      this.db,
      this.travel,
      uuid(input.actor_user_id),
      uuid(input.trip_id),
      parseValidation(parseJson(input.request_json)),
      correlation,
      deadline,
      signal,
    );
  }
  async applyIfRoute(raw: ApplyInput, correlation: string) {
    const recommendation = uuid(raw.recommendation_id),
      actor = uuid(raw.actor_user_id),
      operation = uuid(raw.apply_request_id),
      expected = positiveRevision(raw.expected_plan_version);
    // Read only the discriminator for legacy proposals, preserving their own mutation path.
    const initial = await this.db.withTransaction(async (client) => {
      const row = (
        await client.query<RouteRow>(
          `SELECT ${routeColumns} FROM recommendation_receipts WHERE id=$1 AND recommendation_type='ROUTE_ORDER'`,
          [recommendation],
        )
      ).rows[0];
      if (row) {
        const a = await dssAccess(client, row.trip_id, actor);
        if (!isPlanEditor(a.role, a.plan_edit_policy, a.selected_editor))
          fail('PERMISSION_DENIED', 403);
      }
      return row;
    });
    if (!initial) return null;
    const ids = raw.item_ids;
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.some((id) => typeof id !== 'string' || !/^[0-9a-f]{24}$/.test(id)) ||
      new Set(ids).size !== ids.length
    )
      return invalid('PARTIAL_DEPENDENCY_GROUP');
    const itemIds = (ids as string[]).slice().sort();
    const type = 'APPLY_RECOMMENDATION',
      hash = canonicalHash({ actor, operationType: type, recommendation, expected, itemIds });
    // Project outside the write transaction. A racing successful key always takes precedence over this check.
    let prepared: ReturnType<typeof selected> | undefined;
    let projectionError: unknown;
    if (initial.status === 'PREVIEWED') {
      try {
        prepared = selected(initial, itemIds);
      } catch (e) {
        projectionError = e;
      }
    }
    return this.db.withTransaction(async (client) => {
      await lockOperation(client, operation);
      const access = await dssAccess(client, initial.trip_id, actor, undefined, true);
      if (!isPlanEditor(access.role, access.plan_edit_policy, access.selected_editor))
        return fail('PERMISSION_DENIED', 403);
      const previous = await receiptById(client, operation);
      if (previous) {
        const outcome = verifyReceipt(previous, {
          operationType: type,
          actorUserId: actor,
          requestHash: hash,
          tripId: initial.trip_id,
        });
        return outcome as ReturnType<typeof publicRoute>;
      }
      if (access.archived_at !== null) return fail('STATE_CONFLICT', 409);
      const row =
        (
          await client.query<RouteRow>(
            `SELECT ${routeColumns} FROM recommendation_receipts WHERE id=$1 FOR UPDATE`,
            [recommendation],
          )
        ).rows[0] ?? fail('RESOURCE_NOT_FOUND', 404);
      precondition(row, expected);
      if (access.plan_version !== expected)
        return fail('VERSION_CONFLICT', 409, { plan_version: access.plan_version });
      if (
        row.proposal.integrity !== initial.proposal.integrity ||
        canonicalHash(row.proposal) !== canonicalHash(initial.proposal) ||
        row.input_hash !== initial.input_hash ||
        row.evidence_hash !== initial.evidence_hash
      )
        return fail('STATE_CONFLICT', 409, { reason: 'NEW_PREVIEW_REQUIRED' });
      if (projectionError) throw projectionError;
      if (!prepared) return fail('STATE_CONFLICT', 409, { reason: 'NEW_PREVIEW_REQUIRED' });
      await assertDssBounds(
        client,
        access,
        [],
        prepared.groups.flatMap((g) => g.operations),
        {
          days: row.proposal.scope.days,
          recheck: true,
        },
      );
      const lockedSnapshot = await readDssSnapshot(
        client,
        access,
        row.proposal.scope.days.map((d) => d.scheduled_date),
        row.proposal.scope,
      );
      if (canonicalHash(lockedSnapshot) !== canonicalHash(row.proposal.snapshot))
        return fail('STATE_CONFLICT', 409, { reason: 'NEW_PREVIEW_REQUIRED' });
      const beforeDresscode = await captureDresscodeContext(client, row.trip_id);
      const changes = await mutate(client, row, actor, prepared.groups, prepared.projected);
      let version = access.plan_version;
      if (changes.length) {
        if (version >= MAX_INT32 || access.export_revision >= MAX_INT32)
          return fail('STATE_CONFLICT', 409);
        await client.query(
          'UPDATE trips SET plan_version=plan_version+1,export_revision=export_revision+1,updated_at=clock_timestamp() WHERE id=$1',
          [row.trip_id],
        );
        version++;
        await syncUpdatedDresscodeActivities(
          client,
          {
            tripId: row.trip_id,
            actorUserId: actor,
            correlationId: correlation,
            planVersion: version,
          },
          changes.map((activity) => activity.id),
        );
        await syncTypedDresscodeContext(client, {
          tripId: row.trip_id,
          actorUserId: actor,
          correlationId: correlation,
          planVersion: version,
          beforeDresscode,
        });
        await client.query(
          `INSERT INTO trip_audit_logs(trip_id,actor_user_id,action,entity_type,entity_id,from_version,to_version,details,correlation_id)
          VALUES($1,$2,$3,'RECOMMENDATION',$4,$5,$6,$7::jsonb,$8)`,
          [
            row.trip_id,
            actor,
            type,
            recommendation,
            access.plan_version,
            version,
            JSON.stringify({ item_ids: itemIds, changes: changes.length }),
            correlation,
          ],
        );
        await insertPlanUpdated(client, {
          tripId: row.trip_id,
          actorUserId: actor,
          operationId: operation,
          correlationId: correlation,
          planVersion: version,
          changes,
        });
      }
      const applied: Applied = {
        outcome: changes.length ? 'APPLIED' : 'NO_CHANGE',
        item_ids: itemIds,
        created: [...prepared.projected.created].map((id) => ({
          candidate_visit_id: id,
          activity_id: id,
        })),
      };
      const saved =
        (
          await client.query<RouteRow>(
            `UPDATE recommendation_receipts SET status='APPLIED',apply_request_id=$2,apply_fingerprint=$3,
        applied_plan_version=$4,applied_at=clock_timestamp(),apply_outcome=$5::jsonb
        WHERE id=$1 AND expires_at > clock_timestamp() RETURNING ${routeColumns}`,
            [recommendation, operation, hash, version, JSON.stringify(applied)],
          )
        ).rows[0] ?? fail('STATE_CONFLICT', 409, { reason: 'EXPIRED' });
      const result = publicRoute(saved, false);
      await insertReceipt(client, {
        operationId: operation,
        actorUserId: actor,
        tripId: row.trip_id,
        operationType: type,
        requestHash: hash,
        contextRevision: version,
        outcome: result,
        commandPayload: { recommendation, itemIds, expected },
      });
      return result;
    });
  }
}
