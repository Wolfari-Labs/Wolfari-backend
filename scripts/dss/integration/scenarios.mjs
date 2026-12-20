import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DSS_POLICY } from '@wolfari/dss-core';
import { apiCapScenario } from '../load/api.mjs';
import { exerciseDresscodeApply } from './dresscode-apply.mjs';

const minute = 60_000;
const day = 86_400_000;
const status = (response, expected) =>
  assert.equal(response.status, expected, JSON.stringify(response.body));
const field = (value, id) => ({
  value,
  origin: 'PROVIDER',
  status: 'SOURCE_SUPPORTED',
  stale: false,
  evidence: {
    source: 'TEST_FIXTURE',
    record_id: id,
    revision: 'TEST_FIXTURE-catalog-v1',
    license: 'TEST_FIXTURE',
    attribution: 'Synthetic DSS isolated test',
    fetched_at: new Date().toISOString(),
  },
});

export async function runDssScenarios({
  request,
  query,
  transaction,
  bearer,
  account,
  tripBody,
  pass,
  routing,
  stopTravel,
  rollback,
  incompleteDecision,
}) {
  let invalidDecision;
  const owner = await account('DSS Owner');
  const member = await account('DSS Editor');
  const firstDate = new Date(Date.now() + 3 * day).toISOString().slice(0, 10);
  const secondDate = new Date(Date.now() + 4 * day).toISOString().slice(0, 10);
  const time = (date, hhmm) => date + 'T' + hhmm + ':00+07:00';
  const db = (sql, params) => query('trip', sql, params);
  const getRow = async (sql, params) => (await db(sql, params))[0];
  const trip = async (label) => {
    const response = await request(
      '/api/v1/trips',
      'POST',
      {
        ...tripBody('DSS ' + label),
        start_at: time(firstDate, '00:00'),
        end_at: time(secondDate, '23:59'),
      },
      bearer(owner),
    );
    status(response, 201);
    return response.body.data;
  };
  async function place(t, index) {
    const id = randomUUID(),
      latitude = 16.05 + index / 1000,
      longitude = 108.21 + index / 1000;
    const facts = {
      version: 'dss-facts-v1',
      canonical_key: 'test:' + id,
      catalog_revision: 'TEST_FIXTURE-catalog-v1',
      coordinates: field({ latitude, longitude, quality: 'ENTRANCE', pileup: false }, id),
      region: field(
        { code: '48', boundary_revision: '8b78ba5118715e1fa81769286724db79346abf52' },
        id,
      ),
      duration_minutes: field(30, id),
      hours: field(
        {
          raw: 'test-fixture hours',
          kind: 'ACCESS',
          timezone: 'Asia/Ho_Chi_Minh',
          parser_version: 'TEST_FIXTURE-v1',
          windows: [],
          exceptions: [firstDate, secondDate].map((date) => ({
            date,
            windows: [{ start_minute: 0, end_minute: 1440 }],
          })),
        },
        id,
      ),
    };
    await db(
      `INSERT INTO selected_locations(id,trip_id,name,latitude,longitude,planning_facts,created_by_user_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, t.id, 'DSS synthetic ' + index, latitude, longitude, facts, owner.id],
    );
    return id;
  }
  const addActivity = async (t, loc, position, date, start, end) => {
    const id = randomUUID();
    await db(
      `INSERT INTO activities(id,trip_id,selected_location_id,title,position,scheduled_date,starts_at,ends_at,created_by_user_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        id,
        t.id,
        loc,
        'Test activity ' + position,
        position,
        start ? null : date,
        start ? time(date, start) : null,
        end ? time(date, end) : null,
        owner.id,
      ],
    );
    return id;
  };
  const plan = (t) => request('/api/v1/trips/' + t.id + '/plan', 'GET', undefined, bearer(owner));
  const effects = (t) =>
    getRow(
      `SELECT plan_version,export_revision,
      (SELECT count(*)::int FROM activities WHERE trip_id=$1) AS activities,
      (SELECT count(*)::int FROM trip_audit_logs WHERE trip_id=$1) AS audits,
      (SELECT count(*)::int FROM outbox_events WHERE trip_id=$1) AS events,
      (SELECT count(*)::int FROM trip_operations WHERE trip_id=$1) AS receipts
      FROM trips WHERE id=$1`,
      [t.id],
    );
  const seenReceipt = (id) =>
    getRow(
      'SELECT status,apply_request_id,applied_plan_version FROM recommendation_receipts WHERE id=$1',
      [id],
    );
  const scope = (date, requested) => ({
    scheduled_date: date,
    requested,
    movable_activity_ids: [],
    available_windows: [{ starts_at: time(date, '08:00'), ends_at: time(date, '18:00') }],
  });
  const createIntent = (loc) => ({
    selected_location_id: loc,
    occurrence_key: randomUUID(),
    intent: 'CREATE_ACTIVITY',
  });
  const preview = async (t, days, user = owner, applyMode = 'ORDER_ONLY') => {
    const result = await request(
      '/api/v1/trips/' + t.id + '/recommendations/route-order',
      'POST',
      {
        expected_plan_version: t.plan_version,
        travel_mode: 'DRIVING',
        apply_mode: applyMode,
        days,
      },
      bearer(user),
    );
    status(result, 200);
    const payload = result.body.data;
    assert.equal(payload.input_plan_version, t.plan_version);
    assert.ok(payload.recommendation_id && payload.input_hash && payload.evidence_hash);
    assert.equal(Date.parse(payload.expires_at) - Date.parse(payload.generated_at), 30 * minute);
    return payload;
  };
  const apply = (p, items, key, user = owner) =>
    request(
      '/api/v1/recommendations/' + p.recommendation_id + '/apply',
      'POST',
      { expected_plan_version: p.input_plan_version, item_ids: items },
      { ...bearer(user), 'idempotency-key': key },
    );
  const ignore = (p, user = owner) =>
    request('/api/v1/recommendations/' + p.recommendation_id + '/ignore', 'POST', {}, bearer(user));
  const validate = (t, body, user = owner) =>
    request(
      '/api/v1/trips/' + t.id + '/schedule-validation',
      'POST',
      { expected_plan_version: t.plan_version, ...body },
      bearer(user),
    );
  const grant = async (t) => {
    await db("UPDATE trips SET plan_edit_policy='SELECTED_MEMBERS' WHERE id=$1", [t.id]);
    const m = await getRow(
      "INSERT INTO trip_members(trip_id,user_id,role,joined_at) VALUES($1,$2,'MEMBER',now()) RETURNING id",
      [t.id, member.id],
    );
    const edit = () =>
      db(
        'INSERT INTO trip_plan_editors(trip_id,trip_member_id,granted_by_user_id) VALUES($1,$2,$3)',
        [t.id, m.id, owner.id],
      );
    const revoke = () =>
      db('DELETE FROM trip_plan_editors WHERE trip_id=$1 AND trip_member_id=$2', [t.id, m.id]);
    return { edit, revoke };
  };

  if (rollback) {
    await rollback({ trip, place, plan, effects, scope, createIntent, preview, apply, status, seenReceipt, firstDate });
    return;
  }
  // Each case owns a freshly created trip in a random Compose project.
  await exerciseDresscodeApply({
    trip, place, addActivity, firstDate, scope, preview, apply, effects, owner,
    request, bearer, db, transaction, status, pass,
  });
  await apiCapScenario({
    trip,
    place,
    scope,
    createIntent,
    request,
    bearer,
    owner,
    firstDate,
    secondDate,
    effects,
    routing,
    pass,
  });
  // Exercise all three subset compositions with identical independent day inputs.
  for (const selected of [[1], [0], [0, 1]]) {
    const t = await trip('subset ' + selected.join('-'));
    const p1 = await place(t, 0),
      p2 = await place(t, 1);
    const context = await addActivity(t, p2, 0, secondDate, '16:00', '16:10');
    const before = await effects(t),
      oldContext = await getRow('SELECT starts_at,ends_at FROM activities WHERE id=$1', [context]);
    const rights = await grant(t);
    const p = await preview(
      t,
      [scope(firstDate, [createIntent(p1)]), scope(secondDate, [createIntent(p2)])],
      member,
    );
    assert.equal(p.counts.requested, 2);
    assert.equal(p.counts.unplaced, 0);
    assert.deepEqual(await effects(t), before);
    assert.equal(p.apply_groups.length, 2);
    const keys = [firstDate, secondDate].map((date) => {
      const groups = p.apply_groups.filter((g) => g.dates.includes(date));
      assert.equal(groups.length, 1);
      return groups[0].item_id;
    });
    const items = selected.map((i) => keys[i]);
    const key = randomUUID();
    status(await apply(p, items, key, member), 403);
    await rights.edit();
    // Concurrent same-key Apply followed by lost-response replay.
    const responses = await Promise.all([
      apply(p, items, key, member),
      apply(p, items, key, member),
    ]);
    for (const response of responses) status(response, 200);
    assert.deepEqual(responses[0].body.data, responses[1].body.data);
    const replay = await apply(p, items, key, member);
    status(replay, 200);
    assert.deepEqual(replay.body.data, responses[0].body.data);
    const after = await effects(t);
    assert.equal(after.activities - before.activities, selected.length);
    assert.equal(after.plan_version - before.plan_version, 1);
    assert.equal(after.events - before.events, 1);
    assert.equal(after.receipts - before.receipts, 1);
    assert.equal(after.audits - before.audits, 1);
    const actual = await db(
      'SELECT id,selected_location_id,position,starts_at,ends_at FROM activities WHERE trip_id=$1 ORDER BY position',
      [t.id],
    );
    assert.deepEqual(
      actual.map((row) => row.position),
      actual.map((_, i) => i),
    );
    assert.deepEqual(
      actual
        .filter((row) => row.id !== context)
        .map((row) => row.selected_location_id)
        .sort(),
      selected.map((i) => [p1, p2][i]).sort(),
    );
    assert.deepEqual(
      await getRow('SELECT starts_at,ends_at FROM activities WHERE id=$1', [context]),
      oldContext,
    );
    assert.equal((await seenReceipt(p.recommendation_id)).status, 'APPLIED');
    const otherSubset = items.length === 2 ? [items[0]] : keys;
    status(await apply(p, otherSubset, key, member), 409);
    status(await apply(p, otherSubset, randomUUID(), member), 409);
    await rights.revoke();
    status(await apply(p, items, key, member), 403);
    assert.deepEqual(await effects(t), after);
    pass(
      'E2-14/16/18/20/21 selected dates ' +
        selected.join('+') +
        ' persist only their creates; current permission, key replay and group consumption',
    );
  }
  {
    const t = await trip('failure rollback');
    const loc = await place(t, 0);
    const p = await preview(t, [scope(firstDate, [createIntent(loc)])]);
    const items = [p.apply_groups[0].item_id],
      key = randomUUID();
    const before = await effects(t);
    await db(`CREATE FUNCTION dss_apply_rollback_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected DSS rollback'; END $$;
      CREATE TRIGGER dss_apply_rollback_fixture BEFORE INSERT ON outbox_events
        FOR EACH ROW EXECUTE FUNCTION dss_apply_rollback_fixture()`);
    try {
      const failed = await apply(p, items, key);
      assert.ok(failed.status >= 500, JSON.stringify(failed.body));
      assert.deepEqual(await effects(t), before);
      assert.equal((await seenReceipt(p.recommendation_id)).status, 'PREVIEWED');
    } finally {
      await db(
        'DROP TRIGGER dss_apply_rollback_fixture ON outbox_events; DROP FUNCTION dss_apply_rollback_fixture()',
      );
    }
    status(await apply(p, items, key), 200);
    assert.equal((await seenReceipt(p.recommendation_id)).status, 'APPLIED');
    pass(
      'E2-22 injected outbox failure rolls back Plan, version, audit, operations and proposal; same key recovers',
    );
  }
  {
    const t = await trip('time patches');
    const loc = await place(t, 0),
      a = await addActivity(t, loc, 0, firstDate);
    const p = await preview(t, [scope(firstDate, [{ activity_id: a }])], owner, 'ORDER_AND_TIME');
    const group = p.apply_groups[0],
      patch = group?.operations.find((op) => op.type === 'SET_TIME' && op.activity_id === a);
    assert.ok(patch, 'The day-only activity needs an explicit SET_TIME operation');
    status(await apply(p, [group.item_id], randomUUID()), 200);
    const row = await getRow(
      'SELECT starts_at,ends_at,scheduled_date FROM activities WHERE id=$1',
      [a],
    );
    assert.equal(row.starts_at.getTime(), Date.parse(patch.starts_at));
    assert.equal(row.ends_at.getTime(), Date.parse(patch.ends_at));
    assert.equal(row.scheduled_date, null);
    pass(
      'E2-17 ORDER_AND_TIME saves only the previewed instants and respects the day-only schema constraint',
    );
  }
  {
    const t = await trip('cross-midnight group');
    const loc = await place(t, 0);
    const fixed = randomUUID();
    await db(
      `INSERT INTO activities(id,trip_id,selected_location_id,title,position,starts_at,ends_at,created_by_user_id)
      VALUES($1,$2,$3,'Boundary context',0,$4,$5,$6)`,
      [fixed, t.id, loc, time(firstDate, '23:55'), time(secondDate, '00:05'), owner.id],
    );
    const p = await preview(t, [
      scope(firstDate, [createIntent(loc)]),
      scope(secondDate, [createIntent(loc)]),
    ]);
    assert.equal(p.apply_groups.length, 1);
    const group = p.apply_groups[0];
    assert.deepEqual([...group.dates].sort(), [firstDate, secondDate]);
    assert.equal(group.operations.filter((op) => op.type === 'CREATE_ACTIVITY').length, 2);
    const unknown = group.item_id === '0'.repeat(24) ? '1'.repeat(24) : '0'.repeat(24);
    const before = await effects(t);
    const partial = await apply(p, [unknown], randomUUID());
    status(partial, 400);
    assert.deepEqual(partial.body.error.details, { reason: 'PARTIAL_DEPENDENCY_GROUP' });
    assert.deepEqual(await effects(t), before);
    status(await apply(p, [group.item_id], randomUUID()), 200);
    const after = await effects(t);
    assert.equal(after.activities, before.activities + 2);
    const a = await getRow('SELECT starts_at,ends_at FROM activities WHERE id=$1', [fixed]);
    assert.equal(+a.starts_at, Date.parse(time(firstDate, '23:55')));
    assert.equal(+a.ends_at, Date.parse(time(secondDate, '00:05')));
    pass(
      'E2-15 one atomic group owns the shared midnight reservation and rejects an unissued component ID',
    );
  }
  {
    const t = await trip('input validation'),
      a = randomUUID();
    const send = (days) =>
      request(
        '/api/v1/trips/' + t.id + '/recommendations/route-order',
        'POST',
        {
          expected_plan_version: t.plan_version,
          travel_mode: 'DRIVING',
          apply_mode: 'ORDER_ONLY',
          days,
        },
        bearer(owner),
      );
    const before = await effects(t);
    const duplicate = await send([scope(firstDate, [{ activity_id: a }, { activity_id: a }])]);
    status(duplicate, 400);
    assert.deepEqual(duplicate.body.error.details, { reason: 'DUPLICATE_REFERENCE' });
    const capped = await send([
      scope(
        firstDate,
        Array.from({ length: 51 }, () => ({ activity_id: randomUUID() })),
      ),
    ]);
    status(capped, 422);
    assert.equal(capped.body.error.code, 'DSS_SCOPE_TOO_LARGE');
    assert.partialDeepStrictEqual(capped.body.error.details, {
      actual: 51,
      limit: 50,
      split_by: 'day',
    });
    assert.deepEqual(await effects(t), before);
    pass(
      'E2-09/13 duplicate activity references reject and requested cap counts missing IDs before lookup',
    );
  }
  {
    const t = await trip('DSS trip bounds');
    const loc = await place(t, 41);
    const nextDate = new Date(Date.parse(secondDate) + day).toISOString().slice(0, 10);
    const visit = createIntent(loc);
    const start = time(firstDate, '09:00');
    const end = time(secondDate, '17:00');
    await db('UPDATE trips SET start_at=$2,end_at=$3 WHERE id=$1', [t.id, start, end]);
    const before = await effects(t);
    const window = (date, lo, hi) => ({
      ...scope(date, [visit]),
      available_windows: [{ starts_at: lo, ends_at: hi }],
    });
    for (const [input, reason] of [
      [scope(firstDate, [visit]), 'OUTSIDE_TRIP'],
      [scope(secondDate, [visit]), 'OUTSIDE_TRIP'],
      [scope(nextDate, [visit]), 'OUTSIDE_TRIP'],
      [window(firstDate, start, time(secondDate, '00:01')), 'INVALID_AVAILABLE_WINDOWS'],
    ]) {
      const rejected = await request(
        '/api/v1/trips/' + t.id + '/recommendations/route-order',
        'POST',
        { expected_plan_version: t.plan_version, travel_mode: 'DRIVING', apply_mode: 'ORDER_ONLY', days: [input] },
        bearer(owner),
      );
      status(rejected, 400);
      assert.equal(rejected.body.error.details.reason, reason);
    }
    assert.equal((await db('SELECT id FROM recommendation_receipts WHERE trip_id=$1', [t.id])).length, 0);
    const exact = await preview(t, [window(firstDate, start, time(secondDate, '00:00'))]);
    const timed = await preview(t, [window(secondDate, time(secondDate, '08:00'), end)], owner, 'ORDER_AND_TIME');
    assert.equal(exact.apply_groups.length, 1);
    assert.ok(timed.apply_groups[0].operations.some((op) => op.type === 'SET_TIME'));
    // Simulate a legacy receipt after trip dates changed without a plan version bump.
    await db('UPDATE trips SET start_at=$2,end_at=$3 WHERE id=$1', [
      t.id, time(secondDate, '12:00'), end,
    ]);
    for (const p of [exact, timed]) {
      const declined = await apply(p, [p.apply_groups[0].item_id], randomUUID());
      status(declined, 409);
      assert.equal(declined.body.error.details.reason, 'NEW_PREVIEW_REQUIRED');
      assert.equal((await seenReceipt(p.recommendation_id)).status, 'PREVIEWED');
    }
    assert.deepEqual(await effects(t), before);
    const candidate = randomUUID();
    const create = {
      type: 'CREATE_ACTIVITY', candidate_visit_id: candidate, selected_location_id: loc,
      duration_minutes: 30, scheduled_date: secondDate,
    };
    for (const proposed_changes of [
      [{ ...create, scheduled_date: firstDate }],
      [create, { type: 'SET_TIME', activity_id: candidate, starts_at: time(secondDate, '11:59'), ends_at: end }],
      [create, { type: 'SET_TIME', activity_id: candidate, starts_at: end, ends_at: time(secondDate, '17:01') }],
    ]) {
      const rejected = await validate(t, { dates: [firstDate, secondDate], proposed_changes });
      status(rejected, 400);
      assert.equal(rejected.body.error.details.reason, 'OUTSIDE_TRIP');
    }
    status(await validate(t, { dates: [firstDate] }), 200);
    status(await validate(t, {
      dates: [secondDate],
      proposed_changes: [create, {
        type: 'SET_TIME', activity_id: candidate, starts_at: time(secondDate, '12:00'), ends_at: end,
      }],
    }), 200);
    assert.deepEqual(await effects(t), before);
    pass('DS02 and DS04 respect local dates and exact Trip boundaries without mutating stale proposals or drafts');
  }
  {
    const t = await trip('DSS Ignore authority');
    const loc = await place(t, 42);
    const make = (actor) => preview(t, [scope(firstDate, [createIntent(loc)])], actor);
    const p = await make(owner);
    status(await ignore(p, member), 404);
    const rights = await grant(t);
    const prior = await effects(t);
    status(await ignore(p, member), 403);
    assert.equal((await seenReceipt(p.recommendation_id)).status, 'PREVIEWED');
    const mine = await make(member);
    assert.equal(mine.can_apply, false);
    for (const result of await Promise.all([ignore(mine, member), ignore(mine, member)])) {
      status(result, 200);
      assert.equal(result.body.data.status, 'REJECTED');
    }
    await rights.edit();
    status(await ignore(p, member), 200);
    await rights.revoke();
    status(await ignore(p, member), 403);
    assert.deepEqual(await effects(t), prior);
    const race = await make(member);
    const [a, b] = await Promise.all([
      apply(race, [race.apply_groups[0].item_id], randomUUID()),
      ignore(race, member),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    const won = a.status === 200;
    assert.equal((await seenReceipt(race.recommendation_id)).status, won ? 'APPLIED' : 'REJECTED');
    const after = await effects(t);
    for (const field of ['plan_version', 'activities', 'events', 'receipts', 'audits'])
      assert.equal(after[field] - prior[field], won ? 1 : 0);
    pass('DS02 Ignore authorizes requester or current editor, rechecks replay, serializes with Apply');
  }
  {
    const t = await trip('no change');
    const loc = await place(t, 0),
      a = await addActivity(t, loc, 0, firstDate);
    const p = await preview(t, [scope(firstDate, [{ activity_id: a }])]);
    assert.equal(p.apply_groups.length, 1);
    const items = [p.apply_groups[0].item_id],
      key = randomUUID();
    const before = await effects(t);
    const success = await apply(p, items, key);
    status(success, 200);
    assert.equal(success.body.data.applied.outcome, 'NO_CHANGE');
    const after = await effects(t);
    assert.deepEqual(after, { ...before, receipts: before.receipts + 1 });
    assert.equal((await seenReceipt(p.recommendation_id)).status, 'APPLIED');
    await db(
      "UPDATE recommendation_receipts SET created_at=now()-interval '31 minutes', expires_at=now()-interval '1 minute' WHERE id=$1",
      [p.recommendation_id],
    );
    const retry = await apply(p, items, key);
    status(retry, 200);
    assert.deepEqual(retry.body.data, success.body.data);
    assert.deepEqual(await effects(t), after);
    await db(
      "UPDATE recommendation_receipts SET created_at=now()-interval '32 days',expires_at=now()-interval '32 days'+interval '30 minutes',applied_at=now()-interval '32 days' WHERE id=$1",
      [p.recommendation_id],
    );
    await db(
      "UPDATE trip_operations SET started_at=now()-interval '32 days',completed_at=now()-interval '32 days',updated_at=now()-interval '32 days' WHERE operation_id=$1",
      [key],
    );
    // Model disposal after retention only for these two test records in this random Compose database.
    await db(
      "DELETE FROM recommendation_receipts WHERE id=$1 AND applied_at < now()-interval '30 days'",
      [p.recommendation_id],
    );
    await db(
      "DELETE FROM trip_operations WHERE operation_id=$1 AND completed_at < now()-interval '30 days'",
      [key],
    );
    const cleaned = await effects(t);
    status(await apply(p, items, key), 404);
    assert.deepEqual(await effects(t), cleaned);
    pass(
      'E2-23/24 NO_CHANGE consumes the group and survives preview expiry without mutation or event',
    );
  }
  {
    const t = await trip('version and expiry');
    const loc = await place(t, 0);
    const ignored = await preview(t, [scope(firstDate, [createIntent(loc)])]);
    const prior = await effects(t);
    const ignorePath = '/api/v1/recommendations/' + ignored.recommendation_id + '/ignore';
    for (let attempt = 0; attempt < 2; attempt++) {
      const rejected = await request(ignorePath, 'POST', {}, bearer(owner));
      status(rejected, 200);
      assert.equal(rejected.body.data.status, 'REJECTED');
      assert.equal(rejected.body.data.type, 'ROUTE_ORDER');
      assert.deepEqual(await effects(t), prior);
    }
    status(await apply(ignored, [ignored.apply_groups[0].item_id], randomUUID()), 409);
    const expired = await preview(t, [scope(firstDate, [createIntent(loc)])]);
    const before = await effects(t);
    await db(
      "UPDATE recommendation_receipts SET created_at=now()-interval '30 minutes',expires_at=now() WHERE id=$1",
      [expired.recommendation_id],
    );
    const expiredApply = await apply(expired, [expired.apply_groups[0].item_id], randomUUID());
    status(expiredApply, 409);
    assert.equal(expiredApply.body.error.details.reason, 'EXPIRED');
    const expiredIgnore = await ignore(expired);
    status(expiredIgnore, 409);
    assert.equal(expiredIgnore.body.error.details.reason, 'EXPIRED');
    assert.equal((await seenReceipt(expired.recommendation_id)).status, 'PREVIEWED');
    assert.deepEqual(await effects(t), before);
    const stale = await preview(t, [scope(firstDate, [createIntent(loc)])]);
    await db('UPDATE trips SET plan_version=plan_version+1 WHERE id=$1', [t.id]);
    status(await apply(stale, [stale.apply_groups[0].item_id], randomUUID()), 409);
    const after = await effects(t);
    assert.deepEqual(after, { ...before, plan_version: before.plan_version + 1 });
    pass('E2-19 expired and stale-version Apply reject before writing Plan');
  }
  {
    const t = await trip('in-flight snapshot');
    const loc = await place(t, 76);
    const version = t.plan_version;
    const gate = routing.pauseNext();
    const op = request(
      '/api/v1/trips/' + t.id + '/recommendations/route-order',
      'POST',
      {
        expected_plan_version: version,
        travel_mode: 'DRIVING',
        apply_mode: 'ORDER_ONLY',
        days: [scope(firstDate, [createIntent(loc)])],
      },
      bearer(owner),
    );
    try {
      await gate.entered;
      const saturated = await request(
        '/api/v1/trips/' + t.id + '/recommendations/route-order',
        'POST',
        {
          expected_plan_version: version,
          travel_mode: 'DRIVING',
          apply_mode: 'ORDER_ONLY',
          days: [scope(firstDate, [createIntent(loc)])],
        },
        bearer(owner),
      );
      status(saturated, 429);
      assert.equal(saturated.headers.get('retry-after'), '1');
      assert.equal(saturated.body.error.details.reason, 'DSS_QUEUE_FULL');
      const saved = await request(
        '/api/v1/trips/' + t.id + '/activities',
        'POST',
        {
          expected_plan_version: version,
          title: 'Concurrent manual edit',
          activity_type: 'OTHER',
          position: 0,
        },
        { ...bearer(owner), 'idempotency-key': randomUUID() },
      );
      status(saved, 201);
    } finally {
      gate.release();
    }
    const declined = await op;
    status(declined, 409);
    assert.equal(declined.body.error.code, 'VERSION_CONFLICT');
    assert.equal(
      (
        await getRow(
          'SELECT count(*)::int AS count FROM recommendation_receipts WHERE trip_id=$1',
          [t.id],
        )
      ).count,
      0,
    );
    pass(
      'E2-19 manual Plan edit commits while provider is paused; Trip rejects stale preview before inserting a receipt',
    );
  }
  {
    const t = await trip('DS04 interleaved dates');
    const p1 = await place(t, 43), p2 = await place(t, 44);
    const a = await addActivity(t, p1, 0, firstDate, '14:00', '15:00');
    await addActivity(t, p2, 1, secondDate, '09:00', '10:00');
    const b = await addActivity(t, p2, 2, firstDate, '15:10', '16:00');
    const before = await effects(t);
    for (const dates of [[firstDate], [firstDate, secondDate]]) {
      const response = await validate(t, { dates, travel_mode: 'DRIVING' });
      status(response, 200);
      const deficit = response.body.data.warnings.find((w) => w.reason === 'INSUFFICIENT_TRAVEL_TIME');
      assert.deepEqual(deficit?.activity_ids, [a, b]);
      assert.equal(deficit.missing_ms, 35 * minute);
    }
    assert.deepEqual(await effects(t), before);
    const overnight = await trip('DS04 two sides of midnight');
    const ids = [randomUUID(), randomUUID()];
    await db(
      `INSERT INTO activities(id,trip_id,title,position,starts_at,ends_at,created_by_user_id)
       VALUES($1,$3,'Across midnight',0,$4,$5,$8),($2,$3,'After midnight',1,$6,$7,$8)`,
      [...ids, overnight.id, time(firstDate, '23:00'), time(secondDate, '01:00'),
        time(secondDate, '00:30'), time(secondDate, '01:30'), owner.id],
    );
    for (const dates of [[firstDate], [secondDate], [firstDate, secondDate]]) {
      const response = await validate(overnight, { dates });
      status(response, 200);
      const overlaps = response.body.data.warnings.filter((w) => w.reason === 'OVERLAP');
      assert.deepEqual(overlaps.map((w) => w.activity_ids), [ids]);
    }
    pass('DS04 preserves interleaved same-day legs and finds midnight overlap from either date');
  }
  {
    const t = await trip('changing provider pages');
    for (let i = 0; i < 3; i++) {
      const loc = await place(t, 80 + i);
      const start = ['14:00', '15:10', '16:10'][i],
        end = ['15:00', '16:00', '17:00'][i];
      await addActivity(t, loc, i, firstDate, start, end);
    }
    const first = await validate(t, { dates: [firstDate], travel_mode: 'DRIVING', page_size: 2 });
    status(first, 200);
    const f = first.body.data;
    assert.equal(f.total_warnings, 4);
    assert.equal(f.unchecked_legs, 2);
    assert.equal(f.travel_check, 'UNCHECKED');
    assert.deepEqual(
      f.warnings.map((w) => w.reason),
      ['MOCK_ROUTE_EVIDENCE', 'INSUFFICIENT_TRAVEL_TIME'],
    );
    assert.equal(f.warnings[1].missing_ms, 35 * minute);
    const source = f.provider_evidence.filter((e) => e.source === 'OSRM');
    assert.ok(source.length > 0);
    assert.ok(
      source.every(
        (e) =>
          e.is_mock === true &&
          e.stale === false &&
          e.revision === 'TEST_FIXTURE-dss-directed-v1' &&
          typeof e.id === 'string' &&
          Number.isFinite(Date.parse(e.fetched_at)),
      ),
    );
    const calls = routing.calls();
    try {
      routing.setTravelSeconds(60);
      // Simulate a cache refresh after page 1 in the disposable Travel database.
      await query(
        'travel',
        "DELETE FROM provider_cache WHERE provider='OSRM' AND data_type='DSS_TABLE_V1'",
      );
      const second = await validate(t, { validation_id: f.validation_id, cursor: f.next_cursor });
      status(second, 200);
      assert.equal(second.body.data.result_hash, f.result_hash);
      assert.equal(second.body.data.evidence_hash, f.evidence_hash);
      assert.deepEqual(
        second.body.data.warnings.map((w) => w.reason),
        ['MOCK_ROUTE_EVIDENCE', 'INSUFFICIENT_TRAVEL_TIME'],
      );
      assert.equal(second.body.data.warnings[1].missing_ms, 35 * minute);
      assert.equal(routing.calls(), calls);
      const fresh = await validate(t, { dates: [firstDate], travel_mode: 'DRIVING', page_size: 2 });
      status(fresh, 200);
      assert.equal(fresh.body.data.total_warnings, 2);
      assert.deepEqual(
        fresh.body.data.warnings.map((w) => w.reason),
        ['MOCK_ROUTE_EVIDENCE', 'MOCK_ROUTE_EVIDENCE'],
      );
      assert.ok(routing.calls() > calls);
    } finally {
      routing.setTravelSeconds(2700);
    }
    pass(
      'E2-29 source refresh between pages preserves prior result; fresh validation observes new provider durations',
    );
  }
  {
    const t = await trip('malformed decision'),
      loc = await place(t, 7);
    const scopes = [scope(firstDate, [createIntent(loc)])];
    const p = await preview(t, scopes);
    const row = await getRow('SELECT proposal FROM recommendation_receipts WHERE id=$1', [
      p.recommendation_id,
    ]);
    const decision = structuredClone(row.proposal.decision);
    delete decision.day_results[0].outcomes[0].timing.duration_origin;
    invalidDecision = { trip: t, days: scopes, decision };
  }
  {
    const t = await trip('schedule');
    const p1 = await place(t, 0),
      p2 = await place(t, 1);
    await addActivity(t, p1, 0, firstDate, '14:00', '15:00');
    const b = await addActivity(t, p2, 1, firstDate, '15:10', '16:00');
    const before = await effects(t);
    const checked = await validate(t, {
      dates: [firstDate],
      travel_mode: 'DRIVING',
      page_size: 200,
    });
    status(checked, 200);
    assert.ok(
      checked.body.data.warnings.some((w) => w.missing_ms === 35 * minute),
      JSON.stringify(checked.body.data),
    );
    assert.ok(routing.calls() > 0);
    const draft = await validate(t, {
      dates: [firstDate],
      proposed_changes: [
        {
          type: 'SET_TIME',
          activity_id: b,
          starts_at: time(firstDate, '14:30'),
          ends_at: time(firstDate, '15:30'),
        },
      ],
    });
    status(draft, 200);
    assert.ok(draft.body.data.warnings.some((w) => w.reason.includes('OVERLAP')));
    assert.deepEqual(await effects(t), before);
    assert.equal(
      (await getRow('SELECT starts_at FROM activities WHERE id=$1', [b])).starts_at.getTime(),
      Date.parse(time(firstDate, '15:10')),
    );
    pass(
      'E2-25/26/27 DS04 uses directed fixture travel deficit and validates overlapping draft without persisting it',
    );
    const unsupported = await validate(t, { dates: [firstDate], travel_mode: 'WALKING' });
    status(unsupported, 200);
    assert.equal(unsupported.body.data.travel_check, 'UNCHECKED');
    assert.ok(unsupported.body.data.warnings.some((w) => w.reason === 'PROVIDER_NOT_CONFIGURED'));
    assert.deepEqual(await effects(t), before);
    // Close the fixture listener and clear this disposable database's provider cache.
    await routing.close();
    await query('travel', "DELETE FROM provider_cache WHERE provider='OSRM' AND data_type='DSS_TABLE_V1'");
    const providerOutage = await validate(t, { dates:[firstDate], travel_mode:'DRIVING' });
    status(providerOutage, 200);
    assert.equal(providerOutage.body.data.unchecked_legs, 1);
    assert.ok(providerOutage.body.data.warnings.some(w=>w.reason==='PROVIDER_UNAVAILABLE'));
    assert.deepEqual(await effects(t), before);
    const missing = await trip('routing unavailable');
    const visits = [createIntent(await place(missing,31)),createIntent(await place(missing,32))];
    const partial = await preview(missing,[scope(firstDate,visits)]);
    assert.equal(partial.counts.requested,2);
    assert.ok(partial.counts.unplaced>=1);
    assert.equal(partial.provider_evidence.some(e=>e.source==='OSRM'),false);
    const manual = await request('/api/v1/trips/'+missing.id+'/activities','POST',{
      expected_plan_version:missing.plan_version,title:'Provider outage fixture',activity_type:'OTHER',position:0,
    },{...bearer(owner),'idempotency-key':randomUUID()});
    status(manual,201);
    const readback=await plan(missing);
    status(readback,200);
    assert.ok(JSON.stringify(readback.body.data).includes('Provider outage fixture'));
    pass('P3-07 provider listener stopped with cold cache: DS02 unplaced, DS04 unchecked, manual Plan add/read-back');
    await stopTravel();
    const failedPreview=await request('/api/v1/trips/'+t.id+'/recommendations/route-order','POST',{
      expected_plan_version:t.plan_version,travel_mode:'DRIVING',apply_mode:'ORDER_ONLY',
      days:[scope(firstDate,[createIntent(p1)])],
    },bearer(owner));
    status(failedPreview,503);
    const outage = await validate(t, { dates: [firstDate], travel_mode: 'DRIVING' });
    status(outage, 200);
    assert.equal(outage.body.data.travel_check, 'UNCHECKED');
    assert.equal(outage.body.data.unchecked_legs, 1);
    assert.ok(outage.body.data.warnings.some((w) => w.reason === 'TRAVEL_UNAVAILABLE'));
    assert.deepEqual(await effects(t), before);
    // Build 500 valid persisted intervals, all pairwise overlapping, in one fixture insert.
    const worst = await trip('bounded fallback');
    await db(
      `INSERT INTO activities(trip_id,title,position,starts_at,ends_at,created_by_user_id)
      SELECT $1,'synthetic '||i,i,$2::timestamptz,$3::timestamptz,$4
      FROM generate_series(0,499) i`,
      [worst.id, time(firstDate, '09:00'), time(firstDate, '10:00'), owner.id],
    );
    const beforeWorst = await effects(worst);
    const first = await validate(worst, {
      dates: [firstDate],
      travel_mode: 'DRIVING',
    });
    status(first, 200);
    const f = first.body.data;
    assert.equal(f.warnings.length, 200);
    assert.equal(f.total_warnings, 124750);
    assert.ok(f.warnings.some((w) => w.reason.includes('OVERLAP')));
    assert.ok(f.next_cursor && f.validation_id);
    assert.ok(Buffer.byteLength(JSON.stringify(f)) < 128 * 1024);
    const next = { validation_id: f.validation_id, cursor: f.next_cursor };
    const second = await validate(worst, next);
    status(second, 200);
    for (const name of [
      'validation_id',
      'base_plan_version',
      'candidate_hash',
      'evidence_hash',
      'result_hash',
      'total_warnings',
    ])
      assert.deepEqual(second.body.data[name], f[name]);
    assert.deepEqual((await validate(worst, next)).body.data, second.body.data);
    const distinct = new Set(
      [...f.warnings, ...second.body.data.warnings].map((w) => JSON.stringify(w)),
    );
    assert.equal(distinct.size, 400);
    const largest = await validate(worst, {
      dates: [firstDate],
      travel_mode: 'DRIVING',
      page_size: DSS_POLICY.maxPage,
    });
    status(largest, 200);
    assert.equal(largest.body.data.total_warnings, f.total_warnings);
    assert.equal(largest.body.data.warnings.length, DSS_POLICY.maxPage);
    assert.deepEqual(largest.body.data.warnings.slice(0, f.warnings.length), f.warnings);
    status(await validate(worst, { dates: [firstDate], page_size: DSS_POLICY.maxPage + 1 }), 400);
    assert.deepEqual(await effects(worst), beforeWorst);
    status(await validate(worst, next, member), 404);
    const rights = await grant(worst);
    await rights.edit();
    status(await validate(worst, next, member), 404);
    const ownPage = await validate(worst, { dates: [firstDate], page_size: 1 }, member);
    status(ownPage, 200);
    status(await validate(worst, {
      validation_id: ownPage.body.data.validation_id, cursor: ownPage.body.data.next_cursor,
    }, owner), 404);
    status(await validate(worst, next), 200);
    status(await validate(worst, { ...next, dates: [firstDate] }), 400);
    await db('UPDATE trips SET plan_version=plan_version+1 WHERE id=$1', [worst.id]);
    status(await validate(worst, next), 409);
    // Exercise expiry on a fresh snapshot at the new Plan version.
    worst.plan_version++;
    const fresh = await validate(worst, { dates: [firstDate], page_size: 200 });
    status(fresh, 200);
    const expiring = fresh.body.data;
    await db(
      "UPDATE dss_validation_snapshots SET created_at=now()-interval '11 minutes',expires_at=now() WHERE id=$1",
      [expiring.validation_id],
    );
    const expiredPage = await validate(worst, {
      validation_id: expiring.validation_id,
      cursor: expiring.next_cursor,
    });
    status(expiredPage, 409);
    assert.equal(expiredPage.body.error.details.reason, 'VALIDATION_EXPIRED');
    const saved = await request(
      '/api/v1/trips/' + t.id + '/activities',
      'POST',
      {
        title: 'Saved while Travel is down',
        activity_type: 'OTHER',
        position: 2,
        starts_at: time(firstDate, '14:30'),
        ends_at: time(firstDate, '15:00'),
        expected_plan_version: t.plan_version,
      },
      { ...bearer(owner), 'idempotency-key': randomUUID() },
    );
    status(saved, 201);
    const read = await plan(t);
    status(read, 200);
    assert.equal(read.body.data.activities.length, 3);
    pass(
      'E2-28/29/30 Travel process stopped; real Plan save/read, compact 500-way fallback, pinned repeat pagination, access and expiry',
    );
  }
  {
    const { trip: t, days, decision } = invalidDecision;
    const fixture = await incompleteDecision(decision);
    try {
      const before = await effects(t);
      const tryPreview = () =>
        request(
          '/api/v1/trips/' + t.id + '/recommendations/route-order',
          'POST',
          {
            expected_plan_version: t.plan_version,
            travel_mode: 'DRIVING',
            apply_mode: 'ORDER_ONLY',
            days,
          },
          bearer(owner),
        );
      // The real Trip channel backs off after observing the preceding service outage.
      // Only a call received by the replacement fixture exercises the typed boundary.
      const deadline = Date.now() + 15000;
      while (fixture.received === 0 && Date.now() < deadline) {
        status(await tryPreview(), 503);
        if (fixture.received === 0) await new Promise((resolve) => setTimeout(resolve, 200));
      }
      assert.equal(fixture.received, 1, 'Bad decision must reach Trip over gRPC');
      assert.equal(
        (
          await getRow('SELECT count(*)::int AS n FROM recommendation_receipts WHERE trip_id=$1', [
            t.id,
          ])
        ).n,
        1,
      );
      assert.deepEqual(await effects(t), before);
      pass(
        'E2-32 an otherwise authentic fixture decision missing duration origin is rejected in full at Trip gRPC boundary',
      );
    } finally {
      await fixture.close();
    }
  }
}
