import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

/** Every step of a handover reaches the Owner and both Holders, except whoever took it, exactly once. */
export async function runHandoverInboxTests(h, s) {
  const { query, request, bearer, pass, waitFor } = h;
  const {
    owner,
    holder,
    member,
    setupFund,
    write,
    processed,
    notifications,
    publish,
    storedEvent,
  } = s;
  const f = await setupFund();
  const version = async () =>
    (await query('finance', 'SELECT finance_version FROM funds WHERE id=$1', [f.fundId]))[0]
      .finance_version;
  let handover;
  const nominate = async () => {
    const response = await write(`/api/v1/funds/${f.fundId}/holder-handovers`, {
      new_holder_user_id: member.id,
      expected_finance_version: await version(),
    });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    handover = response.body.data;
  };
  const step = async (action, user, expected, recipients, extra = {}) => {
    const response = await write(
      `/api/v1/holder-handovers/${handover.id}/${action}`,
      {
        expected_version: handover.version,
        expected_finance_version: await version(),
        ...(action === 'confirm'
          ? { expected_snapshot_finance_version: handover.snapshot_finance_version }
          : {}),
        ...extra,
      },
      user,
    );
    assert.equal(response.status, 200, JSON.stringify(response.body));
    handover = response.body.data;
    const stored = await query(
      'finance',
      `SELECT *,to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at
       FROM outbox_events WHERE event_type='HolderHandoverUpdated' AND payload->>'handover_id'=$1
       AND (payload->>'handover_version')::int=$2`,
      [handover.id, handover.version],
    );
    assert.equal(stored.length, 1);
    const event = storedEvent(stored[0]);
    assert.equal(event.payload.step, expected);
    await processed(event);
    const rows = await notifications(event);
    assert.deepEqual(rows.map((row) => row.user_id).sort(), recipients.map((u) => u.id).sort());
    for (const row of rows) {
      assert.equal(row.type, 'HOLDER_HANDOVER_UPDATED');
      assert.equal(row.source_id, handover.id);
      for (const secret of ['PRIVATE', '000987654321', 'Không nhận được tiền'])
        assert(!JSON.stringify(row).includes(secret));
    }
    return event;
  };

  await nominate();
  await step('accept', member, 'ACCEPTED', [owner, holder]);
  await step('confirm', holder, 'SIDE_CONFIRMED', [owner, member]);
  await step('dispute', member, 'DISPUTED', [owner, holder], { reason: 'Không nhận được tiền' });
  await step('cancel', owner, 'CANCELLED', [holder, member], { reason: 'Dừng để kiểm tra' });
  pass('Owner and both Holders hear of accept, confirm, dispute and cancel, never the actor');

  await nominate();
  await step('accept', member, 'ACCEPTED', [owner, holder]);
  await step('confirm', holder, 'SIDE_CONFIRMED', [owner, member]);
  const done = await step('confirm', member, 'COMPLETED', [owner, holder]);
  // The same step delivered twice, once with its own identity and once under another one.
  await publish(done);
  const copy = { ...done, event_id: randomUUID() };
  await publish(copy);
  await processed(copy);
  assert.equal((await notifications(copy)).length, 0);
  assert.equal((await notifications(done)).length, 2);
  await waitFor(async () => {
    const page = await request(
      '/api/v1/me/notifications?limit=50',
      'GET',
      undefined,
      bearer(holder),
    );
    const row = page.body.data?.find(
      (item) => item.type === 'HOLDER_HANDOVER_UPDATED' && item.trip_id === f.tripId,
    );
    return row?.target?.screen === 'FUND_MANAGEMENT';
  });
  pass('A completed handover is announced once and opens the Fund management screen');
}
