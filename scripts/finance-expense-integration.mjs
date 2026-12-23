import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../apps/finance-service/package.json', import.meta.url));
const sharp = require('sharp');

export async function runExpenseDraftTests(h, helpers) {
  const { request, query, bearer, waitFor, pass } = h;
  const { owner, holder, member, outsider } = h.actors;
  const { newTrip, write, enableBody } = helpers;
  const mutate = async (path, method, body, user, key = randomUUID()) => {
    const headers = { ...bearer(user), 'idempotency-key': key };
    const first = await request(path, method, body, headers);
    if (first.status !== 202) return first;
    assert.equal(first.body.data.operation_id, key);
    await waitFor(async () => {
      const polled = await request(`/api/v1/operations/${key}`, 'GET', undefined, bearer(user));
      assert.equal(polled.status, 200);
      return ['SUCCEEDED', 'FAILED'].includes(polled.body.data.state);
    });
    return request(path, method, body, headers);
  };

  const tripId = await newTrip();
  const enabled = await write(`/api/v1/trips/${tripId}/fund`, enableBody());
  assert.equal(enabled.status, 201);
  const fundId = enabled.body.data.id;
  let financeVersion = enabled.body.data.finance_version;
  const collection = `/api/v1/funds/${fundId}/expenses`;
  const receiptPath = `/api/v1/funds/${fundId}/receipts`;
  const png = await sharp({
    create: { width: 2, height: 2, channels: 3, background: 'blue' },
  })
    .png()
    .toBuffer();
  const uploadReceipt = async (user, bytes = png, targetFund = fundId) => {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'image/png' }), 'expense.png');
    const response = await fetch(`${h.gatewayUrl}/api/v1/funds/${targetFund}/receipts`, {
      method: 'POST',
      headers: bearer(user),
      body: form,
    });
    const body = await response.json();
    assert.equal(response.status, 201, JSON.stringify(body));
    return body.data.object_key;
  };
  const downloadReceipt = (key, user) =>
    fetch(`${h.gatewayUrl}${receiptPath}/download?object_key=${encodeURIComponent(key)}`, {
      headers: bearer(user),
    });
  const firstReceipt = await uploadReceipt(holder);

  const createBody = {
    title: 'Taxi sân bay',
    description: 'Chi chung của nhóm',
    amount: '9007199254740993',
    category: 'Di chuyển',
    paid_at: '2026-10-22T10:15:30+07:00',
    payment_method: 'CASH',
    receipt_object_key: firstReceipt,
    expected_finance_version: financeVersion,
  };
  const createWithoutReceipt = { ...createBody };
  delete createWithoutReceipt.receipt_object_key;
  assert.equal((await request(collection, 'POST', createBody, bearer(holder))).status, 400);
  assert(
    [403, 404].includes((await mutate(collection, 'POST', createWithoutReceipt, outsider)).status),
  );
  const createKey = randomUUID();
  const created = await mutate(collection, 'POST', createBody, holder, createKey);
  assert.equal(created.status, 201);
  assert.equal(created.body.data.amount, '9007199254740993');
  assert.equal(created.body.data.status, 'DRAFT');
  assert.equal(created.body.data.created_by_user_id, holder.id);
  assert.equal(created.body.data.receipt_available, true);
  assert.equal(Object.hasOwn(created.body.data, 'receipt_object_key'), false);
  assert.equal((await downloadReceipt(firstReceipt, owner)).status, 200);
  const expenseId = created.body.data.id;
  const downloadExpense = (id, user, suffix = '') =>
    fetch(`${h.gatewayUrl}/api/v1/expenses/${id}/receipt${suffix}`, { headers: bearer(user) });
  // A different member knows only the freshly reloaded Expense ID, not the uploader's key.
  const freshList = await request(collection, 'GET', undefined, bearer(owner));
  const reloaded = freshList.body.data.items.find((row) => row.id === expenseId);
  assert.equal(reloaded.receipt_available, true);
  assert.equal(Object.hasOwn(reloaded, 'receipt_object_key'), false);
  const receiptRead = await downloadExpense(reloaded.id, owner);
  assert.equal(receiptRead.status, 200);
  assert.equal(receiptRead.headers.get('content-type'), 'image/png');
  assert.equal(receiptRead.headers.get('cache-control'), 'private, no-store');
  assert.equal(
    receiptRead.headers.get('content-disposition'),
    'attachment; filename="receipt.png"',
  );
  assert.deepEqual(Buffer.from(await receiptRead.arrayBuffer()), png);
  assert.equal((await downloadExpense(expenseId, outsider)).status, 404);
  assert.equal((await downloadExpense(randomUUID(), owner)).status, 404);
  // A plain Member (neither Owner nor Holder) resolves the same attachment; leaving the Trip revokes it.
  await query(
    'trip',
    "INSERT INTO trip_members(trip_id,user_id,role,joined_at) VALUES($1,$2,'MEMBER',now())",
    [tripId, member.id],
  );
  const memberRead = await downloadExpense(expenseId, member);
  assert.equal(memberRead.status, 200);
  assert.deepEqual(Buffer.from(await memberRead.arrayBuffer()), png);
  await query('trip', 'UPDATE trip_members SET left_at=now() WHERE trip_id=$1 AND user_id=$2', [
    tripId,
    member.id,
  ]);
  assert.equal((await downloadExpense(expenseId, member)).status, 404);
  assert.equal(
    (await downloadExpense(expenseId, owner, '?object_key=' + encodeURIComponent(firstReceipt)))
      .status,
    400,
  );
  // Corrupt/missing backing-object fixtures are isolated to this disposable integration database.
  const missingKey = firstReceipt.replace(
    /\/receipts\/[0-9a-f-]{36}-/,
    `/receipts/${randomUUID()}-`,
  );
  await query(
    'finance',
    `INSERT INTO finance_files(object_key,fund_id,uploader_user_id,sha256,mime_type,size_bytes,state,expense_id,bound_at)
    SELECT $2,fund_id,uploader_user_id,sha256,mime_type,size_bytes,state,expense_id,bound_at FROM finance_files WHERE object_key=$1`,
    [firstReceipt, missingKey],
  );
  try {
    await query('finance', 'UPDATE fund_expenses SET receipt_object_key=$2 WHERE id=$1', [
      expenseId,
      missingKey,
    ]);
    assert.equal((await downloadExpense(expenseId, owner)).status, 404);
  } finally {
    await query('finance', 'UPDATE fund_expenses SET receipt_object_key=$2 WHERE id=$1', [
      expenseId,
      firstReceipt,
    ]);
  }
  const otherTrip = await newTrip();
  const otherFundResult = (await write(`/api/v1/trips/${otherTrip}/fund`, enableBody())).body.data;
  const otherFund = otherFundResult.id;
  // Membership in a different Trip grants nothing for this expense.
  await query(
    'trip',
    "INSERT INTO trip_members(trip_id,user_id,role,joined_at) VALUES($1,$2,'MEMBER',now())",
    [otherTrip, member.id],
  );
  assert.equal((await downloadExpense(expenseId, member)).status, 404);
  const otherKey = await uploadReceipt(owner, png, otherFund);
  const otherExpense = await mutate(
    `/api/v1/funds/${otherFund}/expenses`,
    'POST',
    {
      title: 'Cross-Fund receipt fixture',
      amount: '1000',
      receipt_object_key: otherKey,
      expected_finance_version: otherFundResult.finance_version,
    },
    owner,
  );
  assert.equal(otherExpense.status, 201);
  try {
    await query('finance', 'UPDATE fund_expenses SET receipt_object_key=$2 WHERE id=$1', [
      expenseId,
      otherKey,
    ]);
    assert.equal((await downloadExpense(expenseId, owner)).status, 404);
  } finally {
    await query('finance', 'UPDATE fund_expenses SET receipt_object_key=$2 WHERE id=$1', [
      expenseId,
      firstReceipt,
    ]);
  }
  pass(
    'Expense receipt resolves by ID after reload for Owner and plain Member; hides outsider, departed and cross-Trip member, missing object and cross-Fund attachment',
  );
  financeVersion = created.body.data.finance_version;

  const replay = await mutate(collection, 'POST', createBody, holder, createKey);
  assert.equal(replay.status, 201);
  assert.equal(replay.body.data.id, expenseId);
  assert.equal(replay.body.data.finance_version, financeVersion);
  assert.equal(
    (await mutate(collection, 'POST', { ...createBody, title: 'Khác' }, holder, createKey)).status,
    409,
  );

  const item = `/api/v1/expenses/${expenseId}`;
  const noOp = await mutate(
    item,
    'PATCH',
    {
      title: 'Taxi sân bay',
      expected_version: 1,
      expected_finance_version: financeVersion,
    },
    owner,
  );
  assert.equal(noOp.status, 200);
  assert.equal(noOp.body.data.version, 1);
  assert.equal(noOp.body.data.finance_version, financeVersion);

  const replacementBytes = await sharp({
    create: { width: 2, height: 2, channels: 3, background: 'red' },
  })
    .png()
    .toBuffer();
  const replacementReceipt = await uploadReceipt(owner, replacementBytes);
  const updated = await mutate(
    item,
    'PATCH',
    {
      description: null,
      amount: '250000',
      receipt_object_key: replacementReceipt,
      expected_version: 1,
      expected_finance_version: financeVersion,
    },
    owner,
  );
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.description, null);
  assert.equal(updated.body.data.amount, '250000');
  assert.equal(updated.body.data.receipt_available, true);
  assert.equal(updated.body.data.version, 2);
  financeVersion = updated.body.data.finance_version;
  assert.equal((await downloadReceipt(firstReceipt, holder)).status, 200);
  assert.equal((await downloadReceipt(replacementReceipt, holder)).status, 200);
  const currentReceipt = await downloadExpense(expenseId, holder);
  assert.equal(currentReceipt.status, 200);
  assert.deepEqual(Buffer.from(await currentReceipt.arrayBuffer()), replacementBytes);
  assert.equal(
    (
      await mutate(
        item,
        'PATCH',
        { title: 'Stale', expected_version: 1, expected_finance_version: financeVersion },
        holder,
      )
    ).status,
    409,
  );

  const submitted = await mutate(
    `${item}/submit`,
    'POST',
    { expected_version: 2, expected_finance_version: financeVersion },
    owner,
  );
  assert.equal(submitted.status, 200);
  assert.equal(submitted.body.data.status, 'SUBMITTED');
  assert(submitted.body.data.submitted_at);
  financeVersion = submitted.body.data.finance_version;
  assert.equal(
    (
      await mutate(
        `${item}/withdraw`,
        'POST',
        { expected_version: 3, expected_finance_version: financeVersion },
        owner,
      )
    ).status,
    403,
  );
  const withdrawn = await mutate(
    `${item}/withdraw`,
    'POST',
    { expected_version: 3, expected_finance_version: financeVersion },
    holder,
  );
  assert.equal(withdrawn.status, 200);
  assert.equal(withdrawn.body.data.status, 'DRAFT');
  assert.equal(withdrawn.body.data.submitted_at, null);
  financeVersion = withdrawn.body.data.finance_version;

  const cleared = await mutate(
    item,
    'PATCH',
    {
      receipt_object_key: null,
      expected_version: 4,
      expected_finance_version: financeVersion,
    },
    holder,
  );
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.data.version, 5);
  assert.equal(cleared.body.data.receipt_available, false);
  assert.equal((await downloadExpense(expenseId, owner)).status, 404);
  financeVersion = cleared.body.data.finance_version;
  assert.equal((await downloadReceipt(firstReceipt, owner)).status, 200);
  assert.equal((await downloadReceipt(replacementReceipt, owner)).status, 200);

  const second = await mutate(
    collection,
    'POST',
    {
      title: 'Khách sạn',
      amount: '500000',
      expected_finance_version: financeVersion,
    },
    owner,
  );
  assert.equal(second.status, 201);
  financeVersion = second.body.data.finance_version;
  const firstPage = await request(
    `${collection}?limit=1&status=DRAFT`,
    'GET',
    undefined,
    bearer(holder),
  );
  assert.equal(firstPage.status, 200);
  assert.equal(firstPage.body.data.items.length, 1);
  assert(firstPage.body.data.next_cursor);
  const nextPage = await request(
    `${collection}?limit=1&status=DRAFT&cursor=${firstPage.body.data.next_cursor}`,
    'GET',
    undefined,
    bearer(holder),
  );
  assert.equal(nextPage.status, 200);
  assert.equal(nextPage.body.data.items.length, 1);
  assert.notEqual(nextPage.body.data.items[0].id, firstPage.body.data.items[0].id);
  assert.equal(
    (
      await request(
        `${collection}?limit=1&status=SUBMITTED&cursor=${firstPage.body.data.next_cursor}`,
        'GET',
        undefined,
        bearer(holder),
      )
    ).status,
    400,
  );

  const removeKey = randomUUID();
  const removeBody = { expected_version: 5, expected_finance_version: financeVersion };
  const removed = await mutate(item, 'DELETE', removeBody, owner, removeKey);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.data.state, 'SUCCEEDED');
  // Retrying the same DELETE returns its stored receipt; a new key sees the expense as gone.
  const removedReplay = await mutate(item, 'DELETE', removeBody, owner, removeKey);
  assert.equal(removedReplay.status, 200, JSON.stringify(removedReplay.body));
  assert.equal(removedReplay.body.data.state, 'SUCCEEDED');
  assert.equal(removedReplay.body.data.operation_id, removed.body.data.operation_id);
  assert.equal((await mutate(item, 'DELETE', removeBody, owner)).status, 404);
  financeVersion += 1;
  assert.equal((await downloadReceipt(firstReceipt, owner)).status, 404);
  assert.equal((await downloadReceipt(replacementReceipt, owner)).status, 404);
  assert.equal((await downloadExpense(expenseId, owner)).status, 404);
  const list = await request(collection, 'GET', undefined, bearer(holder));
  assert.equal(list.status, 200);
  assert.equal(
    list.body.data.items.some((expense) => expense.id === expenseId),
    false,
  );

  const fund = (
    await query('finance', 'SELECT current_balance::text,finance_version FROM funds WHERE id=$1', [
      fundId,
    ])
  )[0];
  assert.equal(fund.current_balance, '0');
  assert.equal(fund.finance_version, financeVersion);
  assert.equal(
    (
      await query('finance', 'SELECT count(*) AS n FROM fund_transactions WHERE fund_id=$1', [
        fundId,
      ])
    )[0].n,
    '0',
  );
  const audit = await query(
    'finance',
    "SELECT action,actor_user_id FROM finance_audit_logs WHERE fund_id=$1 AND entity_type='Expense' ORDER BY occurred_at",
    [fundId],
  );
  assert(audit.some((row) => row.action === 'UPDATE_EXPENSE' && row.actor_user_id === owner.id));
  assert(audit.some((row) => row.action === 'WITHDRAW_EXPENSE' && row.actor_user_id === holder.id));
  pass(
    'Expense API096-101 enforces roles, replay, cursor, immutable receipt history and no-ledger behavior',
  );

  const requestId = randomUUID();
  const contributionId = randomUUID();
  await query(
    'finance',
    `INSERT INTO contribution_requests(id,fund_id,title,status,created_by_user_id)
     VALUES($1,$2,'Expense balance fixture','CLOSED',$3)`,
    [requestId, fundId, owner.id],
  );
  await query(
    'finance',
    `INSERT INTO contributions
     (id,request_id,fund_id,member_user_id,amount,status,destination_snapshot,
      destination_version,confirmed_by_user_id,confirmed_at,self_contribution)
     VALUES($1,$2,$3,$4,600000,'CONFIRMED',$5::jsonb,1,$4,now(),true)`,
    [contributionId, requestId, fundId, holder.id, JSON.stringify({ type: 'TEST' })],
  );
  await query(
    'finance',
    `INSERT INTO fund_transactions
     (fund_id,sequence,direction,transaction_type,amount,balance_after,contribution_id,
      actor_user_id,business_key)
     VALUES($1,1,'IN','CONTRIBUTION',600000,600000,$2,$3,$4)`,
    [fundId, contributionId, holder.id, `expense-fixture:${contributionId}`],
  );
  financeVersion = (
    await query(
      'finance',
      `UPDATE funds SET current_balance=600000,finance_version=finance_version+1,
       updated_at=clock_timestamp() WHERE id=$1 RETURNING finance_version`,
      [fundId],
    )
  )[0].finance_version;

  const secondId = second.body.data.id;
  const secondItem = `/api/v1/expenses/${secondId}`;
  const secondSubmitted = await mutate(
    `${secondItem}/submit`,
    'POST',
    { expected_version: 1, expected_finance_version: financeVersion },
    owner,
  );
  assert.equal(secondSubmitted.status, 200);
  financeVersion = secondSubmitted.body.data.finance_version;
  assert.equal(
    (
      await mutate(
        `${secondItem}/confirm`,
        'POST',
        {
          paid_at: '2026-10-22T14:15:30+07:00',
          payment_method: 'BANK_TRANSFER',
          expected_version: 2,
          expected_finance_version: financeVersion,
        },
        owner,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await mutate(
        `${secondItem}/confirm`,
        'POST',
        {
          paid_at: new Date(Date.now() + 86_400_000).toISOString(),
          payment_method: 'BANK_TRANSFER',
          expected_version: 2,
          expected_finance_version: financeVersion,
        },
        holder,
      )
    ).status,
    400,
    'a payment cannot be recorded as made in the future',
  );
  const confirmKey = randomUUID();
  const confirmed = await mutate(
    `${secondItem}/confirm`,
    'POST',
    {
      paid_at: '2026-10-22T14:15:30+07:00',
      payment_method: 'BANK_TRANSFER',
      expected_version: 2,
      expected_finance_version: financeVersion,
    },
    holder,
    confirmKey,
  );
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.data.status, 'CONFIRMED');
  assert.equal(confirmed.body.data.paid_by_user_id, holder.id);
  assert.equal(confirmed.body.data.confirmed_by_user_id, holder.id);
  assert.equal(confirmed.body.data.payment_method, 'BANK_TRANSFER');
  financeVersion = confirmed.body.data.finance_version;
  const confirmedReplay = await mutate(
    `${secondItem}/confirm`,
    'POST',
    {
      paid_at: '2026-10-22T14:15:30+07:00',
      payment_method: 'BANK_TRANSFER',
      expected_version: 2,
      expected_finance_version: financeVersion - 1,
    },
    holder,
    confirmKey,
  );
  assert.equal(confirmedReplay.status, 200);
  assert.equal(confirmedReplay.body.data.id, secondId);
  assert.equal(confirmedReplay.body.data.finance_version, financeVersion);
  let ledger = await query(
    'finance',
    `SELECT direction,transaction_type,amount::text,balance_after::text,expense_id,
            reversal_of_id,reason
     FROM fund_transactions WHERE fund_id=$1 ORDER BY sequence`,
    [fundId],
  );
  assert.deepEqual(ledger[1], {
    direction: 'OUT',
    transaction_type: 'EXPENSE',
    amount: '500000',
    balance_after: '100000',
    expense_id: secondId,
    reversal_of_id: null,
    reason: null,
  });

  const reversed = await mutate(
    `${secondItem}/reverse`,
    'POST',
    {
      reason: 'Merchant returned payment',
      expected_version: 3,
      expected_finance_version: financeVersion,
    },
    holder,
  );
  assert.equal(reversed.status, 200);
  assert.equal(reversed.body.data.status, 'REVERSED');
  assert.equal(reversed.body.data.receipt_available, second.body.data.receipt_available);
  assert.equal(reversed.body.data.paid_at, confirmed.body.data.paid_at);
  financeVersion = reversed.body.data.finance_version;
  assert.equal(
    (
      await mutate(
        `${secondItem}/reverse`,
        'POST',
        {
          reason: 'Again',
          expected_version: 4,
          expected_finance_version: financeVersion,
        },
        holder,
      )
    ).status,
    409,
  );
  ledger = await query(
    'finance',
    `SELECT id,direction,transaction_type,amount::text,balance_after::text,expense_id,
            reversal_of_id,reason
     FROM fund_transactions WHERE fund_id=$1 ORDER BY sequence`,
    [fundId],
  );
  assert.equal(ledger.length, 3);
  assert.equal(ledger[2].direction.trimEnd(), 'IN');
  assert.equal(ledger[2].transaction_type, 'REVERSAL');
  assert.equal(ledger[2].amount, '500000');
  assert.equal(ledger[2].balance_after, '600000');
  assert.equal(ledger[2].expense_id, null);
  assert.equal(ledger[2].reversal_of_id, ledger[1].id);
  assert.equal(ledger[2].reason, 'Merchant returned payment');

  const rejectedDraft = await mutate(
    collection,
    'POST',
    { title: 'Duplicate dinner', amount: '50000', expected_finance_version: financeVersion },
    owner,
  );
  assert.equal(rejectedDraft.status, 201);
  financeVersion = rejectedDraft.body.data.finance_version;
  const rejectedSubmitted = await mutate(
    `/api/v1/expenses/${rejectedDraft.body.data.id}/submit`,
    'POST',
    { expected_version: 1, expected_finance_version: financeVersion },
    owner,
  );
  assert.equal(rejectedSubmitted.status, 200);
  financeVersion = rejectedSubmitted.body.data.finance_version;
  const rejected = await mutate(
    `/api/v1/expenses/${rejectedDraft.body.data.id}/reject`,
    'POST',
    {
      reason: 'Duplicate request',
      expected_version: 2,
      expected_finance_version: financeVersion,
    },
    holder,
  );
  assert.equal(rejected.status, 200);
  assert.equal(rejected.body.data.status, 'REJECTED');
  assert.equal(rejected.body.data.rejected_reason, 'Duplicate request');
  financeVersion = rejected.body.data.finance_version;
  assert.equal(
    (
      await query('finance', 'SELECT count(*) AS n FROM fund_transactions WHERE fund_id=$1', [
        fundId,
      ])
    )[0].n,
    '3',
  );

  await query(
    'finance',
    `INSERT INTO fund_refunds
     (fund_id,member_user_id,amount,status,reason,requested_by_user_id)
     VALUES($1,$2,500000,'PENDING','Reserved for member',$3)`,
    [fundId, holder.id, owner.id],
  );
  financeVersion = (
    await query(
      'finance',
      `UPDATE funds SET finance_version=finance_version+1,updated_at=clock_timestamp()
       WHERE id=$1 RETURNING finance_version`,
      [fundId],
    )
  )[0].finance_version;
  const overspend = await mutate(
    collection,
    'POST',
    { title: 'Over available balance', amount: '150000', expected_finance_version: financeVersion },
    owner,
  );
  assert.equal(overspend.status, 201);
  financeVersion = overspend.body.data.finance_version;
  const overspendSubmitted = await mutate(
    `/api/v1/expenses/${overspend.body.data.id}/submit`,
    'POST',
    { expected_version: 1, expected_finance_version: financeVersion },
    owner,
  );
  assert.equal(overspendSubmitted.status, 200);
  financeVersion = overspendSubmitted.body.data.finance_version;
  assert.equal(
    (
      await mutate(
        `/api/v1/expenses/${overspend.body.data.id}/confirm`,
        'POST',
        {
          paid_at: '2026-10-22T15:00:00+07:00',
          payment_method: 'CASH',
          expected_version: 2,
          expected_finance_version: financeVersion,
        },
        holder,
      )
    ).status,
    409,
  );

  const concurrentDrafts = [];
  for (const title of ['Concurrent A', 'Concurrent B']) {
    const draft = await mutate(
      collection,
      'POST',
      { title, amount: '80000', expected_finance_version: financeVersion },
      owner,
    );
    assert.equal(draft.status, 201);
    financeVersion = draft.body.data.finance_version;
    concurrentDrafts.push(draft.body.data);
  }
  for (const draft of concurrentDrafts) {
    const submission = await mutate(
      `/api/v1/expenses/${draft.id}/submit`,
      'POST',
      { expected_version: 1, expected_finance_version: financeVersion },
      owner,
    );
    assert.equal(submission.status, 200);
    financeVersion = submission.body.data.finance_version;
  }
  const competing = await Promise.all(
    concurrentDrafts.map((draft) =>
      mutate(
        `/api/v1/expenses/${draft.id}/confirm`,
        'POST',
        {
          paid_at: '2026-10-22T16:00:00+07:00',
          payment_method: 'CASH',
          expected_version: 2,
          expected_finance_version: financeVersion,
        },
        holder,
      ),
    ),
  );
  assert.deepEqual(competing.map((result) => result.status).sort(), [200, 409]);
  const settledRows = await query(
    'finance',
    'SELECT status FROM fund_expenses WHERE id=ANY($1::uuid[]) ORDER BY status',
    [concurrentDrafts.map((draft) => draft.id)],
  );
  assert.deepEqual(
    settledRows.map((row) => row.status),
    ['CONFIRMED', 'SUBMITTED'],
  );
  const finalFund = (
    await query('finance', 'SELECT current_balance::text FROM funds WHERE id=$1', [fundId])
  )[0];
  assert.equal(finalFund.current_balance, '520000');
  assert.equal(
    (
      await query(
        'finance',
        `SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN amount ELSE -amount END),0)::text AS balance
         FROM fund_transactions WHERE fund_id=$1`,
        [fundId],
      )
    )[0].balance,
    finalFund.current_balance,
  );
  pass(
    'Expense API102-104 enforces Holder settlement, reservation, replay, linked reversal and concurrent balance safety',
  );
  await runExpenseFundingTests(h, helpers, mutate);
}

/** Q6: Hà advanced money for the group. The Fund says who is owed and whether it can pay. */
async function runExpenseFundingTests(h, { newTrip, write, enableBody }, mutate) {
  const { query, request, bearer, pass } = h;
  const { owner, holder, member, outsider } = h.actors;
  const tripId = await newTrip();
  await query(
    'trip',
    "INSERT INTO trip_members(trip_id,user_id,role,joined_at) VALUES($1,$2,'MEMBER',now())",
    [tripId, member.id],
  );
  const enabled = await write(`/api/v1/trips/${tripId}/fund`, enableBody());
  assert.equal(enabled.status, 201);
  const fundId = enabled.body.data.id,
    collection = `/api/v1/funds/${fundId}/expenses`;
  const requestId = randomUUID(),
    contributionId = randomUUID();
  await query(
    'finance',
    `INSERT INTO contribution_requests(id,fund_id,title,status,created_by_user_id)
     VALUES($1,$2,'Funding fixture','CLOSED',$3)`,
    [requestId, fundId, owner.id],
  );
  await query(
    'finance',
    `INSERT INTO contributions(id,request_id,fund_id,member_user_id,amount,status,destination_snapshot,destination_version,confirmed_by_user_id,confirmed_at)
     VALUES($1,$2,$3,$4,2200000,'CONFIRMED','{}',1,$5,now())`,
    [contributionId, requestId, fundId, member.id, holder.id],
  );
  await query(
    'finance',
    `INSERT INTO fund_transactions(fund_id,sequence,direction,transaction_type,amount,balance_after,contribution_id,actor_user_id,business_key)
     VALUES($1,1,'IN','CONTRIBUTION',2200000,2200000,$2,$3,$4)`,
    [fundId, contributionId, holder.id, `fixture:${contributionId}`],
  );
  let financeVersion = (
    await query(
      'finance',
      'UPDATE funds SET current_balance=2200000,finance_version=finance_version+1 WHERE id=$1 RETURNING finance_version',
      [fundId],
    )
  )[0].finance_version;
  const body = { title: 'Khách sạn', amount: '3600000', advanced_by_user_id: member.id };
  const create = (fields, user = member) =>
    mutate(collection, 'POST', { ...fields, expected_finance_version: financeVersion }, user);
  const stranger = await create({ ...body, advanced_by_user_id: outsider.id });
  assert([400, 409].includes(stranger.status), JSON.stringify(stranger.body));
  const created = await create(body);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  let row = created.body.data;
  financeVersion = row.finance_version;
  assert.equal(row.advanced_by_user_id, member.id);
  assert.equal(row.paid_by_user_id ?? null, null);
  const act = async (name, user, extra = {}, method = 'POST') => {
    const result = await mutate(
      `/api/v1/expenses/${row.id}${name}`,
      method,
      { expected_version: row.version, expected_finance_version: financeVersion, ...extra },
      user,
    );
    if (result.status === 200) {
      row = result.body.data;
      financeVersion = row.finance_version;
    }
    return result;
  };
  assert.equal((await act('', member, { advanced_by_user_id: null }, 'PATCH')).status, 200);
  assert.equal(row.advanced_by_user_id ?? null, null);
  assert.equal((await act('', member, { advanced_by_user_id: member.id }, 'PATCH')).status, 200);
  assert.equal((await act('/submit', member)).status, 200);
  const seen = async (user) => {
    const list = await request(collection, 'GET', undefined, bearer(user));
    assert.equal(list.status, 200);
    return list.body.data.items.find((item) => item.id === row.id);
  };
  const byHolder = await seen(holder);
  assert.equal(byHolder.available_balance_after, '0');
  assert.equal(byHolder.shortfall_amount, '1400000');
  assert(byHolder.available_actions.includes('REJECT'));
  assert.equal(byHolder.available_actions.includes('CONFIRM'), false);
  const paid = { paid_at: '2026-10-22T14:15:30+07:00', payment_method: 'BANK_TRANSFER' };
  const refused = await act('/confirm', holder, paid);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.details?.reason, 'INSUFFICIENT_AVAILABLE_BALANCE');
  assert.equal((await act('/withdraw', member)).status, 200);
  assert.equal((await act('', member, { amount: '1200000' }, 'PATCH')).status, 200);
  assert.equal((await act('/submit', member)).status, 200);
  const funded = await seen(holder);
  assert.equal(funded.available_balance_after, '1000000');
  assert.equal(funded.shortfall_amount, '0');
  assert(funded.available_actions.includes('CONFIRM'));
  assert.equal((await act('/confirm', holder, paid)).status, 200);
  assert.equal(row.advanced_by_user_id, member.id);
  assert.equal(row.paid_by_user_id, holder.id);
  assert.deepEqual(
    await query(
      'finance',
      "SELECT amount::text,balance_after::text FROM fund_transactions WHERE fund_id=$1 AND transaction_type='EXPENSE'",
      [fundId],
    ),
    [{ amount: '1200000', balance_after: '1000000' }],
  );
  pass('Expense names who advanced it, states the shortfall before approval and books one OUT');
}
