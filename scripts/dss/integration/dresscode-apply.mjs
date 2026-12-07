import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export async function exerciseDresscodeApply({
  trip, place, addActivity, firstDate, scope, preview, apply, effects, owner,
  request, bearer, db, transaction, status, pass,
}) {
  const t = await trip('Dresscode and route Apply');
  const activity = await addActivity(t, await place(t, 10), 0, firstDate);
  const path = `/api/v1/trips/${t.id}/dresscode`;
  const post = async (suffix, body) => {
    const response = await request(`${path}/${suffix}`, 'POST', body, {
      ...bearer(owner), 'idempotency-key': randomUUID(),
    });
    status(response, 201);
    return response.body.data;
  };
  const selected = { scope_type: 'ACTIVITY', target_id: activity };
  const proposal = await post('proposals', {
    ...selected,
    expected_plan_version: t.plan_version,
    title: 'Activity outfit',
    options: [{ label: 'White', colors: [{ id: 'white', name_vi: 'Trắng', hex: '#FFFFFF' }] }],
  });
  const decision = await post('decisions', {
    expected_plan_version: proposal.plan_version,
    expected_scope_version: 0,
    proposal_id: proposal.id,
    option_id: proposal.options[0].id,
  });
  t.plan_version = decision.plan_version;
  const suggestion = await post('recommendations', selected);
  const read = async () => {
    const response = await request(path, 'GET', undefined, bearer(owner));
    status(response, 200);
    const [saved] = await db(
      'SELECT invalidated_at FROM dresscode_recommendations WHERE id=$1 AND trip_id=$2',
      [suggestion.recommendation_id, t.id],
    );
    assert.ok(saved);
    const data = response.body.data;
    return {
      invalidatedAt: saved.invalidated_at,
      history: data.history,
      active: data.effective_by_activity.find((entry) => entry.activity_id === activity)?.decision_id,
    };
  };
  const before = await read();
  assert.equal(before.active, decision.id);
  assert.equal(before.invalidatedAt, null);
  const days = [scope(firstDate, [{ activity_id: activity }])];
  const noop = await preview(t, days);
  const noChange = await apply(noop, noop.apply_groups.map((group) => group.item_id), randomUUID());
  status(noChange, 200);
  assert.equal(noChange.body.data.applied.outcome, 'NO_CHANGE');
  assert.deepEqual(await read(), before);

  const route = await preview(t, days, owner, 'ORDER_AND_TIME');
  assert.ok(route.apply_groups.some((group) =>
    group.operations.some((op) => op.type === 'SET_TIME' && op.activity_id === activity)));
  const items = route.apply_groups.map((group) => group.item_id);
  const key = randomUUID();
  assert.deepEqual(await read(), before);
  const originalPlan = await effects(t);
  // Reject the final Apply operation receipt, after all domain updates and outbox writes.
  await db(`CREATE FUNCTION dss_dresscode_abort_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'injected DSS final receipt rollback'; END $$;
    CREATE TRIGGER dss_dresscode_abort_receipt BEFORE INSERT ON trip_operations
      FOR EACH ROW WHEN (NEW.operation_id = '${key}'::uuid)
      EXECUTE FUNCTION dss_dresscode_abort_receipt()`);
  try {
    const failed = await apply(route, items, key);
    assert.ok(failed.status >= 500, JSON.stringify(failed.body));
    assert.deepEqual(await read(), before);
    assert.deepEqual(await effects(t), originalPlan);
  } finally {
    await db('DROP TRIGGER dss_dresscode_abort_receipt ON trip_operations; DROP FUNCTION dss_dresscode_abort_receipt()');
  }
  const applied = await apply(route, items, key);
  status(applied, 200);
  const version = applied.body.data.applied_plan_version;
  assert.equal(applied.body.data.applied.outcome, 'APPLIED');
  assert.equal(version, t.plan_version + 1);
  const after = await read();
  assert.ok(after.invalidatedAt);
  assert.equal(after.active, decision.id);
  const warnings = after.history.filter((entry) =>
    entry.proposal_id === proposal.id && entry.action === 'CONTEXT_CHANGED');
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].details.activity_id, activity);
  const { DresscodeNotificationContextService } =
    require('../../../apps/trip-workspace-service/dist/dresscode-notification-context.js');
  const contextService = new DresscodeNotificationContextService({
    withTransaction: (work) => transaction('trip', work),
  });
  const context = await contextService.get({ tripId: t.id, sourceVersion: version });
  assert.deepEqual(context.notifications.map((notice) => [notice.type, notice.source_id, notice.recipient_ids]),
    [['DRESSCODE_CONTEXT_CHANGED', warnings[0].id, [owner.id]]]);
  const updatedPlan = await effects(t);
  assert.equal(updatedPlan.events, originalPlan.events + 1);
  const replay = await apply(route, items, key);
  status(replay, 200);
  assert.deepEqual(replay.body.data, applied.body.data);
  assert.deepEqual(await read(), after);
  assert.deepEqual(await effects(t), updatedPlan);
  pass('Timed DSS Apply retains the outfit decision, invalidates the suggestion and emits one notification source; preview, no-op, rollback and replay preserve Dresscode state');
}
