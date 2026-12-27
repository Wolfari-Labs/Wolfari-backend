import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Called inside the mobile-completion Expo HTTP stub. All test devices, inbox events
// and deliveries live in one disposable transaction, including the worker's own queries.
export async function checkPushTrial({ pool, workerFor, sends }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const query = (text, params) => client.query(text, params);
    const db = { query, withTransaction: (work) => work(client) };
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
  } finally {
    try {
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  }
}
