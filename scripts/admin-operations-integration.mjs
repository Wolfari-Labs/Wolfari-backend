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
    for (const path of ['health', 'events?service=trip', 'operations', 'jobs', 'payments'])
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

  // One log for everything: same rows as the separate logs, in one order.
  {
    const rows = [];
    let cursor;
    let first;
    do {
      const page = (await get(`audit-logs?service=all&limit=2${cursor ? `&cursor=${cursor}` : ''}`))
        .body.data;
      first ??= page;
      rows.push(...page.items);
      cursor = page.next_cursor;
    } while (cursor);
    const separate = [];
    for (const service of ['identity', 'trip', 'finance', 'travel', 'automation']) {
      const answer = await get(`audit-logs?service=${service}&limit=100`);
      assert.equal(first.unavailable.includes(service), answer.status === 503, service);
      if (answer.status === 200) separate.push(...answer.body.data.items);
    }
    assert.equal(new Set(rows.map((item) => item.id)).size, rows.length);
    assert.deepEqual(rows.map((item) => item.id).sort(), separate.map((item) => item.id).sort());
    const times = rows.map((item) => item.occurred_at);
    assert.deepEqual(times, [...times].sort().reverse());
    const retried = (await get('audit-logs?service=all&action=ADMIN_OPERATION_RETRIED')).body.data;
    assert.deepEqual(
      retried.items.map((item) => [item.service, item.detail, item.actor.name]),
      [['trip', 'CREATE_EXPENSE', admin.name]],
    );
    assert.equal((await get('audit-logs?service=all&action=X')).status, 400);
    pass('the merged audit log has every row once, newest first, and filters by action');
  }

  // Money that was not credited.
  {
    const fund = await one('finance', 'SELECT id FROM funds WHERE trip_id=$1', [trip]);
    const tag = randomUUID().slice(0, 8);
    const transfer = (name, status, reason, fundId = null, type = 'IN') =>
      one(
        'finance',
        `INSERT INTO bank_transfer_receipts(provider,provider_transaction_id,transfer_type,amount,content,
           account_number,reference_code,payload,processing_status,review_reason,fund_id)
         VALUES('SEPAY',$1,$2,250000,'NOI DUNG RIENG TU','0011223344556',$1,'{}',$3,$4,$5) RETURNING id`,
        [`${tag}-${name}`, type, status, reason, fundId],
      );
    const lost = await transfer('lost', 'UNMATCHED', 'UNKNOWN_REFERENCE');
    const held = await transfer('held', 'NEEDS_REVIEW', 'AMOUNT_MISMATCH', fund.id);
    await transfer('private', 'UNMATCHED', 'NO_REFERENCE');
    await transfer('out', 'IGNORED', 'OUTGOING', null, 'OUT');
    const gateway = await one(
      'finance',
      `INSERT INTO payment_webhook_receipts(provider,environment,dedupe_key,signature_valid,
         received_amount,payload,processing_status,review_reason)
       VALUES('PAYOS','LIVE',$1,true,90000,$2::jsonb,'NEEDS_REVIEW','ATTEMPT_NOT_FOUND') RETURNING id`,
      [tag, JSON.stringify({ reference: `${tag}-gateway` })],
    );
    const list = async (query = '') => {
      const { items } = (await get(`payments?limit=100${query}`)).body.data;
      assert(!JSON.stringify(items).match(/RIENG TU|0011223344556/));
      return items.filter((item) => item.reference?.startsWith(tag));
    };
    assert.deepEqual(
      (await list()).map((item) => [item.id, item.source, item.reason, item.amount, item.trip_id]),
      [
        [gateway.id, 'GATEWAY', 'ATTEMPT_NOT_FOUND', '90000', null],
        [lost.id, 'BANK', 'UNKNOWN_REFERENCE', '250000', null],
      ],
    );
    assert.deepEqual(
      (await list('&state=WAITING_HOLDER')).map((item) => [
        item.id,
        item.amount,
        item.trip_id,
        item.holder_name,
      ]),
      [[held.id, null, trip, member.name]],
    );
    const { payments } = (await get('health')).body.data;
    assert(payments.unclaimed >= 2 && payments.waiting_holder >= 1);
    await query(
      'finance',
      "UPDATE bank_transfer_receipts SET received_at=now()-interval '31 days' WHERE id=$1",
      [lost.id],
    );
    assert.equal(
      (await get('health')).body.data.payments.unclaimed,
      payments.unclaimed - 1,
      'old unclaimed money stops raising the alarm',
    );
    assert.equal((await list()).length, 2, 'and stays in the list');
    for (const bad of ['state=MATCHED', 'fund=1', 'cursor=x'])
      assert.equal((await get(`payments?${bad}`)).status, 400, bad);
    await query('finance', 'DELETE FROM bank_transfer_receipts WHERE reference_code LIKE $1', [
      `${tag}-%`,
    ]);
    await query('finance', 'DELETE FROM payment_webhook_receipts WHERE id=$1', [gateway.id]);
    pass('uncredited money: who can settle it, no private transfers, no amount for a known fund');
  }

  if (automation) {
    const { id } = await one(
      'automation',
      "INSERT INTO notifications(user_id,type,title,body,dedupe_key) VALUES($1,'TEST','TIEU DE RIENG TU','x',$2) RETURNING id",
      [member.id, `admin-test-${randomUUID()}`],
    );
    const delivery = await one(
      'automation',
      `INSERT INTO notification_deliveries(notification_id,channel,delivery_key,status,attempt_count,last_error)
       VALUES($1,'EMAIL',$2,'FAILED',6,'DELIVERY_FAILED') RETURNING id`,
      [id, `admin-test-${randomUUID()}`],
    );
    const { items } = (await get('jobs?kind=EMAIL&limit=100')).body.data;
    const job = items.find((item) => item.id === delivery.id);
    assert.deepEqual(
      [job.kind, job.type, job.state, job.error, job.retryable],
      ['EMAIL', 'TEST', 'FAILED', 'DELIVERY_FAILED', true],
    );
    assert(!JSON.stringify(items).includes('RIENG TU'));
    const add = async (channel, status, error, age = '0 hours') => {
      const notice = await one(
        'automation',
        `INSERT INTO notifications(user_id,type,title,body,dedupe_key,created_at)
         VALUES($1,'TEST','TIEU DE RIENG TU','x',$2,now()-$3::interval) RETURNING id`,
        [member.id, `admin-test-${randomUUID()}`, age],
      );
      return (
        await one(
          'automation',
          `INSERT INTO notification_deliveries(notification_id,channel,delivery_key,status,attempt_count,last_error,provider_reference,sent_at)
           VALUES($1,$2,$3,$4,5,$5,'ticket',$6) RETURNING id`,
          [
            notice.id,
            channel,
            `admin-test-${randomUUID()}`,
            status,
            error,
            status === 'SENT' ? new Date() : null,
          ],
        )
      ).id;
    };
    const failedBefore = (await get('health')).body.data.jobs;
    const read = await add('PUSH', 'FAILED', 'SUPPRESSED');
    const expired = await add('EMAIL', 'FAILED', 'TOKEN_INVALID');
    const old = await add('PUSH', 'FAILED', 'RETRY_EXHAUSTED', '25 hours');
    const sent = await add('EMAIL', 'SENT', null);
    const accepted = await add('PUSH', 'FAILED', 'RETRY_EXHAUSTED');
    const refused = await add('PUSH', 'FAILED', 'MessageRateExceeded');
    const failedAfter = (await get('health')).body.data.jobs;
    assert.equal(failedAfter.EMAIL.failed, failedBefore.EMAIL.failed);
    assert.equal(failedAfter.PUSH.failed, failedBefore.PUSH.failed + 2);
    const mine = (await get(`jobs?user_id=${member.id}&limit=100`)).body.data.items;
    const stateOf = (jobId) => mine.find((item) => item.id === jobId)?.state;
    assert.deepEqual([read, expired, old, sent, accepted, refused].map(stateOf), [
      'SKIPPED',
      'SKIPPED',
      'SKIPPED',
      'SENT',
      'FAILED',
      'FAILED',
    ]);
    assert.equal(mine.find((item) => item.id === refused).error, 'MessageRateExceeded');
    const others = (await get(`jobs?user_id=${admin.id}&limit=100`)).body.data.items;
    assert(!others.some((item) => mine.some((own) => own.id === item.id)));
    pass('what the workers chose not to send is not a failure; one account shows all its mail');

    const rerun = (jobId, body = { reason: REASON }, headers) =>
      post(`jobs/${jobId}/retry`, body, headers);
    assert.equal((await rerun(accepted, undefined, member.headers)).status, 403);
    assert.equal((await rerun(accepted, {})).status, 400);
    assert.equal((await rerun(randomUUID())).status, 404);
    for (const jobId of [read, old, sent]) assert.equal((await rerun(jobId)).status, 409);
    await query(
      'automation',
      "ALTER TABLE admin_audit_logs ADD CONSTRAINT test_block CHECK (action<>'ADMIN_JOB_RETRIED') NOT VALID",
    );
    assert.equal((await rerun(accepted)).status, 503);
    await query('automation', 'ALTER TABLE admin_audit_logs DROP CONSTRAINT test_block');
    const stored = (jobId) =>
      one(
        'automation',
        'SELECT status,attempt_count,provider_reference FROM notification_deliveries WHERE id=$1',
        [jobId],
      );
    assert.equal((await stored(accepted)).status, 'FAILED');
    const twice = await Promise.all([rerun(accepted), rerun(accepted)]);
    assert.deepEqual(twice.map((answer) => answer.status).sort(), [200, 409]);
    assert.equal((await rerun(refused)).status, 200);
    assert.equal((await stored(accepted)).provider_reference, 'ticket');
    assert.equal((await stored(refused)).provider_reference, null);
    const reminder = (
      await one(
        'automation',
        `INSERT INTO reminders(user_id,trip_id,type,source_id,source_revision,occurrence_key,remind_at,status,attempt_count,last_error)
         VALUES($1,$2,'PACKING',$3,1,'admin-test',now()+interval '1 day','FAILED',5,'CONTEXT_UNAVAILABLE') RETURNING id`,
        [member.id, trip, randomUUID()],
      )
    ).id;
    assert.equal((await rerun(reminder)).status, 200);
    const again = await one(
      'automation',
      'SELECT status,attempt_count FROM reminders WHERE id=$1',
      [reminder],
    );
    assert.deepEqual([again.status, again.attempt_count], ['PENDING', 0]);
    const retries = (await get('audit-logs?service=automation&action=ADMIN_JOB_RETRIED')).body.data
      .items;
    assert.deepEqual(
      retries.map((item) => [item.target.type, item.target.id, item.detail]),
      [
        ['JOB', reminder, 'PACKING'],
        ['JOB', refused, 'TEST'],
        ['JOB', accepted, 'TEST'],
      ],
    );
    assert.equal(
      (await get(`audit-logs?service=automation&target_id=${refused}`)).body.data.items.length,
      1,
    );
    pass('AD-13 a failed job runs again once, is logged, and an accepted push keeps its ticket');
    assert.equal((await get('jobs?state=RETRYING')).status, 200);
    for (const bad of ['kind=SMS', 'state=DONE', 'user=1', 'user_id=1'])
      assert.equal((await get(`jobs?${bad}`)).status, 400, bad);
    assert((await get('health')).body.data.jobs.EMAIL.failed >= 1);
    pass('failed background jobs are listed by kind, without recipient or text');
  } else {
    assert.equal((await get('jobs')).status, 503);
    pass('jobs answer 503 while Automation is down');
  }
}
