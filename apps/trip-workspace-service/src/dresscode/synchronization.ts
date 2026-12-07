import { fail, type QueryClient } from '../trip-common';

type ActivityContext = {
  tripId: string;
  actorUserId: string;
  correlationId: string;
  planVersion?: number;
};

async function invalidateRecommendations(client: QueryClient, tripId: string) {
  await client.query(
    'UPDATE dresscode_recommendations SET invalidated_at=clock_timestamp() WHERE trip_id=$1 AND invalidated_at IS NULL',
    [tripId],
  );
}

/** Legacy writers may edit their own records, but formal decisions change through versioned drafts. */
export async function assertLegacyDresscodeMutable(
  client: QueryClient,
  tripId: string,
  dressCodeId: string,
) {
  const managed = await client.query(
    'SELECT id FROM dresscode_decisions WHERE trip_id=$1 AND legacy_dress_code_id=$2 AND active LIMIT 1',
    [tripId, dressCodeId],
  );
  if (managed.rows.length)
    return fail('STATE_CONFLICT', 409, { reason: 'DRESSCODE_DECISION_MANAGED' });
}

export async function syncDresscodeTripContext(
  client: QueryClient,
  input: { tripId: string; actorUserId: string; correlationId: string; planVersion: number },
) {
  await invalidateRecommendations(client, input.tripId);
  const affected = await client.query<{ id: string }>(
    `INSERT INTO dresscode_audit(trip_id,proposal_id,action,actor_user_id,correlation_id,details,plan_version)
     SELECT $1,p.id,'CONTEXT_CHANGED',$2,$3,
       jsonb_build_object('reason','TRIP_TIMEZONE_OR_DATES_CHANGED'),$4
     FROM dresscode_proposals p WHERE p.trip_id=$1 AND p.status<>'CANCELLED'
       AND EXISTS(SELECT 1 FROM dresscode_decisions d WHERE d.proposal_id=p.id AND d.active)
     RETURNING proposal_id AS id`,
    [input.tripId, input.actorUserId, input.correlationId, input.planVersion],
  );
  return affected.rows.map((row) => row.id);
}

/**
 * Run inside the activity command transaction, while the Trip row is locked.
 * Historical activity references intentionally survive removal of the activity.
 */
export async function syncDresscodeActivity(
  client: QueryClient,
  input: ActivityContext & {
    activityId: string;
    kind: 'UPDATED' | 'DELETED';
    operationId?: string;
  },
) {
  if (input.kind === 'UPDATED')
    return syncUpdatedDresscodeActivities(client, input, [input.activityId]);
  await invalidateRecommendations(client, input.tripId);
  // Capture relevance before cancellation clears active decisions and open poll state.
  await client.query(
    `INSERT INTO dresscode_audit(trip_id,proposal_id,action,actor_user_id,correlation_id,details,plan_version)
     SELECT $1,p.id,
       CASE
         WHEN p.scope_type<>'ACTIVITY' THEN 'CONTEXT_CHANGED'
         WHEN p.status='VOTING' OR EXISTS(SELECT 1 FROM dresscode_decisions d WHERE d.proposal_id=p.id AND d.active)
           THEN 'ACTIVITY_CANCELLED'
         ELSE 'ACTIVITY_REFERENCE_REMOVED'
       END,
       $3,$4,jsonb_build_object('activity_id',$2::text,'reason','ACTIVITY_REMOVED'),$5
     FROM dresscode_proposals p WHERE p.trip_id=$1 AND p.status<>'CANCELLED' AND
       (p.scope_type<>'ACTIVITY' OR p.target_id=$2)`,
    [
      input.tripId,
      input.activityId,
      input.actorUserId,
      input.correlationId,
      input.planVersion ?? null,
    ],
  );
  await client.query(
    `UPDATE dresscode_polls SET status='CANCELLED',closed_at=clock_timestamp()
       WHERE trip_id=$1 AND status='OPEN' AND proposal_id IN
         (SELECT id FROM dresscode_proposals WHERE trip_id=$1 AND scope_type='ACTIVITY' AND target_id=$2)`,
    [input.tripId, input.activityId],
  );
  await client.query(
    `UPDATE dresscode_proposals SET status='CANCELLED',version=version+1,updated_at=clock_timestamp()
       WHERE trip_id=$1 AND scope_type='ACTIVITY' AND target_id=$2 AND status<>'CANCELLED'`,
    [input.tripId, input.activityId],
  );
  await client.query(
    `UPDATE dresscode_decisions SET active=false,ended_at=clock_timestamp()
       WHERE trip_id=$1 AND scope_key=$2 AND active`,
    [input.tripId, `ACTIVITY:${input.activityId}`],
  );
}

/** A Plan command can update several activities at one version. Audit each relevant proposal once. */
export async function syncUpdatedDresscodeActivities(
  client: QueryClient,
  input: ActivityContext,
  activityIds: readonly string[],
) {
  if (!activityIds.length) return;
  await invalidateRecommendations(client, input.tripId);
  await client.query(
    `INSERT INTO dresscode_audit(trip_id,proposal_id,action,actor_user_id,correlation_id,details,plan_version)
     SELECT $1,p.id,'CONTEXT_CHANGED',$3,$4,
       jsonb_build_object('reason','RECHECK_WEATHER_AND_SCOPE') ||
       CASE WHEN p.scope_type='ACTIVITY' THEN jsonb_build_object('activity_id',p.target_id)
            WHEN cardinality($2::text[])=1 THEN jsonb_build_object('activity_id',($2::text[])[1])
            ELSE jsonb_build_object('activity_count',cardinality($2::text[])) END,
       $5
     FROM dresscode_proposals p WHERE p.trip_id=$1 AND p.status<>'CANCELLED'
       AND (p.scope_type<>'ACTIVITY' OR p.target_id=ANY($2::text[]))`,
    [input.tripId, activityIds, input.actorUserId, input.correlationId, input.planVersion ?? null],
  );
}
