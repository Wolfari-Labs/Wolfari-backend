import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Called inside the mobile-completion Expo HTTP stub. All test devices, inbox events
// and deliveries live in one disposable transaction, including the worker's own queries.
export async function checkPushTrial({ pool, workerFor, allFor, sends }) {
  const client = await pool.connect();
  try {
    // The worker normally uses a pool. Serialize its concurrent deliveries on the
    // single transaction client so the fixture also works with newer pg clients.
    let tail = Promise.resolve();
    const query = (text, params) => {
      const result = tail.then(() => client.query(text, params));
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    };
    const db = { query, withTransaction: (work) => work(client) };
    await allFor(db, new Date(0).toISOString()).worker.initializeScope();
    // Start the disposable transaction after the exclusive startup millisecond.
    await query('SELECT pg_sleep(0.005)');
    await client.query('BEGIN');
    const user = randomUUID();
    const other = randomUUID();
    const now = (await query('SELECT now() AS at')).rows[0].at.getTime();
    const cutoff = new Date(now - 30_000).toISOString();
    const worker = workerFor(db, user, cutoff);
    for (const id of [user, other]) {
      await query(
        `INSERT INTO device_tokens(user_id,platform,token,session_family_id)
         VALUES($1,'ANDROID',$2,$3)`,
        [id, 'ExponentPushToken[fixture_' + id + ']', randomUUID()],
      );
    }
    async function invite(recipient, occurredAt, age = '0 seconds', type = 'TRIP_INVITATION') {
      const event = randomUUID();
      const source = randomUUID();
      await query(
        `INSERT INTO inbox_events(consumer_name,event_id,event_type,aggregate_id,aggregate_version,result)
         VALUES('AutomationInvitations',$1,'MemberInvited',$2,1,$3::jsonb)`,
        [
          event,
          source,
          occurredAt === null ? null : JSON.stringify({ occurred_at_ms: occurredAt }),
        ],
      );
      const id = randomUUID();
      await query(
        `INSERT INTO notifications(id,user_id,type,title,body,source_id,event_id,status,dedupe_key,created_at)
         VALUES($1::uuid,$2,$3,'test','test',$4,$5,'AVAILABLE',$1::text,now()-$6::interval)`,
        [id, recipient, type, source, event, age],
      );
      return id;
    }
    const fresh = await invite(user, now - 1_000);
    const replay = await invite(user, now - 60_000);
    const old = await invite(user, now - 90_000, '60 seconds');
    const foreign = await invite(other, now - 1_000);
    const blocked = [
      replay,
      old,
      foreign,
      await invite(user, null),
      await invite(user, now - 1_000, '0 seconds', 'PLAN_UPDATED'),
      await invite(user, now + 60_000),
      await invite(user, 'bad-timestamp'),
    ];
    // A requeued push or an old pending receipt must remain untouched by this worker.
    for (const id of [old, replay, foreign]) {
      await query(
        `INSERT INTO notification_deliveries(notification_id,channel,delivery_key,status,attempt_count)
         VALUES($1::uuid,'PUSH','fixture:'||$1::text,'SENDING',2)`,
        [id],
      );
    }
    const before = sends();
    await worker.runOnce();
    assert.equal(sends(), before + 1);
    const delivered = async () =>
      (
        await query(
          'SELECT status,provider_reference FROM notification_deliveries WHERE notification_id=$1',
          [fresh],
        )
      ).rows;
    assert.deepEqual(await delivered(), [
      { status: 'SENDING', provider_reference: 'fixture-ticket' },
    ]);
    await query(
      'UPDATE notification_deliveries SET next_attempt_at=now() WHERE notification_id=$1',
      [fresh],
    );
    await worker.runOnce();
    await worker.runOnce();
    assert.equal(sends(), before + 1);
    assert.equal((await delivered())[0].status, 'SENT');
    const untouched = (
      await query(
        `SELECT status,attempt_count,claim_owner FROM notification_deliveries
       WHERE notification_id=ANY($1::uuid[])`,
        [blocked],
      )
    ).rows;
    assert.deepEqual(
      untouched,
      Array(3).fill({ status: 'SENDING', attempt_count: 2, claim_owner: null }),
    );

    // A new activation must not process even a valid trial-era event. Receipt,
    // retry and pending work with a new queue timestamp are covered separately.
    const all = allFor(db, new Date(now).toISOString());
    const failed = async (notice) =>
      (
        await query(
          `INSERT INTO notification_deliveries(notification_id,channel,delivery_key,status,last_error)
         SELECT $1::uuid,'PUSH','push:'||$1::text||':'||d.id::text,'FAILED','PROVIDER_ERROR'
         FROM device_tokens d WHERE d.user_id=$2 RETURNING id`,
          [notice, user],
        )
      ).rows[0].id;
    const denied = await failed(await invite(user, now - 1));
    const valid = await failed(await invite(user, now));
    const jobs = (await all.admin.list({ kind: 'PUSH', state: 'FAILED' })).items;
    assert.equal(jobs.find((row) => row.id === denied)?.retryable, false);
    assert.equal(jobs.find((row) => row.id === valid)?.retryable, true);
    await assert.rejects(all.admin.retry(user, denied, 'blocked old notification'), {
      status: 409,
    });
    await all.admin.retry(user, valid, 'retry a fresh notification');
    // Drop the synthetic test job's unread status. No valid token was attached to it.
    await query(
      'UPDATE notifications SET read_at=now() WHERE id=(SELECT notification_id FROM notification_deliveries WHERE id=$1)',
      [valid],
    );
    const unproven = await invite(user, null);
    const noOrigin = await invite(user, now);
    await query('UPDATE notifications SET event_id=NULL WHERE id=$1', [noOrigin]);
    await query(
      `INSERT INTO notification_deliveries(notification_id,channel,delivery_key,status,provider_reference)
       VALUES ($1,'PUSH','unproven','PENDING',NULL),($2,'PUSH','missing','SENDING','old-ticket')`,
      [unproven, noOrigin],
    );
    const pending = await invite(other, now);
    await query(
      `INSERT INTO notification_deliveries(notification_id,channel,delivery_key,status,created_at)
       SELECT $1::uuid,'PUSH','push:'||$1::text||':'||id::text,'PENDING',now()-interval '1 minute'
       FROM device_tokens WHERE user_id=$2`,
      [pending, other],
    );
    const recent = [await invite(user, now), await invite(other, now)];
    const start = sends();
    await all.worker.runOnce();
    await all.worker.runOnce();
    assert.equal(sends(), start + 2);
    const sent = await query(
      `SELECT notification_id FROM notification_deliveries
       WHERE notification_id=ANY($1::uuid[]) AND provider_reference='fixture-ticket'`,
      [recent],
    );
    assert.equal(sent.rowCount, 2);
    const held = await query(
      `SELECT status,attempt_count,provider_reference FROM notification_deliveries
       WHERE notification_id=ANY($1::uuid[]) ORDER BY delivery_key`,
      [[unproven, noOrigin, pending]],
    );
    assert.deepEqual(held.rows, [
      { status: 'SENDING', attempt_count: 0, provider_reference: 'old-ticket' },
      { status: 'PENDING', attempt_count: 0, provider_reference: null },
      { status: 'PENDING', attempt_count: 0, provider_reference: null },
    ]);
    const prior = await query(
      `SELECT 1 FROM notification_deliveries WHERE notification_id=ANY($1::uuid[])
       AND status='SENDING' AND attempt_count=2 AND claim_owner IS NULL`,
      [[old, replay, foreign]],
    );
    assert.equal(prior.rowCount, 3);

    // Prove accepted and rejected origins for Finance and Dresscode event consumers.
    const trip = randomUUID();
    for (const age of [0, 1]) {
      for (const [kind, consumer, eventType, details] of [
        [
          'CONTRIBUTION_REQUESTED',
          'AutomationFinanceContributionInbox',
          'ContributionRequested',
          { outcome: 'CREATED', request_id: trip, occurred_at_ms: now - age },
        ],
        [
          'CLOSURE_PENDING',
          'AutomationFinanceReminder',
          'CLOSURE_PENDING',
          { earliest_at_ms: now - age },
        ],
        [
          'DRESSCODE_CONFIRMED',
          'AutomationDresscodeInbox',
          'PlanUpdated',
          { occurred_at_ms: now - age },
        ],
      ]) {
        const id = randomUUID();
        await query(
          `INSERT INTO inbox_events(consumer_name,event_id,event_type,aggregate_id,aggregate_version,result)
           VALUES($1,$2,$3,$4,1,$5::jsonb)`,
          [consumer, id, eventType, trip, JSON.stringify(details)],
        );
        await query(
          `INSERT INTO notifications(id,user_id,trip_id,type,title,body,source_id,event_id,status,dedupe_key)
           VALUES($1::uuid,$2,$3::uuid,$4,'test','test',$3::text,$1::uuid,'AVAILABLE',$1::text)`,
          [id, user, trip, kind],
        );
      }
    }
    await all.worker.runOnce();
    await all.worker.runOnce();
    assert.equal(sends(), start + 5);

    // The event proof or preference can change while membership is being checked.
    for (const reason of ['origin', 'preference']) {
      const subject = await invite(other, now);
      const racing = allFor(db, new Date(now).toISOString(), async () => {
        if (reason === 'origin')
          await query(
            'UPDATE inbox_events SET result=NULL WHERE event_id=(SELECT event_id FROM notifications WHERE id=$1)',
            [subject],
          );
        else
          await query(
            `INSERT INTO notification_preferences(user_id,group_overrides)
             VALUES($1,'{"INVITATION":{"push":false}}'::jsonb)`,
            [other],
          );
        return true;
      });
      await racing.worker.runOnce();
      assert.equal(sends(), start + 5);
      const [delivery] = (
        await query('SELECT last_error FROM notification_deliveries WHERE notification_id=$1', [
          subject,
        ])
      ).rows;
      assert.equal(delivery.last_error, 'SUPPRESSED');
    }

    const expiredUser = randomUUID();
    await query(
      `INSERT INTO device_tokens(user_id,platform,token,session_family_id)
       VALUES($1,'ANDROID',$2,$3)`,
      [expiredUser, 'ExponentPushToken[fixture_' + expiredUser + ']', randomUUID()],
    );
    const expired = await invite(expiredUser, now - 25 * 3_600_000);
    await workerFor(db, expiredUser, new Date(now - 48 * 3_600_000).toISOString()).runOnce();
    assert.equal(
      (await query('SELECT 1 FROM notification_deliveries WHERE notification_id=$1', [expired]))
        .rowCount,
      0,
    );

    // A late scheduler tick or delayed price candidate cannot become new by
    // inserting the notification after activation. Verify both sides of cutoff.
    for (const fresh of [false, true]) {
      const sourceAt = new Date(now - (fresh ? 0 : 60_000));
      const reminder = randomUUID();
      const watch = randomUUID();
      const observation = randomUUID();
      const group = randomUUID();
      await query(
        `INSERT INTO reminders(id,user_id,trip_id,type,source_id,source_revision,occurrence_key,remind_at,status)
         VALUES($1,$2,$3,'PACKING','item',1,$4,$5,'SENT')`,
        [reminder, user, trip, reminder, sourceAt],
      );
      await query(
        `INSERT INTO price_query_groups(id,provider,transport_type,canonical_key,origin,destination,departure_date,passenger_count,params)
         VALUES($1::uuid,'MOCK_FLIGHT','FLIGHT',$1::text,'HAN','DAD',current_date,1,'{}')`,
        [group],
      );
      await query(
        `INSERT INTO price_watches(id,query_group_id,user_id,trip_id,threshold_price,expires_at,client_request_id,request_hash,owner_membership_id)
         VALUES($1,$2,$3,$4,100,now()+interval '1 day',gen_random_uuid(),'fixture',gen_random_uuid())`,
        [watch, group, user, trip],
      );
      await query(
        `WITH attempt AS (
           INSERT INTO price_query_attempts(query_group_id,scheduled_slot,status)
           VALUES($1,now(),'SUCCEEDED') RETURNING id,query_group_id
         )
         INSERT INTO price_observations(id,query_group_id,query_attempt_id,price,currency,provider,fare_metadata,observed_at,fetched_at)
         SELECT $2,query_group_id,id,50,'VND','MOCK_FLIGHT','{}',$3,now() FROM attempt`,
        [group, observation, sourceAt],
      );
      await query(
        `INSERT INTO price_alert_candidates(watch_id,observation_id,watch_version,reason,status)
         VALUES($1,$2,1,'FIRST','NOTIFIED')`,
        [watch, observation],
      );
      const notices = await query(
        `INSERT INTO notifications(user_id,trip_id,type,title,body,source_id,status,dedupe_key)
         VALUES ($1,$2,'PACKING_REMINDER','test','test',$3::text,'AVAILABLE','reminder:'||$3::text),
                ($1,$2,'PRICE_ALERT','test','test',$4::text,'AVAILABLE','price-alert:'||$4::text||':'||$5::text)
         RETURNING id`,
        [user, trip, reminder, watch, observation],
      );
      await all.worker.enqueue();
      const queued = await query(
        'SELECT 1 FROM notification_deliveries WHERE notification_id=ANY($1::uuid[])',
        [notices.rows.map((row) => row.id)],
      );
      assert.equal(queued.rowCount, fresh ? 2 : 0);
    }
  } finally {
    try {
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  }
}
