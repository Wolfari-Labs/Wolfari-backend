import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import type { QueryClient } from '../trip-common';
import { canonicalHash } from './dss-input';
import { DssRouteService } from './dss-route.service';
import { ACCESS_SQL } from './plan.projection';
import type { TravelClient } from './travel.client';

function routeFixture(changeTimes: boolean) {
  const trip = randomUUID(),
    actor = randomUUID(),
    correlation = randomUUID();
  const date = '2026-12-07';
  const ids = [randomUUID(), randomUUID()];
  const activities = ids.map((id, position) => ({
    id,
    position,
    activity_type: 'OTHER',
    selected_location_id: null,
    duration_minutes: null,
    scheduled_date: date,
    effective_date: date,
    starts_at: null,
    ends_at: null,
  }));
  const snapshot = {
    trip_id: trip,
    plan_version: 1,
    timezone: 'UTC',
    activities,
    selected_locations: [],
    candidates: [],
  };
  const day = {
    scheduled_date: date,
    requested: ids.map((id) => ({ activity_id: id })),
    available_windows: [],
    movable_activity_ids: ids,
  };
  const scope = { apply_mode: changeTimes ? 'ORDER_AND_TIME' : 'ORDER_ONLY', days: [day] };
  const group = {
    item_id: 'a'.repeat(24),
    before_order: ids,
    resulting_order: ids,
    operations: changeTimes
      ? ids.map((id, index) => ({
          type: 'SET_TIME',
          activity_id: id,
          starts_at: date + (index === 0 ? 'T09:00:00.000Z' : 'T11:00:00.000Z'),
          ends_at: date + (index === 0 ? 'T10:00:00.000Z' : 'T12:00:00.000Z'),
        }))
      : [{ type: 'REORDER', activity_ids: ids }],
  };
  const decision = { apply_groups: [group], versions: {}, provider_evidence: [], day_results: [] };
  const row = {
    id: randomUUID(),
    trip_id: trip,
    status: 'PREVIEWED',
    base_plan_version: 1,
    expired: false,
    created_at: date,
    expires_at: '2026-12-08',
    proposal_schema_version: 'dss-route-v1',
    proposal: {
      scope,
      snapshot,
      decision,
      integrity: canonicalHash({ decision, scope, snapshot }),
    },
    input_hash: canonicalHash({ scope, snapshot, versions: decision.versions }),
    evidence_hash: canonicalHash({
      versions: decision.versions,
      evidence: [],
      decision_evidence_hash: null,
    }),
  };
  const input = {
    actor_user_id: actor,
    recommendation_id: row.id,
    apply_request_id: randomUUID(),
    expected_plan_version: 1,
    item_ids: [group.item_id],
  };
  // Each actual service transaction gets its own query log. Preserve the operation receipt for replay.
  const transactions: { sql: string; args: unknown[] }[][] = [];
  let receipt: Record<string, unknown> | undefined;
  async function withTransaction<T>(work: (client: QueryClient) => Promise<T>) {
    const queries: (typeof transactions)[number] = [];
    transactions.push(queries);
    const client = {
      async query(sql: string, args: unknown[] = []) {
        queries.push({ sql, args });
        if (sql.startsWith(ACCESS_SQL))
          return {
            rows: [
              {
                id: trip,
                role: 'OWNER',
                archived_at: null,
                timezone: 'UTC',
                plan_version: 1,
                export_revision: 1,
              },
            ],
          };
        if (sql.includes('FROM trip_operations')) return { rows: receipt ? [receipt] : [] };
        if (sql.includes('FROM recommendation_receipts')) return { rows: [row] };
        if (sql.includes('FROM activities'))
          return { rows: activities.map((row) => ({ ...row, title: 'Activity' })) };
        if (sql.startsWith('UPDATE recommendation_receipts'))
          return {
            rows: [
              {
                ...row,
                status: 'APPLIED',
                applied_plan_version: args[3],
                apply_outcome: JSON.parse(String(args[4])),
              },
            ],
          };
        if (sql.startsWith('INSERT INTO trip_operations'))
          receipt = {
            trip_id: trip,
            operation_type: args[2],
            actor_user_id: actor,
            request_hash: args[4],
            state: 'SUCCEEDED',
            outcome: args[6],
          };
        return { rows: [] };
      },
    };
    return work(client as unknown as QueryClient);
  }
  const service = new DssRouteService({ withTransaction } as DatabaseProvider, {} as TravelClient);
  return {
    apply: () => service.applyIfRoute(input, correlation),
    transactions,
    trip,
    ids,
    actor,
    correlation,
  };
}

describe('DSS Apply and dresscode context', () => {
  it('batches retimed activities at the new Plan version inside the activity and outbox transaction', async () => {
    const run = routeFixture(true);
    const saved = await run.apply();
    expect(saved?.applied?.outcome).toBe('APPLIED');
    const writes = run.transactions.find((queries) =>
      queries.some(({ sql }) => sql.startsWith('UPDATE activities')),
    )!;
    expect(writes.filter(({ sql }) => sql.startsWith('UPDATE activities'))).toHaveLength(2);
    expect(
      writes.filter(({ sql }) => sql.startsWith('UPDATE dresscode_recommendations')),
    ).toHaveLength(1);
    const audits = writes.filter(({ sql }) => sql.startsWith('INSERT INTO dresscode_audit'));
    expect(audits.map(({ args }) => args)).toEqual([
      [run.trip, run.ids, run.actor, run.correlation, 2],
    ]);
    expect(writes.filter(({ sql }) => sql.startsWith('INSERT INTO outbox_events'))).toHaveLength(1);

    const beforeReplay = run.transactions.length;
    expect(await run.apply()).toEqual(saved);
    expect(
      run.transactions
        .slice(beforeReplay)
        .flat()
        .some(({ sql }) => /^(INSERT|UPDATE)/.test(sql)),
    ).toBe(false);
  });

  it('keeps dresscode snapshots and notifications untouched when Apply confirms the current order', async () => {
    const run = routeFixture(false);
    const saved = await run.apply();
    expect(saved?.applied?.outcome).toBe('NO_CHANGE');
    expect(
      run.transactions
        .flat()
        .some(({ sql }) =>
          /(?:INSERT INTO|UPDATE|DELETE FROM)\s+(?:dresscode_|outbox_events|trips)/i.test(sql),
        ),
    ).toBe(false);
  });
});
