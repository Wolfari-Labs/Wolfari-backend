import type { DatabaseProvider } from '@wolfari/database';
import {
  captureDresscodeContext,
  syncDresscodeActivity,
  syncTypedDresscodeContext,
  syncUpdatedDresscodeActivities,
} from '../dresscode/synchronization';
import {
  fail,
  insertReceipt,
  lockOperation,
  MAX_INT32,
  receiptById,
  uuid,
  verifyReceipt,
  type QueryClient,
} from '../trip-common';
import { canonicalHash } from './dss-input';
import { publicRoute, ROUTE_COLUMNS, undoable, type Applied, type RouteRow } from './dss-receipt';
import { dssAccess, type DssSnapshot } from './dss-snapshot';
import { insertPlanUpdated, type PlanChange } from './plan.events';
import { isPlanEditor } from './plan.service';

export type UndoInput = {
  actor_user_id?: unknown;
  recommendation_id?: unknown;
  undo_request_id?: unknown;
};
const OPERATION = 'UNDO_RECOMMENDATION';

/** Puts back the times, days and order of the stored snapshot and removes what Apply created. */
async function restore(
  client: QueryClient,
  trip: string,
  snapshot: DssSnapshot,
  applied: Applied,
): Promise<PlanChange[]> {
  const created = applied.created.map((item) => item.activity_id);
  const changes: PlanChange[] = [];
  if (created.length) {
    // Same cascade as deleting an activity by hand.
    const dress = await client.query<{ id: string }>(
      `DELETE FROM dress_codes WHERE trip_id=$1 AND scope_type='ACTIVITY'
       AND activity_id=ANY($2::uuid[]) RETURNING id`,
      [trip, created],
    );
    for (const { id } of dress.rows) changes.push({ type: 'DRESS_CODE', id, action: 'DELETE' });
    await client.query('DELETE FROM activities WHERE trip_id=$1 AND id=ANY($2::uuid[])', [
      trip,
      created,
    ]);
    for (const id of created) changes.push({ type: 'ACTIVITY', id, action: 'DELETE' });
  }
  const saved = snapshot.activities;
  const restored = await client.query<{ id: string }>(
    `UPDATE activities a SET position=(v.ord-1)::integer,updated_at=clock_timestamp(),
       starts_at=CASE WHEN s.id IS NULL THEN a.starts_at ELSE s.starts_at END,
       ends_at=CASE WHEN s.id IS NULL THEN a.ends_at ELSE s.ends_at END,
       scheduled_date=CASE WHEN s.id IS NULL THEN a.scheduled_date ELSE s.scheduled_date END
     FROM unnest($2::uuid[]) WITH ORDINALITY AS v(id,ord)
     LEFT JOIN unnest($3::uuid[],$4::timestamptz[],$5::timestamptz[],$6::date[])
       AS s(id,starts_at,ends_at,scheduled_date) ON s.id=v.id
     WHERE a.trip_id=$1 AND a.id=v.id AND (a.position<>v.ord-1 OR (s.id IS NOT NULL AND
       (a.starts_at,a.ends_at,a.scheduled_date) IS DISTINCT FROM (s.starts_at,s.ends_at,s.scheduled_date)))
     RETURNING a.id`,
    [
      trip,
      applied.previous_order,
      saved.map((a) => a.id),
      saved.map((a) => a.starts_at),
      saved.map((a) => a.ends_at),
      saved.map((a) => a.scheduled_date),
    ],
  );
  for (const { id } of restored.rows) changes.push({ type: 'ACTIVITY', id, action: 'UPSERT' });
  return changes;
}

/**
 * Takes one applied plan back. It is refused as soon as anyone has changed the plan since, because
 * the stored snapshot no longer describes what would be overwritten.
 */
export function undoRoute(db: DatabaseProvider, input: UndoInput, correlation: string) {
  const actor = uuid(input.actor_user_id),
    recommendation = uuid(input.recommendation_id),
    operation = uuid(input.undo_request_id);
  const hash = canonicalHash({ actor, operationType: OPERATION, recommendation });
  return db.withTransaction(async (client) => {
    await lockOperation(client, operation);
    const target =
      (
        await client.query<{ trip_id: string }>(
          "SELECT trip_id FROM recommendation_receipts WHERE id=$1 AND recommendation_type='ROUTE_ORDER'",
          [recommendation],
        )
      ).rows[0] ?? fail('RESOURCE_NOT_FOUND', 404);
    // Same lock order as Apply: trip, membership, recommendation.
    const access = await dssAccess(client, target.trip_id, actor, undefined, true);
    if (!isPlanEditor(access.role, access.plan_edit_policy, access.selected_editor))
      return fail('PERMISSION_DENIED', 403);
    const previous = await receiptById(client, operation);
    if (previous)
      return verifyReceipt(previous, {
        operationType: OPERATION,
        actorUserId: actor,
        requestHash: hash,
        tripId: target.trip_id,
      }) as ReturnType<typeof publicRoute>;
    if (access.archived_at !== null) return fail('STATE_CONFLICT', 409);
    const row =
      (
        await client.query<RouteRow>(
          `SELECT ${ROUTE_COLUMNS} FROM recommendation_receipts WHERE id=$1 FOR UPDATE`,
          [recommendation],
        )
      ).rows[0] ?? fail('RESOURCE_NOT_FOUND', 404);
    const applied = row.apply_outcome;
    if (applied?.undone_plan_version)
      return fail('STATE_CONFLICT', 409, { reason: 'ALREADY_UNDONE' });
    if (row.status !== 'APPLIED' || !applied || !undoable(applied))
      return fail('STATE_CONFLICT', 409, { reason: 'NOTHING_TO_UNDO' });
    if (access.plan_version !== row.applied_plan_version)
      return fail('STATE_CONFLICT', 409, { reason: 'PLAN_CHANGED' });
    if (access.plan_version >= MAX_INT32 || access.export_revision >= MAX_INT32)
      return fail('STATE_CONFLICT', 409);

    const beforeDresscode = await captureDresscodeContext(client, row.trip_id);
    const changes = await restore(client, row.trip_id, row.proposal.snapshot, applied);
    const version = access.plan_version + 1;
    await client.query(
      'UPDATE trips SET plan_version=plan_version+1,export_revision=export_revision+1,updated_at=clock_timestamp() WHERE id=$1',
      [row.trip_id],
    );
    const context = {
      tripId: row.trip_id,
      actorUserId: actor,
      correlationId: correlation,
      planVersion: version,
    };
    const touched = changes.filter((change) => change.type === 'ACTIVITY');
    for (const { id, action } of touched)
      if (action === 'DELETE')
        await syncDresscodeActivity(client, { ...context, activityId: id, kind: 'DELETED' });
    await syncUpdatedDresscodeActivities(
      client,
      context,
      touched.filter((change) => change.action === 'UPSERT').map((change) => change.id),
    );
    await syncTypedDresscodeContext(client, { ...context, beforeDresscode });
    await client.query(
      `INSERT INTO trip_audit_logs(trip_id,actor_user_id,action,entity_type,entity_id,from_version,to_version,details,correlation_id)
       VALUES($1,$2,$3,'RECOMMENDATION',$4,$5,$6,$7::jsonb,$8)`,
      [
        row.trip_id,
        actor,
        OPERATION,
        recommendation,
        access.plan_version,
        version,
        JSON.stringify({ changes: changes.length }),
        correlation,
      ],
    );
    await insertPlanUpdated(client, { ...context, operationId: operation, changes });
    const undone = (
      await client.query<RouteRow>(
        `UPDATE recommendation_receipts
         SET apply_outcome=apply_outcome || jsonb_build_object('undone_plan_version',$2::int)
         WHERE id=$1 RETURNING ${ROUTE_COLUMNS}`,
        [recommendation, version],
      )
    ).rows[0]!;
    const result = publicRoute(undone, true);
    await insertReceipt(client, {
      operationId: operation,
      actorUserId: actor,
      tripId: row.trip_id,
      operationType: OPERATION,
      requestHash: hash,
      contextRevision: version,
      outcome: result,
      commandPayload: { recommendation },
    });
    return result;
  });
}
