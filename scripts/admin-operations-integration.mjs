import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const REASON = 'Đã sửa nguyên nhân, chạy lại';

/**
 * Admin console, phase 3: health, unpublished events, unfinished operations and background jobs.
 * Takes what `runAdminTripTests` takes, plus the trip it returned. `automation`: is it running?
 */
export async function runAdminOperationTests({
  request,
  query,
  admin,
  member,
  trip,
  automation,
  pass,
}) {
  const get = (path, headers = admin.headers) =>
    request(`/api/v1/admin/${path}`, 'GET', undefined, headers);
  const post = (path, body, headers = admin.headers) =>
    request(`/api/v1/admin/${path}`, 'POST', body, headers);
  const one = async (service, sql, params) => (await query(service, sql, params))[0];

  // One failed event per service; `last_error` with free text must not reach the console.
  const events = {};
  for (const service of ['identity', 'trip', 'finance']) {
    events[service] = randomUUID();
    await query(
      service,
      `INSERT INTO outbox_events(event_id,event_type,schema_version,aggregate_id,aggregate_version,
         correlation_id,payload,status,attempt_count,last_error,aggregate_type,producer,trip_id,actor_user_id)
       VALUES($1,'AdminTestEvent',1,$2,1,$3,'{"secret":"NOI DUNG RIENG TU"}','FAILED',6,$4,'TEST',$5,$6,$7)`,
      [
        events[service],
        randomUUID(),
        randomUUID(),
        service === 'trip' ? 'smtp: a@example.test refused' : 'PUBLISH_FAILED',
        `${service}-service`,
        service === 'identity' ? null : trip,
        member.id,
      ],
    );
  }
  // A trip can have one unfinished operation at a time.
  const other = (
    await one('trip', 'SELECT id FROM trips WHERE created_by_user_id=$1 AND id<>$2 LIMIT 1', [
      member.id,
      trip,
    ])
  ).id;
  const addOperation = async (type, state, tripId = trip) => {
    const id = randomUUID();
    await query(
      'trip',
      `INSERT INTO trip_operations(operation_id,trip_id,operation_type,actor_user_id,request_hash,
         state,context_revision,started_at,retry_count,command_payload)
       VALUES($1,$2,$3,$4,$5,$6,1,now(),5,'{"secret":"NOI DUNG RIENG TU"}')`,
      [id, tripId, type, member.id, 'a'.repeat(64), state],
    );
    return id;
  };
  const stuck = await addOperation('CREATE_EXPENSE', 'NEEDS_REVIEW');
  const foreign = await addOperation('ADMIN_TEST_TYPE', 'NEEDS_REVIEW', other);
  const finished = await addOperation('CREATE_EXPENSE', 'SUCCEEDED');
  const status = async (service) =>
    one(service, 'SELECT status,event_id,payload FROM outbox_events WHERE event_id=$1', [
      events[service],
    ]);
  const operation = async (id) =>
    (await one('trip', 'SELECT state FROM trip_operations WHERE operation_id=$1', [id])).state;
  const logged = async () => ({
    identity: (
      await one(
        'identity',
        "SELECT count(*)::int AS n FROM admin_audit_logs WHERE action='ADMIN_EVENT_REPLAYED' AND target_id=$1",
        [events.identity],
      )
    ).n,
    trip: (
      await one(
        'trip',
        'SELECT count(*)::int AS n FROM trip_audit_logs WHERE entity_id=ANY($1::uuid[])',
        [[events.trip, stuck, foreign, finished]],
      )
    ).n,
    finance: (
      await one('finance', 'SELECT count(*)::int AS n FROM finance_audit_logs WHERE entity_id=$1', [
        events.finance,
      ])
    ).n,
  });
  const NONE = { identity: 0, trip: 0, finance: 0 };

  for (const [headers, expected] of [
    [{}, 401],
    [member.headers, 403],
  ]) {
    for (const path of ['health', 'events?service=trip', 'operations', 'jobs'])
      assert.equal((await get(path, headers)).status, expected, path);
    const body = { service: 'trip', reason: REASON };
    assert.equal((await post(`events/${events.trip}/replay`, body, headers)).status, expected);
    assert.equal(
      (await post(`operations/${stuck}/retry`, { reason: REASON }, headers)).status,
      expected,
    );
  }
  assert.deepEqual(await logged(), NONE);
  pass('AD-01/AD-02 health, events, operations and jobs need an ADMIN session');

  const health = (await get('health')).body.data;
  for (const service of ['identity', 'trip', 'finance'])
    assert(health.events[service].failed >= 1, service);
  assert(health.operations.needs_review >= 2);
  assert.equal(health.services.trip, 'up');
  if (automation) assert.equal(typeof health.jobs.EMAIL.failed, 'number');
  else assert.equal(health.jobs, null);
  pass('health counts what waits and what failed; an unread part is null');

  for (const service of ['identity', 'trip', 'finance']) {
    const { items } = (await get(`events?service=${service}&limit=100`)).body.data;
    const row = items.find((item) => item.event_id === events[service]);
    assert.deepEqual(
      [row.event_type, row.status, row.attempt_count, row.error],
      ['AdminTestEvent', 'FAILED', 6, service === 'trip' ? 'OTHER' : 'PUBLISH_FAILED'],
    );
    assert(!JSON.stringify(items).match(/RIENG TU|example\.test/));
  }
  const operations = (await get('operations?limit=100')).body.data.items;
  const row = operations.find((item) => item.operation_id === stuck);
  assert.deepEqual(
    [row.type, row.state, row.trip_id, row.actor_name],
    ['CREATE_EXPENSE', 'NEEDS_REVIEW', trip, member.name],
  );
  assert(!operations.some((item) => item.operation_id === finished));
  assert(!JSON.stringify(operations).includes('RIENG TU'));
  for (const bad of [
    'events?service=travel',
    'events?status=PUBLISHED',
    'events?limit=0',
    'operations?state=SUCCEEDED',
    'operations?cursor=x',
  ])
    assert.equal((await get(bad)).status, 400, bad);
  pass('failed events and stuck operations are listed without payloads or raw errors');

  for (const body of [
    { service: 'trip' },
    { service: 'trip', reason: 'ngắn' },
    { service: 'travel', reason: REASON },
    { reason: REASON },
    { service: 'trip', reason: REASON, payload: {} },
  ])
    assert.equal((await post(`events/${events.trip}/replay`, body)).status, 400);
  assert.equal((await post(`operations/${stuck}/retry`, {})).status, 400);
  const missing = randomUUID();
  assert.equal(
    (await post(`events/${missing}/replay`, { service: 'trip', reason: REASON })).status,
    404,
  );
  assert.equal((await post(`operations/${missing}/retry`, { reason: REASON })).status, 404);
  assert.equal((await post(`operations/${finished}/retry`, { reason: REASON })).status, 409);
  assert.equal((await post(`operations/${foreign}/retry`, { reason: REASON })).status, 409);
  assert.equal((await status('trip')).status, 'FAILED');
  assert.equal(await operation(stuck), 'NEEDS_REVIEW');
  assert.equal(await operation(foreign), 'NEEDS_REVIEW');
  assert.deepEqual(await logged(), NONE);
  pass('no reason, wrong service, unknown or finished work: refused and unchanged');

  for (const [service, table] of [
    ['identity', 'admin_audit_logs'],
    ['trip', 'trip_audit_logs'],
    ['finance', 'finance_audit_logs'],
  ]) {
    await query(
      service,
      `ALTER TABLE ${table} ADD CONSTRAINT test_block CHECK (action NOT IN ('ADMIN_EVENT_REPLAYED','ADMIN_OPERATION_RETRIED')) NOT VALID`,
    );
    const refused = [await post(`events/${events[service]}/replay`, { service, reason: REASON })];
    if (service === 'trip')
      refused.push(await post(`operations/${stuck}/retry`, { reason: REASON }));
    await query(service, `ALTER TABLE ${table} DROP CONSTRAINT test_block`);
    for (const answer of refused) assert.equal(answer.status, 503);
    assert.equal((await status(service)).status, 'FAILED');
  }
  assert.equal(await operation(stuck), 'NEEDS_REVIEW');
  pass('an action that cannot be logged does not happen');

  for (const service of ['identity', 'trip', 'finance']) {
    const before = await status(service);
    const replay = () => post(`events/${events[service]}/replay`, { service, reason: REASON });
    const both = await Promise.all([replay(), replay()]);
    assert.deepEqual(both.map((answer) => answer.status).sort(), [200, 409]);
    assert.equal((await replay()).status, 409);
    const after = await status(service);
    assert.notEqual(after.status, 'FAILED');
    assert.deepEqual(after.payload, before.payload);
  }
  const retry = () => post(`operations/${stuck}/retry`, { reason: REASON });
  const both = await Promise.all([retry(), retry()]);
  assert.deepEqual(both.map((answer) => answer.status).sort(), [200, 409]);
  assert.notEqual(await operation(stuck), 'NEEDS_REVIEW');
  assert.deepEqual(await logged(), { identity: 1, trip: 2, finance: 1 });
  pass('AD-13 two replays or retries at once: one effect, same id and content, one log row');

  for (const [service, target, count] of [
    ['identity', events.identity, 1],
    ['trip', trip, 2],
    ['finance', trip, 1],
  ]) {
    const { items } = (await get(`audit-logs?service=${service}&target_id=${target}&limit=100`))
      .body.data;
    const mine = items.filter((item) => item.reason === REASON);
    assert.equal(mine.length, count, service);
    for (const item of mine) {
      assert.match(item.action, /^ADMIN_(EVENT_REPLAYED|OPERATION_RETRIED)$/);
      assert.equal(item.actor.name, admin.name);
      assert.match(item.detail, /^(AdminTestEvent|CREATE_EXPENSE)$/);
    }
  }
  pass('replays and retries are in the audit log of their own service');

  if (automation) {
    const { id } = await one(
      'automation',
      "INSERT INTO notifications(user_id,type,title,body,dedupe_key) VALUES($1,'TEST','TIEU DE RIENG TU','x',$2) RETURNING id",
      [member.id, `admin-test-${randomUUID()}`],
    );
    const delivery = await one(
      'automation',
      `INSERT INTO notification_deliveries(notification_id,channel,delivery_key,status,attempt_count,last_error)
       VALUES($1,'EMAIL',$2,'FAILED',6,'TOKEN_INVALID') RETURNING id`,
      [id, `admin-test-${randomUUID()}`],
    );
    const { items } = (await get('jobs?kind=EMAIL&limit=100')).body.data;
    const job = items.find((item) => item.id === delivery.id);
    assert.deepEqual([job.kind, job.state, job.error], ['EMAIL', 'FAILED', 'TOKEN_INVALID']);
    assert(!JSON.stringify(items).includes('RIENG TU'));
    assert.equal((await get('jobs?state=RETRYING')).status, 200);
    for (const bad of ['kind=SMS', 'state=SENT', 'user=1'])
      assert.equal((await get(`jobs?${bad}`)).status, 400, bad);
    assert((await get('health')).body.data.jobs.EMAIL.failed >= 1);
    pass('failed background jobs are listed by kind, without recipient or text');
  } else {
    assert.equal((await get('jobs')).status, 503);
    pass('jobs answer 503 while Automation is down');
  }
}
