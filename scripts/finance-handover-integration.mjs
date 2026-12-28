import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {
  PaymentRepository,
} = require('../apps/finance-service/dist/repositories/payment.repository.js');
const {
  BankTransferRepository,
} = require('../apps/finance-service/dist/repositories/bank-transfer.repository.js');
const { contributionTransferReference } = require('../packages/common/dist/index.js');
const sharp = createRequire(new URL('../apps/finance-service/package.json', import.meta.url))(
  'sharp',
);
const {
  parseContributionManagementInput,
} = require('../apps/finance-service/dist/inputs/contribution-management.input.js');

export async function runHandoverTests(h, helpers) {
  const { request, query, transaction, bearer, waitFor, pass } = h;
  const { owner, holder, outsider } = h.actors;
  const { newTrip, write, enableBody, repo, tripClient, fundCommandHash } = helpers;
  const mutate = async (path, body, user = owner, key = randomUUID(), method = 'POST') => {
    const invoke = () => request(path, method, body, { ...bearer(user), 'idempotency-key': key });
    const first = await invoke();
    if (first.status !== 202) return first;
    await waitFor(async () => {
      const r = await request(`/api/v1/operations/${key}`, 'GET', undefined, bearer(user));
      return r.status === 200 && ['SUCCEEDED', 'FAILED'].includes(r.body.data.state);
    });
    return invoke();
  };
  await runOpenContributionsAfterHandover(h, helpers, mutate);
  await runFundReturnsToSameHolder(h, helpers, mutate);
  await runRefundKeptByFormerHolder(h, helpers, mutate);
  const tripId = await newTrip();
  const enabled = await write(`/api/v1/trips/${tripId}/fund`, enableBody());
  assert.equal(enabled.status, 201);
  const fundId = enabled.body.data.id,
    collection = `/api/v1/funds/${fundId}/holder-handovers`;
  const getFund = async () => {
    const r = await request(`/api/v1/trips/${tripId}/fund`, 'GET', undefined, bearer(owner));
    assert.equal(r.status, 200);
    return r.body.data;
  };
  const get = async (id, user = owner) =>
    request(`/api/v1/holder-handovers/${id}`, 'GET', undefined, bearer(user));
  const handoverData = (result) => {
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.data;
  };
  const action = (row, name, user, extra = {}, key = randomUUID()) =>
    mutate(
      `/api/v1/holder-handovers/${row.id}/${name}`,
      { expected_version: row.version, expected_finance_version: row.finance_version, ...extra },
      user,
      key,
    );
  const createBody = {
    new_holder_user_id: owner.id,
    expected_finance_version: enabled.body.data.finance_version,
  };
  assert.equal((await request(collection, 'POST', createBody, bearer(owner))).status, 400);
  assert.equal((await mutate(collection, createBody, holder)).status, 403);
  assert([403, 404].includes((await mutate(collection, createBody, outsider)).status));
  assert.equal(
    (await mutate(collection, { ...createBody, new_holder_user_id: holder.id })).status,
    409,
  );
  assert.equal(
    (await mutate(collection, { ...createBody, new_holder_user_id: outsider.id })).status,
    409,
  );
  pass('Handover create requires Owner, active distinct successor and idempotency key');
  const createKey = randomUUID(),
    created = await mutate(collection, createBody, owner, createKey);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  let row = created.body.data;
  assert.equal(row.status, 'NOMINATED');
  assert.equal(row.snapshot, null);
  const replay = await mutate(collection, createBody, owner, createKey);
  assert.deepEqual(replay.body.data, row);
  assert.equal((await mutate(collection, createBody)).status, 409);
  assert.equal(
    (
      await query(
        'finance',
        "SELECT count(*)::int n FROM fund_holder_handovers WHERE fund_id=$1 AND status IN ('NOMINATED','ACCEPTED')",
        [fundId],
      )
    )[0].n,
    1,
  );
  assert([403, 404].includes((await get(row.id, outsider)).status));
  assert(
    [403, 404].includes((await request(collection, 'GET', undefined, bearer(outsider))).status),
  );
  pass('Handover single active workflow, exact replay, outsider read masking');
  assert.equal(
    (
      await mutate(`/api/v1/funds/${fundId}/closures`, {
        expected_finance_version: row.finance_version,
      })
    ).status,
    409,
  );
  assert.equal((await action(row, 'accept', holder)).status, 403);
  assert.equal(
    (await action(row, 'confirm', holder, { expected_snapshot_finance_version: 1 })).status,
    409,
  );
  const accepted = await action(row, 'accept', owner);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  row = accepted.body.data;
  assert.equal(row.status, 'ACCEPTED');
  assert.equal(row.snapshot.current_balance, '0');
  assert.equal(row.snapshot.reserved_refund, '0');
  assert.match(row.snapshot.fingerprint, /^[a-f0-9]{64}$/);
  assert.equal((await getFund()).holder_user_id, holder.id);
  pass('Only nominated successor accepts; accepted snapshot retains old Holder and blocks closure');
  const expense = {
    title: 'Forbidden new obligation',
    amount: '100',
    category: 'Test',
    paid_at: '2026-11-12T03:00:00Z',
    payment_method: 'CASH',
    expected_finance_version: row.finance_version,
  };
  const blockedExpense = await mutate(`/api/v1/funds/${fundId}/expenses`, expense, holder);
  assert.equal(blockedExpense.status, 409);
  assert.equal(blockedExpense.body.error.details?.reason, 'HANDOVER_IN_PROGRESS');
  assert.equal(
    (
      await query('finance', 'SELECT count(*)::int n FROM fund_expenses WHERE fund_id=$1', [fundId])
    )[0].n,
    0,
  );
  pass('Accepted handover blocks new expense obligations without creating rows');
  const firstConfirm = await action(row, 'confirm', holder, {
    expected_snapshot_finance_version: row.snapshot_finance_version,
  });
  assert.equal(firstConfirm.status, 200, JSON.stringify(firstConfirm.body));
  row = firstConfirm.body.data;
  assert(row.old_holder_confirmed_at);
  assert.equal(row.new_holder_confirmed_at, null);
  assert.equal((await getFund()).holder_user_id, holder.id);
  assert.equal(
    (
      await action(row, 'confirm', holder, {
        expected_snapshot_finance_version: row.snapshot_finance_version,
      })
    ).status,
    409,
  );
  const budget = await mutate(
    `/api/v1/funds/${fundId}/budget`,
    { budget_amount: '100000', expected_finance_version: row.finance_version },
    owner,
    randomUUID(),
    'PATCH',
  );
  assert.equal(budget.status, 200, JSON.stringify(budget.body));
  row = handoverData(await get(row.id));
  assert.equal(row.snapshot_stale, true);
  assert.equal(row.old_holder_confirmed_at, null);
  assert.equal(row.new_holder_confirmed_at, null);
  assert.equal(
    (
      await action(row, 'confirm', owner, {
        expected_snapshot_finance_version: row.snapshot_finance_version,
      })
    ).status,
    409,
  );
  const refreshed = await action(row, 'refresh-snapshot', owner);
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
  row = refreshed.body.data;
  assert.equal(row.snapshot_stale, false);
  assert.equal(row.old_holder_confirmed_at, null);
  assert.equal(row.snapshot_finance_version, budget.body.data.finance_version);
  pass(
    'Changed finance version invalidates old confirmations; explicit refresh captures new snapshot',
  );
  // Pending provider transitions can change without a Fund version increment. They must still invalidate consent.
  const requestId = randomUUID(),
    contributionId = randomUUID(),
    attemptId = randomUUID();
  await query(
    'finance',
    `INSERT INTO contribution_requests(id,fund_id,title,amount_per_member,status,created_by_user_id) VALUES($1,$2,'Handover pending fixture',100,'OPEN',$3)`,
    [requestId, fundId, owner.id],
  );
  await query(
    'finance',
    `INSERT INTO contributions(id,request_id,fund_id,member_user_id,amount,status,destination_snapshot,destination_version) VALUES($1,$2,$3,$4,100,'PENDING','{}',1)`,
    [contributionId, requestId, fundId, owner.id],
  );
  // Keep this manually advanced fixture outside the running sandbox dispatcher's candidates.
  await query(
    'finance',
    `INSERT INTO payment_attempts(id,contribution_id,provider,environment,amount,client_request_id,status,merchant_id,provider_order_id,destination_snapshot) VALUES($1,$2,'MOMO_SANDBOX','TEST',100,$3,'CREATED','handover-fixture',$3,'{}')`,
    [attemptId, contributionId, randomUUID()],
  );
  row = handoverData(await get(row.id));
  assert.equal(row.snapshot_stale, true);
  row = handoverData(await action(row, 'refresh-snapshot', owner));
  assert(row.snapshot.pending_payment_ids.includes(attemptId));
  assert(row.snapshot.pending_contribution_ids.includes(contributionId));
  row = handoverData(
    await action(row, 'confirm', holder, {
      expected_snapshot_finance_version: row.snapshot_finance_version,
    }),
  );
  await query(
    'finance',
    "UPDATE payment_attempts SET status='PENDING',updated_at=clock_timestamp() WHERE id=$1",
    [attemptId],
  );
  row = handoverData(await get(row.id));
  assert.equal(row.snapshot_stale, true);
  assert.equal(row.old_holder_confirmed_at, null);
  assert.equal(
    (
      await action(row, 'confirm', owner, {
        expected_snapshot_finance_version: row.snapshot_finance_version,
      })
    ).status,
    409,
  );
  row = handoverData(await action(row, 'refresh-snapshot', owner));
  pass('Snapshot fingerprint detects unversioned provider state and retains pending liabilities');
  const payments = new PaymentRepository(helpers.financeDb);
  async function assertWriterUsesFundLock(label, work) {
    await query(
      'finance',
      `UPDATE payment_attempts SET status='PENDING',needs_reconciliation=false,provider_payload='{"phase":"CREATE_DISPATCH"}',updated_at=clock_timestamp()-interval '2 minutes',expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1`,
      [attemptId],
    );
    let release, announce;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const locked = new Promise((resolve) => {
      announce = resolve;
    });
    const blocking = transaction('finance', async (client) => {
      await client.query('SELECT id FROM funds WHERE id=$1 FOR UPDATE', [fundId]);
      announce();
      await gate;
    });
    await locked;
    let finished = false;
    const writing = work().then(() => {
      finished = true;
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(finished, false, `${label} bypassed Fund lock`);
    } finally {
      release();
    }
    await Promise.all([blocking, writing]);
  }
  await assertWriterUsesFundLock('failDispatch', () => payments.failDispatch(attemptId));
  await assertWriterUsesFundLock('completeDispatch', () =>
    payments.completeDispatch(attemptId, { resultCode: 0, responseTime: Date.now() }),
  );
  await assertWriterUsesFundLock('markStaleDispatches', () => payments.markStaleDispatches());
  row = handoverData(await get(row.id));
  assert.equal(row.snapshot_stale, true);
  row = handoverData(await action(row, 'refresh-snapshot', owner));
  pass(
    'Provider dispatch completion, failure and timeout serialize with the same Fund snapshot lock',
  );
  const secondParty = await action(row, 'confirm', owner, {
    expected_snapshot_finance_version: row.snapshot_finance_version,
  });
  assert.equal(secondParty.status, 200, JSON.stringify(secondParty.body));
  row = secondParty.body.data;
  assert.equal(row.status, 'ACCEPTED');
  assert.equal(row.old_holder_confirmed_at, null);
  assert(row.new_holder_confirmed_at);
  const finalKey = randomUUID(),
    finalBody = {
      expected_version: row.version,
      expected_finance_version: row.finance_version,
      expected_snapshot_finance_version: row.snapshot_finance_version,
    };
  const finalized = await mutate(
    `/api/v1/holder-handovers/${row.id}/confirm`,
    finalBody,
    holder,
    finalKey,
  );
  assert.equal(finalized.status, 200, JSON.stringify(finalized.body));
  row = finalized.body.data;
  assert.equal(row.status, 'COMPLETED');
  assert(row.old_holder_confirmed_at && row.new_holder_confirmed_at && row.completed_at);
  const after = await getFund();
  assert.equal(after.holder_user_id, owner.id);
  assert.equal(after.finance_version, row.snapshot_finance_version + 1);
  assert.equal(after.current_balance, '0');
  assert.equal(
    (
      await query('finance', 'SELECT count(*)::int n FROM fund_transactions WHERE fund_id=$1', [
        fundId,
      ])
    )[0].n,
    0,
  );
  const destinations = await query(
    'finance',
    'SELECT active,is_default,confirmed_by_holder_at FROM payment_destinations WHERE fund_id=$1',
    [fundId],
  );
  assert(
    destinations.length > 0 &&
      destinations.every((x) => !x.active && !x.is_default && x.confirmed_by_holder_at === null),
  );
  const finalReplay = await mutate(
    `/api/v1/holder-handovers/${row.id}/confirm`,
    finalBody,
    holder,
    finalKey,
  );
  assert.deepEqual(finalReplay.body.data, row);
  assert.equal((await getFund()).finance_version, after.finance_version);
  pass(
    'Both parties atomically transfer Holder once; destinations reset, ledger unchanged and replay succeeds for former Holder',
  );
  const cancelled = await mutate(collection, {
    new_holder_user_id: holder.id,
    expected_finance_version: after.finance_version,
  });
  assert.equal(cancelled.status, 201, JSON.stringify(cancelled.body));
  let next = cancelled.body.data;
  const cancel = await action(next, 'cancel', holder, { reason: 'Không tiếp nhận lúc này' });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.data.status, 'CANCELLED');
  assert.equal((await getFund()).holder_user_id, owner.id);
  assert.equal((await action(cancel.body.data, 'accept', holder)).status, 409);
  pass('Cancellation preserves current Holder and terminal workflow cannot reopen');
  // Actual recovery: commit Finance side without acknowledging the Trip operation, then let recovery reconcile it.
  const recoveryTrip = await newTrip(),
    recoveryFund = (await write(`/api/v1/trips/${recoveryTrip}/fund`, enableBody())).body.data;
  const command = {
    scope: 'CREATE_HOLDER_HANDOVER',
    actor: owner.id,
    tripId: recoveryTrip,
    fundId: recoveryFund.id,
    body: { newHolderUserId: owner.id, expectedFinanceVersion: recoveryFund.finance_version },
  };
  const recoveryId = randomUUID(),
    input = { ...command, operationId: recoveryId, hash: fundCommandHash(command) };
  const guard = await tripClient.call(
    'BeginFinanceOperation',
    {
      operation_id: recoveryId,
      trip_id: recoveryTrip,
      actor: { actor_user_id: owner.id },
      command: input.scope,
      request_hash: input.hash,
    },
    randomUUID(),
    Date.now() + 5000,
  );
  assert.equal((await repo.execute(input, guard, randomUUID())).status, 'COMMITTED');
  await query('trip', 'UPDATE trip_operations SET next_retry_at=now() WHERE operation_id=$1', [
    recoveryId,
  ]);
  await waitFor(async () => {
    const r = await request(`/api/v1/operations/${recoveryId}`, 'GET', undefined, bearer(owner));
    return r.status === 200 && r.body.data.state === 'SUCCEEDED';
  });
  const recovered = await mutate(
    `/api/v1/funds/${recoveryFund.id}/holder-handovers`,
    { new_holder_user_id: owner.id, expected_finance_version: recoveryFund.finance_version },
    owner,
    recoveryId,
  );
  assert.equal(recovered.status, 201, JSON.stringify(recovered.body));
  assert.equal(
    (
      await query('finance', 'SELECT count(*)::int n FROM fund_holder_handovers WHERE fund_id=$1', [
        recoveryFund.id,
      ])
    )[0].n,
    1,
  );
  pass(
    'Committed handover command recovers after missing Trip completion without duplicate nomination',
  );
}

/**
 * Lan holds the Fund. Minh already told Lan "đã chuyển", An has not paid. The Fund goes to Bình, who
 * is also the Owner. Every old contribution must have a legal way to finish, and only once.
 */
async function runOpenContributionsAfterHandover(h, helpers, mutate) {
  const { request, query, bearer, waitFor, pass } = h;
  const { newTrip, write, enableBody, repo, tripClient, fundCommandHash } = helpers;
  const { owner: binh, holder: lan, member: minh, outsider: an } = h.actors;
  const tripId = await newTrip();
  for (const user of [minh, an])
    await query(
      'trip',
      "INSERT INTO trip_members(trip_id,user_id,role,joined_at) VALUES($1,$2,'MEMBER',now())",
      [tripId, user.id],
    );
  const enabled = await write(`/api/v1/trips/${tripId}/fund`, enableBody());
  assert.equal(enabled.status, 201);
  const fundId = enabled.body.data.id;
  const ok = (result, status = 200) => {
    assert.equal(result.status, status, JSON.stringify(result.body));
    return result.body.data;
  };
  const get = async (path, user) => ok(await request(path, 'GET', undefined, bearer(user)));
  const fund = (user = binh) => get(`/api/v1/trips/${tripId}/fund`, user);
  const version = async () => (await fund()).finance_version;
  const reason = (result) => {
    assert.equal(result.status, 409, JSON.stringify(result.body));
    assert.equal(result.body.error.code, 'STATE_CONFLICT');
    return result.body.error.details?.reason;
  };
  const ledger = async () =>
    (
      await query(
        'finance',
        'SELECT count(*)::int n,COALESCE(sum(amount),0)::text total FROM fund_transactions WHERE fund_id=$1',
        [fundId],
      )
    )[0];
  const contributions = async (user) =>
    (await get(`/api/v1/funds/${fundId}/contribution-requests?limit=50`, user)).items.flatMap(
      (item) => item.contributions,
    );
  const find = async (user, id) => (await contributions(user)).find((c) => c.id === id);
  const act = async (row, name, user, extra = {}, key = randomUUID()) =>
    mutate(
      `/api/v1/contributions/${row.id}/${name}`,
      { expected_version: row.version, expected_finance_version: await version(), ...extra },
      user,
      key,
    );
  const destination = async () =>
    (
      await query(
        'finance',
        'SELECT * FROM payment_destinations WHERE fund_id=$1 AND active AND is_default',
        [fundId],
      )
    )[0];
  const confirmDestination = async (user) => {
    const row = await destination();
    ok(
      await mutate(
        `/api/v1/funds/${fundId}/destinations/${row.id}/confirm`,
        { expected_version: row.version, expected_finance_version: await version() },
        user,
      ),
    );
    return row.id;
  };
  const collect = async (title, rows, destinationId) =>
    ok(
      await mutate(`/api/v1/funds/${fundId}/contribution-requests`, {
        title,
        contributions: rows.map(([user, amount]) => ({
          member_user_id: user.id,
          amount,
          destination_id: destinationId,
        })),
        expected_finance_version: await version(),
      }),
      201,
    ).contributions;

  assert.deepEqual((await fund(lan)).setup, {
    step: 'HOLDER_CONFIRMATION_REQUIRED',
    required_roles: ['HOLDER'],
    required_user_id: lan.id,
  });
  const first = await confirmDestination(lan);
  assert.equal((await fund(binh)).viewer.can_create_contribution_request, true);
  assert.equal((await fund(lan)).viewer.can_create_contribution_request, false);
  const one = await collect(
    'Đợt 1',
    [
      [minh, '500000'],
      [an, '500000'],
    ],
    first,
  );
  const two = await collect('Đợt 2', [[an, '200000']], first);
  const minhOld = one.find((c) => c.member_user_id === minh.id),
    anOld = one.find((c) => c.member_user_id === an.id),
    anSecond = two[0];
  const storedOld = (
    await query('finance', 'SELECT * FROM contributions WHERE id=$1', [anOld.id])
  )[0];
  const totals = (toTransfer, awaiting, confirmed) => ({
    to_transfer: toTransfer,
    awaiting_confirmation: awaiting,
    confirmed,
  });
  const sum = (amount, count) => ({ amount, count });
  assert.deepEqual(
    (await fund(an)).my_contributions,
    totals(sum('700000', 2), sum('0', 0), sum('0', 0)),
  );
  ok(await act(minhOld, 'report-transfer', minh));
  assert.deepEqual(
    (await fund(minh)).my_contributions,
    totals(sum('0', 0), sum('500000', 1), sum('0', 0)),
  );
  assert.deepEqual(
    (await fund(lan)).all_contributions,
    totals(sum('700000', 2), sum('500000', 1), sum('0', 0)),
  );
  pass('Fund tells each member what is to transfer, awaiting confirmation and confirmed');

  let handover = ok(
    await mutate(`/api/v1/funds/${fundId}/holder-handovers`, {
      new_holder_user_id: binh.id,
      expected_finance_version: await version(),
    }),
    201,
  );
  const step = async (name, user, extra = {}) => {
    handover = ok(
      await mutate(
        `/api/v1/holder-handovers/${handover.id}/${name}`,
        {
          expected_version: handover.version,
          expected_finance_version: handover.finance_version,
          ...extra,
        },
        user,
      ),
    );
  };
  await step('accept', binh);
  for (const user of [lan, binh])
    await step('confirm', user, {
      expected_snapshot_finance_version: handover.snapshot_finance_version,
    });
  assert.equal(handover.status, 'COMPLETED');

  const minhRow = await find(binh, minhOld.id);
  assert.equal(minhRow.recipient_holder_user_id, lan.id);
  assert.equal(minhRow.previous_holder_confirmation_required, true);
  assert(minhRow.available_actions.includes('CONFIRM_RECEIVED'));
  assert.equal(
    reason(await act(minhRow, 'confirm-received', binh)),
    'PREVIOUS_HOLDER_CONFIRMATION_REQUIRED',
  );
  assert.deepEqual(await ledger(), { n: 0, total: '0' });
  const confirmKey = randomUUID(),
    confirmBody = {
      expected_version: minhRow.version,
      expected_finance_version: await version(),
      previous_holder_transfer_confirmed: true,
    };
  const confirm = () =>
    mutate(`/api/v1/contributions/${minhRow.id}/confirm-received`, confirmBody, binh, confirmKey);
  const confirmed = ok(await confirm());
  assert.equal(confirmed.status, 'CONFIRMED');
  assert.deepEqual(ok(await confirm()), confirmed);
  assert.deepEqual(await ledger(), { n: 1, total: '500000' });
  pass('Money reported to the former Holder needs an explicit acknowledgement and is booked once');

  const paidOldAccount = await new BankTransferRepository(helpers.financeDb).receive(
    {
      provider: 'SEPAY',
      providerTransactionId: randomUUID(),
      transferType: 'IN',
      amount: 500000n,
      content: contributionTransferReference(anOld.id),
      accountNumber: storedOld.destination_snapshot.recipient.account_number,
      bankGateway: storedOld.destination_snapshot.recipient.bank_code,
      referenceCode: null,
      subAccount: null,
      transactionAt: new Date(),
      payload: {},
    },
    randomUUID(),
  );
  assert.equal(paidOldAccount.status, 'NEEDS_REVIEW');
  assert.equal(
    (
      await query('finance', 'SELECT review_reason FROM bank_transfer_receipts WHERE id=$1', [
        paidOldAccount.receiptId,
      ])
    )[0].review_reason,
    'PREVIOUS_HOLDER_REVIEW_REQUIRED',
  );
  assert.deepEqual(await ledger(), { n: 1, total: '500000' });
  assert.equal((await find(an, anOld.id)).status, 'PENDING');
  // Isolated fixture only: the rest of this scenario closes the Fund without that transfer.
  await query('finance', 'DELETE FROM bank_transfer_receipts WHERE id=$1', [
    paidOldAccount.receiptId,
  ]);
  pass('A bank webhook never books money that reached the former Holder');

  const anRow = await find(an, anOld.id);
  assert.equal(anRow.instruction_valid, false);
  assert.equal(anRow.instruction_invalid_reason, 'DESTINATION_HOLDER_CHANGED');
  assert.equal(anRow.available_actions.includes('REISSUE'), false);
  assert.equal(
    reason(await request(`/api/v1/contributions/${anOld.id}/vietqr`, 'GET', undefined, bearer(an))),
    'DESTINATION_HOLDER_CHANGED',
  );
  assert.equal(
    reason(await act(anRow, 'reissue', binh, { reason: 'Đổi người giữ quỹ' })),
    'DEFAULT_DESTINATION_NOT_READY',
  );
  assert.equal((await find(binh, anOld.id)).available_actions.includes('REISSUE'), false);
  assert.equal((await fund()).setup.step, 'DESTINATION_REQUIRED');
  ok(
    await mutate(`/api/v1/funds/${fundId}/destinations`, {
      destination_type: 'VIETQR',
      bank_code: 'VCB',
      account_number: '0009998887',
      account_name: 'TEST BINH HOLDER',
      is_default: true,
      active: true,
      expected_finance_version: await version(),
    }),
    201,
  );
  await confirmDestination(binh);
  assert((await find(binh, anOld.id)).available_actions.includes('REISSUE'));
  assert.equal((await act(anRow, 'reissue', an, { reason: 'Tự đổi' })).status, 403);
  const reissueKey = randomUUID(),
    reissueBody = {
      expected_version: anRow.version,
      expected_finance_version: await version(),
      reason: 'Đổi người giữ quỹ',
    };
  const reissue = (body = reissueBody) =>
    mutate(`/api/v1/contributions/${anOld.id}/reissue`, body, binh, reissueKey);
  const fresh = ok(await reissue(), 201);
  assert.deepEqual(ok(await reissue(), 201), fresh);
  assert.equal((await reissue({ ...reissueBody, reason: 'Khác' })).status, 409);
  assert.equal(fresh.status, 'PENDING');
  assert.equal(fresh.amount, '500000');
  assert.equal(fresh.request_id, anOld.request_id);
  assert.equal(fresh.replaces_contribution_id, anOld.id);
  assert.equal(fresh.recipient_holder_user_id, binh.id);
  assert.equal(fresh.instruction_valid, true);
  // The server clock may be set back between a handover and the next code.
  await query(
    'finance',
    "UPDATE contributions SET created_at=created_at-interval '1 hour' WHERE id=$1",
    [fresh.id],
  );
  assert.equal((await find(an, fresh.id)).instruction_valid, true);
  const cancelled = await find(an, anOld.id);
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(cancelled.replaced_by_contribution_id, fresh.id);
  assert.deepEqual(cancelled.available_actions, []);
  const [oldRow, newRow] = await Promise.all(
    [anOld.id, fresh.id].map(
      async (id) => (await query('finance', 'SELECT * FROM contributions WHERE id=$1', [id]))[0],
    ),
  );
  assert.deepEqual(oldRow.destination_snapshot, storedOld.destination_snapshot);
  assert.notDeepEqual(newRow.destination_snapshot, storedOld.destination_snapshot);
  assert.equal(
    (await query('finance', 'SELECT id FROM contributions WHERE request_id=$1', [anOld.request_id]))
      .length,
    3,
  );
  assert.equal(JSON.stringify(await contributions(binh)).includes('0009998887'), false);
  const instruction = await get(`/api/v1/contributions/${fresh.id}/vietqr`, an);
  assert.equal(instruction.account_number, '0009998887');
  assert.equal(instruction.amount, '500000');
  assert.equal((await act(cancelled, 'report-transfer', an)).status, 409);
  assert.equal((await act(cancelled, 'reissue', binh, { reason: 'Lần hai' })).status, 409);
  assert.equal(fresh.available_actions?.includes('REISSUE') ?? false, false);
  assert.equal(
    reason(await act(fresh, 'reissue', binh, { reason: 'Không có gì đổi' })),
    'INSTRUCTION_STILL_VALID',
  );
  pass('Unpaid contribution is reissued to the new Holder once; the old snapshot stays as written');

  const reportedFresh = ok(await act(fresh, 'report-transfer', an));
  assert.equal(reportedFresh.previous_holder_confirmation_required, false);
  ok(await act(reportedFresh, 'confirm-received', binh));
  assert.deepEqual(await ledger(), { n: 2, total: '1000000' });
  const readiness = () => get(`/api/v1/funds/${fundId}/closure-readiness`, binh);
  const blocked = (await readiness()).blockers.flatMap((b) => b.items ?? []);
  assert.deepEqual(
    blocked.filter((item) => item.id === anSecond.id).map((item) => item.required_user_id),
    [binh.id],
  );
  assert.equal(
    blocked.some((item) => [minhOld.id, anOld.id, fresh.id].includes(item.id)),
    false,
  );
  // Finance commits the second reissue, then Trip never hears back: recovery must finish it.
  const second = await find(binh, anSecond.id),
    recoveryId = randomUUID();
  const recoveryBody = {
    expected_version: second.version,
    expected_finance_version: await version(),
    reason: 'Đổi người giữ quỹ',
  };
  const command = {
    scope: 'REISSUE_CONTRIBUTION',
    actor: binh.id,
    tripId,
    fundId,
    requestId: second.request_id,
    contributionId: second.id,
    body: parseContributionManagementInput('REISSUE_CONTRIBUTION', recoveryBody),
  };
  const input = { ...command, operationId: recoveryId, hash: fundCommandHash(command) };
  const guard = await tripClient.call(
    'BeginFinanceOperation',
    {
      operation_id: recoveryId,
      trip_id: tripId,
      actor: { actor_user_id: binh.id },
      command: input.scope,
      request_hash: input.hash,
    },
    randomUUID(),
    Date.now() + 5000,
  );
  assert.equal((await repo.execute(input, guard, randomUUID())).status, 'COMMITTED');
  await query('trip', 'UPDATE trip_operations SET next_retry_at=now() WHERE operation_id=$1', [
    recoveryId,
  ]);
  await waitFor(async () => {
    const r = await request(`/api/v1/operations/${recoveryId}`, 'GET', undefined, bearer(binh));
    return r.status === 200 && r.body.data.state === 'SUCCEEDED';
  });
  const recovered = ok(
    await mutate(`/api/v1/contributions/${second.id}/reissue`, recoveryBody, binh, recoveryId),
    201,
  );
  assert.equal(recovered.replaces_contribution_id, second.id);
  assert.equal(
    (
      await query('finance', 'SELECT count(*)::int n FROM contributions WHERE request_id=$1', [
        second.request_id,
      ])
    )[0].n,
    2,
  );
  pass('A reissue committed before Trip completion is recovered without a second replacement');
  const [parent] = await query('finance', 'SELECT version FROM contribution_requests WHERE id=$1', [
    second.request_id,
  ]);
  ok(
    await mutate(
      `/api/v1/funds/${fundId}/contribution-requests/${second.request_id}`,
      {
        due_at: '2099-10-21T00:00:00Z',
        expected_version: parent.version,
        expected_finance_version: await version(),
      },
      binh,
      randomUUID(),
      'PATCH',
    ),
  );
  pass('The deadline can still move after a reissue');
  ok(await act(recovered, 'waive', binh, { reason: 'Không cần nữa' }));
  assert.deepEqual(
    (await readiness()).blockers.map((b) => b.kind),
    ['BALANCE_NOT_ZERO'],
  );
  assert.deepEqual(
    (await fund(an)).my_contributions,
    totals(sum('0', 0), sum('0', 0), sum('500000', 1)),
  );
  assert.equal((await fund()).current_balance, '1000000');
  for (const user of [minh, an]) {
    let refund = ok(
      await mutate(`/api/v1/funds/${fundId}/refunds`, {
        member_user_id: user.id,
        amount: '500000',
        reason: 'Trả lại phần dư',
        expected_finance_version: await version(),
      }),
      201,
    );
    for (const [name, actor] of [
      ['report-paid', binh],
      ['confirm-received', user],
    ])
      refund = ok(
        await mutate(
          `/api/v1/refunds/${refund.id}/${name}`,
          { expected_version: refund.version, expected_finance_version: refund.finance_version },
          actor,
        ),
      );
  }
  assert.deepEqual((await readiness()).blockers, []);
  ok(
    await mutate(`/api/v1/funds/${fundId}/closures`, {
      expected_finance_version: await version(),
    }),
    201,
  );
  pass('Every contribution of both requests is settled and the closure check opens again');
}

/**
 * The Fund goes from Lan to Minh and back to Lan. Bình is only the Owner, An is the member who pays.
 * An's first code must never work again just because Lan holds the Fund a second time.
 */
async function runFundReturnsToSameHolder(h, helpers, mutate) {
  const { request, query, bearer, waitFor, pass } = h;
  const { newTrip, write, enableBody, tripClient } = helpers;
  const { owner: binh, holder: lan, member: minh, outsider: an } = h.actors;
  const tripId = await newTrip();
  for (const user of [minh, an])
    await query(
      'trip',
      "INSERT INTO trip_members(trip_id,user_id,role,joined_at) VALUES($1,$2,'MEMBER',now())",
      [tripId, user.id],
    );
  const enabled = await write(`/api/v1/trips/${tripId}/fund`, enableBody());
  assert.equal(enabled.status, 201);
  const fundId = enabled.body.data.id,
    base = `/api/v1/funds/${fundId}`;
  const ok = (result, status = 200) => {
    assert.equal(result.status, status, JSON.stringify(result.body));
    return result.body.data;
  };
  const reason = (result) => {
    assert.equal(result.status, 409, JSON.stringify(result.body));
    assert.equal(result.body.error.code, 'STATE_CONFLICT');
    return result.body.error.details?.reason;
  };
  const get = async (path, user = binh) => ok(await request(path, 'GET', undefined, bearer(user)));
  const fund = (user) => get(`/api/v1/trips/${tripId}/fund`, user);
  const version = async () => (await fund()).finance_version;
  const find = async (id, user = an) =>
    (await get(`${base}/contributions?limit=50`, user)).items.find((item) => item.id === id);
  const act = async (id, name, user, extra = {}, key = randomUUID()) =>
    mutate(
      `/api/v1/contributions/${id}/${name}`,
      {
        expected_version: (await find(id, user)).version,
        expected_finance_version: await version(),
        ...extra,
      },
      user,
      key,
    );
  const confirmDestination = async (id) => {
    const [row] = await query('finance', 'SELECT version FROM payment_destinations WHERE id=$1', [
      id,
    ]);
    ok(
      await mutate(
        `${base}/destinations/${id}/confirm`,
        { expected_version: row.version, expected_finance_version: await version() },
        lan,
      ),
    );
  };
  const [{ id: destinationId }] = await query(
    'finance',
    'SELECT id FROM payment_destinations WHERE fund_id=$1 AND active AND is_default',
    [fundId],
  );
  await confirmDestination(destinationId);
  const collect = async (title, amount, destination = destinationId) =>
    mutate(`${base}/contribution-requests`, {
      title,
      contributions: [{ member_user_id: an.id, amount, destination_id: destination }],
      expected_finance_version: await version(),
    });
  const issue = async (title, amount) => ok(await collect(title, amount), 201).contributions[0].id;
  const ledger = async () =>
    (
      await query(
        'finance',
        'SELECT count(*)::int n,COALESCE(sum(amount),0)::text total FROM fund_transactions WHERE fund_id=$1',
        [fundId],
      )
    )[0];

  const deposit = await issue('Đợt 1', '300000');
  ok(await act(deposit, 'report-transfer', an));
  ok(await act(deposit, 'confirm-received', lan));
  const reported = await issue('Đợt 2', '500000');
  const stale = await issue('Đợt 3', '200000');
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } })
    .png()
    .toBuffer();
  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), 'bill.png');
  const uploaded = await fetch(`${h.gatewayUrl}${base}/receipts`, {
    method: 'POST',
    headers: bearer(an),
    body: form,
  });
  assert.equal(uploaded.status, 201);
  const evidenceKey = (await uploaded.json()).data.object_key;
  const evidence = async (user, id = reported) => {
    const r = await fetch(`${h.gatewayUrl}/api/v1/contributions/${id}/evidence`, {
      headers: bearer(user),
    });
    const content = Buffer.from(await r.arrayBuffer());
    if (r.status === 200) {
      assert.deepEqual(content, png);
      assert.equal(r.headers.get('content-type'), 'image/png');
      assert.equal(r.headers.get('cache-control'), 'private, no-store');
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    }
    return r.status;
  };
  assert.equal((await find(reported)).transfer_evidence_available, false);
  assert.equal(await evidence(an), 404);
  const withEvidence = ok(
    await act(reported, 'report-transfer', an, { evidence_object_key: evidenceKey }),
  );
  assert.equal(withEvidence.transfer_evidence_available, true);
  assert.equal((await find(reported, minh)).transfer_evidence_available, true);
  assert.equal(JSON.stringify(await find(reported)).includes(evidenceKey), false);
  assert.deepEqual(
    [await evidence(an), await evidence(lan), await evidence(minh), await evidence(binh)],
    [200, 200, 404, 404],
  );
  pass('Transfer evidence opens for the paying member and the current Holder only');

  let refund = ok(
    await mutate(`${base}/refunds`, {
      member_user_id: an.id,
      amount: '100000',
      reason: 'Đóng dư',
      expected_finance_version: await version(),
    }),
    201,
  );
  refund = ok(
    await mutate(
      `/api/v1/refunds/${refund.id}/report-paid`,
      { expected_version: refund.version, expected_finance_version: refund.finance_version },
      lan,
    ),
  );
  assert.equal(refund.status, 'HOLDER_REPORTED');

  let handover;
  const nominate = async (user) => {
    handover = ok(
      await mutate(`${base}/holder-handovers`, {
        new_holder_user_id: user.id,
        expected_finance_version: await version(),
      }),
      201,
    );
  };
  const step = async (name, user, extra = {}, key = randomUUID()) =>
    mutate(
      `/api/v1/holder-handovers/${handover.id}/${name}`,
      {
        expected_version: handover.version,
        expected_finance_version: handover.finance_version,
        ...(name === 'confirm'
          ? { expected_snapshot_finance_version: handover.snapshot_finance_version }
          : {}),
        ...extra,
      },
      user,
      key,
    );
  const go = async (...args) => {
    handover = ok(await step(...args));
  };
  const canCreate = async () => (await fund(binh)).viewer.can_create_contribution_request;
  await nominate(minh);
  assert.equal(handover.confirmation_outstanding, false);
  assert.equal(await canCreate(), true);
  await go('accept', minh);
  const { snapshot } = handover;
  assert.deepEqual(
    {
      current_balance: snapshot.current_balance,
      reserved_refund: snapshot.reserved_refund,
      available_balance: snapshot.available_balance,
      cash_to_hand_over: snapshot.cash_to_hand_over,
      reported_refund_amount: snapshot.reported_refund_amount,
      reported_contribution_amount: snapshot.reported_contribution_amount,
    },
    {
      current_balance: '300000',
      reserved_refund: '100000',
      available_balance: '200000',
      cash_to_hand_over: '200000',
      reported_refund_amount: '100000',
      reported_contribution_amount: '500000',
    },
  );
  pass('Snapshot separates cash to hand over from paid refunds and reported transfers');
  assert.equal(await canCreate(), false);
  assert.equal(reason(await collect('Bị chặn', '1000')), 'HANDOVER_IN_PROGRESS');
  await go('cancel', minh, { reason: 'Tôi không nhận quỹ' });
  const cancelledEntry = (await get(`${base}/history?limit=20`, an)).items.find(
    (item) => item.action === 'CANCEL_HOLDER_HANDOVER',
  );
  assert.equal(cancelledEntry.reason, 'Tôi không nhận quỹ');
  assert.equal(cancelledEntry.actor_user_id, minh.id);
  assert.equal(await canCreate(), true);
  const waived = await issue('Sau khi huỷ', '1000');
  ok(await act(waived, 'waive', binh, { reason: 'Chỉ để kiểm tra' }));
  pass('Contribution requests wait while a handover is ACCEPTED and continue after a cancel');

  await nominate(minh);
  await go('accept', minh);
  const untouched = { ledger: await ledger(), fund: await fund() };
  assert.equal(reason(await step('dispute', minh, { reason: 'Chưa ai xác nhận' })), undefined);
  await go('confirm', lan);
  assert.equal(handover.confirmation_outstanding, true);
  const cancelRefused = async () => {
    for (const user of [binh, lan, minh])
      assert.equal(reason(await step('cancel', user, { reason: 'Thôi' })), 'HANDOVER_CONFIRMED');
  };
  await cancelRefused();
  ok(
    await mutate(
      `${base}/notes`,
      { description: 'Ghi chú làm ảnh chụp cũ đi', expected_finance_version: await version() },
      an,
    ),
    201,
  );
  handover = await get(`/api/v1/holder-handovers/${handover.id}`, an);
  assert.equal(handover.snapshot_stale, true);
  assert.equal(handover.old_holder_confirmed_at, null);
  assert.equal(handover.confirmation_outstanding, true);
  await cancelRefused();
  await go('refresh-snapshot', binh);
  assert.equal(handover.old_holder_confirmed_at, null);
  assert.equal(handover.confirmation_outstanding, true);
  assert.equal(
    (await get(`${base}/holder-handovers`)).items.find((item) => item.id === handover.id)
      .confirmation_outstanding,
    true,
  );
  await cancelRefused();
  pass('Nobody can cancel after a confirmation, even once the snapshot is stale or refreshed');

  for (const user of [binh, an])
    assert.equal((await step('dispute', user, { reason: 'Không phải bên nào' })).status, 403);
  const disputeKey = randomUUID(),
    before = handover;
  const dispute = async (text) => {
    handover = before;
    return step('dispute', minh, { reason: text }, disputeKey);
  };
  const disputed = ok(await dispute('Tôi chưa nhận được tiền'));
  assert.deepEqual(ok(await dispute('Tôi chưa nhận được tiền')), disputed);
  assert.equal((await dispute('Nội dung khác')).status, 409);
  handover = disputed;
  assert.equal(handover.status, 'ACCEPTED');
  assert.equal(handover.version, before.version + 1);
  assert.equal(handover.finance_version, before.finance_version);
  assert.equal(handover.confirmation_outstanding, false);
  assert.deepEqual(await ledger(), untouched.ledger);
  const now = await fund();
  assert.equal(now.holder_user_id, untouched.fund.holder_user_id);
  assert.equal(now.current_balance, untouched.fund.current_balance);
  assert.equal(
    (await get(`${base}/history?limit=20`, an)).items.find(
      (item) => item.action === 'DISPUTE_HOLDER_HANDOVER',
    ).reason,
    'Tôi chưa nhận được tiền',
  );
  await go('confirm', minh);
  await go('dispute', lan, { reason: 'Tôi chưa giao tiền' });
  pass('Either party withdraws a wrong confirmation once, without touching money or the Holder');

  const race = await Promise.all([
    step('cancel', binh, { reason: 'Huỷ cùng lúc' }),
    step('confirm', lan),
  ]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409], JSON.stringify(race));
  handover = race.find((r) => r.status === 200).body.data;
  if (handover.status === 'CANCELLED') {
    await nominate(minh);
    await go('accept', minh);
    await go('confirm', lan);
  } else await cancelRefused();
  pass('Cancel and confirm at the same moment leave exactly one winner');
  await go('confirm', minh);
  assert.equal(handover.status, 'COMPLETED');
  assert.equal(handover.confirmation_outstanding, false);
  assert.deepEqual(
    [await evidence(an), await evidence(minh), await evidence(lan), await evidence(binh)],
    [200, 200, 404, 404],
  );
  pass('Transfer evidence moves to the new Holder; the former Holder loses it');

  await nominate(lan);
  await go('accept', lan);
  await go('confirm', minh);
  await go('confirm', lan);
  assert.equal(handover.status, 'COMPLETED');
  assert.equal((await fund()).holder_user_id, lan.id);
  const oldCode = await find(stale);
  assert.equal(oldCode.recipient_holder_user_id, lan.id);
  assert.equal(oldCode.previous_holder_confirmation_required, false);
  assert.equal(oldCode.instruction_valid, false);
  assert.equal(oldCode.instruction_invalid_reason, 'DESTINATION_HOLDER_CHANGED');
  const vietqr = (id) =>
    request(`/api/v1/contributions/${id}/vietqr`, 'GET', undefined, bearer(an));
  assert.equal(reason(await vietqr(stale)), 'DESTINATION_HOLDER_CHANGED');
  const turn = (await get(`${base}/closure-readiness`)).blockers
    .flatMap((blocker) => blocker.items ?? [])
    .find((item) => item.id === stale);
  assert.equal(turn.required_role, 'OWNER');
  assert.equal(turn.required_user_id, binh.id);
  const added = ok(
    await mutate(`${base}/destinations`, {
      destination_type: 'VIETQR',
      bank_code: 'VCB',
      account_number: '0001112223',
      account_name: 'TEST LAN HOLDER',
      is_default: true,
      active: true,
      expected_finance_version: await version(),
    }),
    201,
  );
  await confirmDestination(added.id);
  assert.equal(reason(await vietqr(stale)), 'DESTINATION_HOLDER_CHANGED');
  assert((await find(stale, binh)).available_actions.includes('REISSUE'));
  const fresh = ok(await act(stale, 'reissue', binh, { reason: 'Quỹ đã đổi người giữ' }), 201);
  assert.equal(fresh.instruction_valid, true);
  assert.equal(fresh.transfer_evidence_available, false);
  assert.equal(ok(await vietqr(fresh.id)).account_number, '0001112223');
  const beforePaid = await ledger();
  ok(await act(fresh.id, 'report-transfer', an));
  const paidKey = randomUUID(),
    paidBody = {
      expected_version: (await find(fresh.id)).version,
      expected_finance_version: await version(),
    };
  for (let i = 0; i < 2; i++)
    ok(await mutate(`/api/v1/contributions/${fresh.id}/confirm-received`, paidBody, lan, paidKey));
  assert.deepEqual(await ledger(), {
    n: beforePaid.n + 1,
    total: (BigInt(beforePaid.total) + 200000n).toString(),
  });
  assert.equal((await act(stale, 'report-transfer', an)).status, 409);
  pass('A code from before the Fund came back stays refused; its reissue is paid exactly once');

  const stuck = randomUUID();
  await tripClient.call(
    'BeginFinanceOperation',
    {
      operation_id: stuck,
      trip_id: tripId,
      actor: { actor_user_id: binh.id },
      command: 'UPDATE_FUND_BUDGET',
      request_hash: 'a'.repeat(64),
    },
    randomUUID(),
    Date.now() + 5000,
  );
  assert.equal(reason(await collect('Đang bận', '1000')), 'OPERATION_IN_PROGRESS');
  await query(
    'trip',
    "UPDATE trip_operations SET state='NEEDS_REVIEW',next_retry_at=NULL WHERE operation_id=$1",
    [stuck],
  );
  assert.equal(reason(await collect('Chờ quản trị', '1000')), 'OPERATION_NEEDS_REVIEW');
  await query(
    'trip',
    "UPDATE trip_operations SET state='PENDING_RECOVERY',next_retry_at=now() WHERE operation_id=$1",
    [stuck],
  );
  await waitFor(async () => {
    const [row] = await query('trip', 'SELECT state FROM trip_operations WHERE operation_id=$1', [
      stuck,
    ]);
    return row.state === 'FAILED';
  });
  // The first account was switched off by the handover; only the one Lan confirmed again is usable.
  ok(await collect('Hết bận', '1000', added.id), 201);
  pass('A held Trip guard says whether to wait or to ask the operator');
}

/**
 * Lan told the Fund she refunded An, handed over the rest to Minh, and An never got the money. It
 * goes back into the Fund only once Minh has it. A reversal nobody agrees on must not block the Fund.
 */
async function runRefundKeptByFormerHolder(h, helpers, mutate) {
  const { request, query, bearer, pass } = h;
  const { newTrip, write, enableBody } = helpers;
  const { owner: binh, holder: lan, member: minh, outsider: an } = h.actors;
  const tripId = await newTrip();
  for (const user of [minh, an])
    await query(
      'trip',
      "INSERT INTO trip_members(trip_id,user_id,role,joined_at) VALUES($1,$2,'MEMBER',now())",
      [tripId, user.id],
    );
  const enabled = await write(`/api/v1/trips/${tripId}/fund`, enableBody());
  assert.equal(enabled.status, 201);
  const fundId = enabled.body.data.id,
    base = `/api/v1/funds/${fundId}`;
  const ok = (result, status = 200) => {
    assert.equal(result.status, status, JSON.stringify(result.body));
    return result.body.data;
  };
  const get = async (path, user = binh) => ok(await request(path, 'GET', undefined, bearer(user)));
  const fund = () => get(`/api/v1/trips/${tripId}/fund`);
  const version = async () => (await fund()).finance_version;
  const send = async (path, row, user, extra = {}, key = randomUUID()) =>
    mutate(
      path,
      { expected_version: row.version, expected_finance_version: await version(), ...extra },
      user,
      key,
    );
  const handOver = async (from, to, cash) => {
    let row = ok(
      await mutate(`${base}/holder-handovers`, {
        new_holder_user_id: to.id,
        expected_finance_version: await version(),
      }),
      201,
    );
    row = ok(await send(`/api/v1/holder-handovers/${row.id}/accept`, row, to));
    assert.equal(row.snapshot.cash_to_hand_over, cash);
    for (const user of [from, to])
      row = ok(
        await send(`/api/v1/holder-handovers/${row.id}/confirm`, row, user, {
          expected_snapshot_finance_version: row.snapshot_finance_version,
        }),
      );
    assert.equal(row.status, 'COMPLETED');
  };
  const refund = async (id, user = binh) =>
    (await get(`${base}/refunds?limit=50`, user)).items.find((item) => item.id === id);
  const act = async (id, name, user, extra, key) =>
    send(`/api/v1/refunds/${id}/${name}`, await refund(id), user, extra, key);
  const create = async (amount) =>
    ok(
      await mutate(`${base}/refunds`, {
        member_user_id: an.id,
        amount,
        reason: 'Trả dư',
        expected_finance_version: await version(),
      }),
      201,
    ).id;

  const [destination] = await query(
    'finance',
    'SELECT id,version FROM payment_destinations WHERE fund_id=$1',
    [fundId],
  );
  ok(await send(`${base}/destinations/${destination.id}/confirm`, destination, lan));
  let paid = ok(
    await mutate(`${base}/contribution-requests`, {
      title: 'Đợt 1',
      contributions: [
        { member_user_id: binh.id, amount: '1000000', destination_id: destination.id },
      ],
      expected_finance_version: await version(),
    }),
    201,
  ).contributions[0];
  paid = ok(await send(`/api/v1/contributions/${paid.id}/report-transfer`, paid, binh));
  ok(await send(`/api/v1/contributions/${paid.id}/confirm-received`, paid, lan));

  const kept = await create('200000');
  ok(await act(kept, 'report-paid', lan));
  await handOver(lan, minh, '800000');
  ok(await act(kept, 'confirm-nonreceipt', an, { reason: 'Chưa nhận được' }));
  assert.equal((await refund(kept, minh)).previous_holder_confirmation_required, true);
  assert((await refund(kept, minh)).available_actions.includes('CANCEL'));
  assert.equal((await refund(kept, binh)).available_actions.includes('CANCEL'), false);
  const why = async (user, extra) => {
    const result = await act(kept, 'cancel', user, { reason: 'Lan chưa trả', ...extra });
    assert.equal(result.status, 409, JSON.stringify(result.body));
    return result.body.error.details?.reason;
  };
  assert.equal(await why(binh, {}), 'PREVIOUS_HOLDER_CONFIRMATION_REQUIRED');
  assert.equal(await why(minh, {}), 'PREVIOUS_HOLDER_CONFIRMATION_REQUIRED');
  assert.equal((await fund()).available_balance, '800000');
  // Minh never had those 200,000, so handing the Fund on does not ask him for them.
  await handOver(minh, binh, '800000');
  await handOver(binh, minh, '800000');
  const cancelKey = randomUUID(),
    before = await refund(kept),
    body = {
      reason: 'Lan đã đưa lại',
      previous_holder_transfer_confirmed: true,
      expected_version: before.version,
      expected_finance_version: await version(),
    };
  for (let i = 0; i < 2; i++)
    assert.equal(
      ok(await mutate(`/api/v1/refunds/${kept}/cancel`, body, minh, cancelKey)).status,
      'CANCELLED',
    );
  assert.equal((await fund()).available_balance, '1000000');
  const [audit] = await query(
    'finance',
    "SELECT details FROM finance_audit_logs WHERE entity_id=$1 AND action='CANCEL_REFUND'",
    [kept],
  );
  assert.equal(audit.details.previous_holder_user_id, lan.id);
  assert.equal(audit.details.current_holder_user_id, minh.id);
  pass('Money a former Holder never refunded returns only when the current Holder has it');

  const right = await create('100000');
  ok(await act(right, 'report-paid', minh));
  ok(await act(right, 'confirm-received', an));
  const settled = await fund();
  for (const [user, consent] of [
    [an, false],
    [minh, true],
  ]) {
    ok(await act(right, 'request-reversal', minh, { reason: 'Nhầm' }));
    if (consent) ok(await act(right, 'consent-reversal', an));
    assert.equal((await act(right, 'cancel-reversal', binh, { reason: 'Không' })).status, 403);
    const stopped = ok(await act(right, 'cancel-reversal', user, { reason: 'Khoản hoàn đúng' }));
    assert.equal(stopped.status, 'CONFIRMED');
    assert.equal(stopped.reversal_requested_at, null);
    assert.equal(stopped.reversal_consented_at, null);
  }
  assert.equal((await act(right, 'cancel-reversal', an, { reason: 'Lần nữa' })).status, 409);
  assert.equal((await fund()).current_balance, settled.current_balance);
  assert.deepEqual(
    (await get(`${base}/closure-readiness`)).blockers.map((blocker) => blocker.kind),
    ['BALANCE_NOT_ZERO'],
  );
  pass('A reversal can be refused or withdrawn and no longer keeps the Fund from closing');
}
