import type { ConfigService } from '@nestjs/config';
import { readPushScope } from '@wolfari/common';
import type { DatabaseProvider } from '@wolfari/database';

export function configuredPushScope(config: ConfigService) {
  return readPushScope(
    config.get('PUSH_DELIVERY_MODE'),
    config.get('PUSH_TRIAL_USER_ID'),
    config.get('PUSH_TRIAL_STARTED_AT'),
    config.get('PUSH_DELIVERY_STARTED_AT'),
  );
}

// Use the database clock that stamps notifications, even if the host clock drifts.
// Admin retries and automatic delivery must use a single floor for this process.
const starts = new WeakMap<DatabaseProvider, Promise<number>>();
export async function rolloutStart(
  db: DatabaseProvider,
  configured: string,
  client: Pick<DatabaseProvider, 'query'> = db,
) {
  let start = starts.get(db);
  if (!start) {
    start = client
      .query<{ started_ms: string }>(
        'SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint + 1 AS started_ms',
      )
      .then(({ rows }) => {
        const value = Number(rows[0]?.started_ms);
        if (!Number.isSafeInteger(value) || value <= 0) throw Error('PUSH_CLOCK_UNAVAILABLE');
        return value;
      })
      .catch((error) => {
        starts.delete(db);
        throw error;
      });
    starts.set(db, start);
  }
  const floor = await start;
  return Date.parse(configured) < floor ? new Date(floor).toISOString() : configured;
}

// $1 is either the approved trial user or NULL for an explicitly validated all-user
// rollout. $2 is that rollout's own cutoff. The caller must reject invalid config.
// Do not infer an original occurrence from broker receipt, retry or insertion time.
const earliest = "greatest($2::timestamptz,statement_timestamp()-interval '24 hours')";
const occurred = (key: 'occurred_at_ms' | 'earliest_at_ms') => `
  CASE WHEN jsonb_typeof(e.result->'${key}')='number'
       THEN (e.result->>'${key}')::numeric END
  BETWEEN extract(epoch FROM ${earliest})*1000 AND extract(epoch FROM n.created_at)*1000`;

export const pushNotice = `
  AND ($1::uuid IS NULL OR (n.user_id=$1::uuid AND n.type='TRIP_INVITATION'))
  AND n.created_at BETWEEN ${earliest} AND clock_timestamp()
  AND (
    (n.event_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM inbox_events e WHERE e.event_id=n.event_id
      AND e.consumer_name IN ('AutomationInvitations','AutomationDresscodeInbox',
                              'AutomationFinanceContributionInbox','AutomationFinanceReminder')
      AND (
        (${occurred('occurred_at_ms')} AND (
          (e.consumer_name='AutomationInvitations' AND e.aggregate_id::text=n.source_id AND (
            (e.event_type='MemberInvited' AND n.type='TRIP_INVITATION') OR
            (e.event_type='MemberJoined' AND n.type IN ('MEMBER_JOINED','INVITATION_ACCEPTED'))
          )) OR
          (e.consumer_name='AutomationDresscodeInbox' AND e.event_type='PlanUpdated'
           AND e.aggregate_id=n.trip_id AND n.type IN ('DRESSCODE_CONFIRMED','DRESSCODE_POLL_OPENED',
             'DRESSCODE_CANCELLED','DRESSCODE_CONTEXT_CHANGED')) OR
          (e.consumer_name='AutomationFinanceContributionInbox' AND e.result->>'outcome'='CREATED'
           AND (
             (e.event_type='ContributionRequested' AND n.type='CONTRIBUTION_REQUESTED'
               AND e.result->>'request_id'=n.source_id) OR
             (e.event_type='ContributionUpdated' AND n.type IN ('CONTRIBUTION_REVIEW',
               'CONTRIBUTION_CONFIRMED','CONTRIBUTION_REISSUED') AND e.result->>'contribution_id'=n.source_id) OR
             (e.event_type='ClosureRequested' AND n.type='CLOSURE_REQUESTED' AND e.result->>'closure_id'=n.source_id) OR
             (((e.event_type='HolderHandoverRequested' AND n.type='HOLDER_HANDOVER_REQUESTED') OR
               (e.event_type='HolderHandoverUpdated' AND n.type='HOLDER_HANDOVER_UPDATED'))
               AND e.result->>'handover_id'=n.source_id)
           ))
        )) OR
        (e.consumer_name='AutomationFinanceReminder' AND e.event_type=n.type AND e.aggregate_id::text=n.source_id
         AND n.type IN ('CONTRIBUTION_DUE_SOON','CONTRIBUTION_OVERDUE','CLOSURE_PENDING')
         AND ${occurred('earliest_at_ms')})
      )
    )) OR
    (n.event_id IS NULL AND n.type IN ('PACKING_REMINDER','ACTIVITY_REMINDER') AND EXISTS (
      SELECT 1 FROM reminders r WHERE r.id::text=n.source_id AND n.type=r.type||'_REMINDER'
        AND r.user_id=n.user_id AND r.trip_id=n.trip_id AND r.status='SENT'
        AND r.remind_at BETWEEN ${earliest} AND n.created_at
    )) OR
    (n.event_id IS NULL AND n.type='PRICE_ALERT' AND EXISTS (
      SELECT 1 FROM price_alert_candidates a
      JOIN price_watches w ON w.id=a.watch_id
      JOIN price_observations o ON o.id=a.observation_id
      WHERE a.status='NOTIFIED' AND w.id::text=n.source_id AND w.user_id=n.user_id AND w.trip_id=n.trip_id
        AND n.dedupe_key='price-alert:'||w.id::text||':'||o.id::text
        AND o.observed_at BETWEEN ${earliest} AND n.created_at
    ))
  )`;

export const pushDeliveryTime = `
  AND notification_deliveries.created_at BETWEEN ${earliest} AND clock_timestamp()`;

export const pushDelivery = `
  ${pushDeliveryTime}
  AND EXISTS (SELECT 1 FROM notifications n
              WHERE n.id=notification_deliveries.notification_id ${pushNotice})`;
