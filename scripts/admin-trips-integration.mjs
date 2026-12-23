import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const REASON = 'Người dùng nhờ kiểm tra lịch trình';
const ACCOUNT = '0011223344556';

/**
 * Admin console, phase 2, through the real Gateway, Identity, Trip, Finance and PostgreSQL.
 * `admin` and `member` are signed-in users { id, name, headers }; `query(service, sql, params)`.
 */
export async function runAdminTripTests({ request, query, admin, member, pass }) {
  const get = (path, headers = admin.headers) =>
    request(`/api/v1/admin/${path}`, 'GET', undefined, headers);
  const post = (path, body, headers = admin.headers) =>
    request(`/api/v1/admin/${path}`, 'POST', body, headers);
  const one = async (service, sql, params) => (await query(service, sql, params))[0];

  const createTrip = async (name, extra = '') => {
    const { id } = await one(
      'trip',
      `INSERT INTO trips(name,description,start_at,end_at,timezone,created_by_user_id${extra && ',' + extra})
       VALUES($1,'MO TA RIENG TU','2027-01-02T00:00:00Z','2027-01-05T00:00:00Z','Asia/Ho_Chi_Minh',$2${extra && ',now()'}) RETURNING id`,
      [name, member.id],
    );
    await query(
      'trip',
      "INSERT INTO trip_members(trip_id,user_id,role,joined_at) VALUES($1,$2,'OWNER',now())",
      [id, member.id],
    );
    return id;
  };
  const tag = randomUUID().slice(0, 8);
  const trip = await createTrip(`Đà Lạt <i>100%</i> ${tag}`);
  const archived = await createTrip(`Huế ${tag}`, 'archived_at');
  const deleted = await createTrip(`Cần Thơ ${tag}`, 'deleted_at');
  const guest = randomUUID();
  await query(
    'trip',
    "INSERT INTO trip_members(trip_id,user_id,role,joined_at) VALUES($1,$2,'MEMBER',now())",
    [trip, guest],
  );
  await query(
    'trip',
    `INSERT INTO activities(trip_id,title,description,position,created_by_user_id)
     VALUES($1,'Chợ đêm','GHI CHU RIENG TU',0,$2),($1,'Hồ Xuân Hương',NULL,1,$2)`,
    [trip, member.id],
  );
  const fund = await one(
    'finance',
    'INSERT INTO funds(trip_id,holder_user_id,budget_amount,current_balance) VALUES($1,$2,5000000,9007199254740993) RETURNING id',
    [trip, member.id],
  );
  await query(
    'finance',
    `INSERT INTO payment_destinations(fund_id,destination_type,bank_code,account_number,account_name)
     VALUES($1,'VIETQR','VCB',$2,'CHU TAI KHOAN')`,
    [fund.id, ACCOUNT],
  );
  const call = await one(
    'finance',
    "INSERT INTO contribution_requests(fund_id,title,created_by_user_id) VALUES($1,'Đợt 1',$2) RETURNING id",
    [fund.id, member.id],
  );
  const contribution = await one(
    'finance',
    `INSERT INTO contributions(request_id,fund_id,member_user_id,amount,status,destination_snapshot,destination_version)
     VALUES($1,$2,$3,9007199254740993,'CONFIRMED',$4,1) RETURNING id`,
    [call.id, fund.id, member.id, JSON.stringify({ account_number: ACCOUNT })],
  );
  await query(
    'finance',
    `INSERT INTO fund_transactions(fund_id,sequence,direction,transaction_type,amount,balance_after,contribution_id,actor_user_id,reason,business_key)
     VALUES($1,1,'IN','CONTRIBUTION',9007199254740993,9007199254740993,$2,$3,'LY DO RIENG TU',$4)`,
    [fund.id, contribution.id, member.id, `admin-test-${randomUUID()}`],
  );
  const audits = async () => ({
    trip: (
      await one(
        'trip',
        "SELECT count(*)::int AS n FROM trip_audit_logs WHERE trip_id=$1 AND action='ADMIN_SUPPORT_VIEWED'",
        [trip],
      )
    ).n,
    finance: (
      await one(
        'finance',
        "SELECT count(*)::int AS n FROM finance_audit_logs WHERE fund_id=$1 AND action='ADMIN_SUPPORT_VIEWED'",
        [fund.id],
      )
    ).n,
  });
  const support = (body, id = trip, headers) => post(`trips/${id}/support-view`, body, headers);

  for (const [headers, status] of [
    [{}, 401],
    [member.headers, 403],
  ]) {
    for (const path of ['trips', `trips/${trip}`, `users/${member.id}/impact`])
      assert.equal((await get(path, headers)).status, status, path);
    const denied = await support({ scope: 'FINANCE', reason: REASON }, trip, {
      ...headers,
      'x-admin-user-id': admin.id,
    });
    assert.equal(denied.status, status);
  }
  assert.deepEqual(await audits(), { trip: 0, finance: 0 });
  pass('AD-01/AD-02 trips, impact and support views need an ADMIN session');

  const find = async (search) => (await get(`trips?${search}`)).body.data.items;
  const [row] = await find(
    `q=${encodeURIComponent(`da lat <i>100% </i> ${tag}`.replace('% ', '%'))}`,
  );
  assert.deepEqual(
    [row.id, row.status, row.owner_user_id, row.owner_name, row.member_count],
    [trip, 'ACTIVE', member.id, member.name, 2],
  );
  assert.equal((await find(`q=${trip.toUpperCase()}`))[0].id, trip);
  for (const [status, id] of [
    ['ACTIVE', trip],
    ['ARCHIVED', archived],
    ['DELETED', deleted],
  ])
    assert.deepEqual(
      (await find(`q=${tag}&status=${status}`)).map((item) => item.id),
      [id],
    );
  const paged = [];
  let cursor;
  do {
    const page = (
      await get(`trips?member_user_id=${member.id}&limit=1${cursor ? `&cursor=${cursor}` : ''}`)
    ).body.data;
    paged.push(...page.items.map((item) => item.id));
    cursor = page.next_cursor;
  } while (cursor);
  assert.deepEqual([...paged].sort(), [trip, archived, deleted].sort());
  assert.equal((await find(`member_user_id=${guest}`)).length, 1);
  for (const bad of [
    'status=OPEN',
    'member_user_id=1',
    'limit=0',
    'cursor=x',
    'sort=name',
    'q=a&q=b',
  ])
    assert.equal((await get(`trips?${bad}`)).status, 400, bad);
  pass('trip search by name or id, status, member; pages without gaps; bad filters rejected');

  const detail = (await get(`trips/${trip}`)).body.data;
  assert.deepEqual(
    [
      detail.activity_count,
      detail.fund_status,
      detail.owner_name,
      detail.closing,
      detail.operation,
    ],
    [2, 'OPEN', member.name, false, null],
  );
  assert.equal((await get(`trips/${archived}`)).body.data.fund_status, 'NONE');
  assert.equal((await get(`trips/${randomUUID()}`)).status, 404);
  assert(!JSON.stringify(detail).match(/RIENG TU|Chợ đêm|9007199254740993/));
  assert.deepEqual(await audits(), { trip: 0, finance: 0 });
  pass('trip detail shows metadata only, without plan content or money');

  assert.deepEqual((await get(`users/${member.id}/impact`)).body.data, {
    owned_trips: 1,
    held_funds: 1,
  });
  assert.deepEqual((await get(`users/${guest}/impact`)).body.data, {
    owned_trips: 0,
    held_funds: 0,
  });
  pass('AD-09 impact counts open trips owned and open funds held');

  for (const body of [
    { scope: 'PLAN' },
    { scope: 'PLAN', reason: 'ngắn' },
    { scope: 'ALL', reason: REASON },
    { reason: REASON },
    { scope: 'FINANCE', reason: REASON, include: 'files' },
  ]) {
    const refused = await support(body);
    assert.equal(refused.status, 400);
    assert.equal(refused.body.data, undefined);
  }
  assert.equal((await support({ scope: 'PLAN', reason: REASON }, randomUUID())).status, 404);
  assert.equal((await support({ scope: 'FINANCE', reason: REASON }, archived)).status, 404);
  assert.deepEqual(await audits(), { trip: 0, finance: 0 });
  pass('AD-10 no valid reason and scope, no content and no audit row');

  const plan = (await support({ scope: 'PLAN', reason: REASON })).body.data;
  assert.equal(plan.scope, 'PLAN');
  assert.deepEqual(
    plan.activities.map((item) => item.title),
    ['Chợ đêm', 'Hồ Xuân Hương'],
  );
  assert.deepEqual(
    plan.members.map((item) => [item.user_id, item.role, item.name]),
    [
      [member.id, 'OWNER', member.name],
      [guest, 'MEMBER', null],
    ],
  );
  assert(!JSON.stringify(plan).includes('RIENG TU'));
  assert.deepEqual(await audits(), { trip: 1, finance: 0 });

  const money = (await support({ scope: 'FINANCE', reason: REASON })).body.data;
  assert.deepEqual(
    [money.fund.current_balance, money.fund.holder_name, money.transactions[0].amount],
    ['9007199254740993', member.name, '9007199254740993'],
  );
  assert.equal(money.destinations[0].account_masked, '••••4556');
  assert.deepEqual(money.contributions, [
    { status: 'CONFIRMED', count: 1, amount: '9007199254740993' },
  ]);
  assert(!JSON.stringify(money).match(/RIENG TU|CHU TAI KHOAN|0011223344556/));
  assert.deepEqual(await audits(), { trip: 1, finance: 1 });
  pass('AD-11 each support view answers one scope, masks accounts and leaves one audit row');

  for (const [service, table, scope] of [
    ['trip', 'trip_audit_logs', 'PLAN'],
    ['finance', 'finance_audit_logs', 'FINANCE'],
  ]) {
    await query(
      service,
      `ALTER TABLE ${table} ADD CONSTRAINT test_block CHECK (action<>'ADMIN_SUPPORT_VIEWED') NOT VALID`,
    );
    const failed = await support({ scope, reason: REASON });
    await query(service, `ALTER TABLE ${table} DROP CONSTRAINT test_block`);
    assert.equal(failed.status, 503);
    assert.equal(failed.body.data, undefined);
  }
  assert.deepEqual(await audits(), { trip: 1, finance: 1 });
  pass('a support view that cannot be logged returns nothing');

  for (const service of ['trip', 'finance']) {
    const [entry, ...rest] = (await get(`audit-logs?service=${service}&target_id=${trip}`)).body
      .data.items;
    assert.equal(rest.length, 0);
    assert.deepEqual(
      [entry.action, entry.actor.id, entry.actor.name, entry.reason, entry.target.id],
      ['ADMIN_SUPPORT_VIEWED', admin.id, admin.name, REASON, trip],
    );
    assert.match(entry.correlation_id, /^[0-9a-f-]{36}$/);
    const other = await get(`audit-logs?service=${service}&actor_user_id=${member.id}`);
    assert.equal(other.body.data.items.length, 0);
  }
  for (const bad of ['service=export', 'service=trip&service=finance', 'service=trip&action=X'])
    assert.equal((await get(`audit-logs?${bad}`)).status, 400, bad);
  assert.equal((await get('audit-logs?service=identity&limit=1')).status, 200);
  pass('support views are listed per service with operator, trip and reason');

  // AD-12: the role opens the console only; a trip the operator is not in stays closed.
  for (const [path, method, body] of [
    [`trips/${trip}`, 'GET'],
    [`trips/${trip}/fund`, 'GET'],
    [`trips/${trip}`, 'PATCH', { name: 'Đổi tên' }],
  ]) {
    const { status } = await request(`/api/v1/${path}`, method, body, {
      ...admin.headers,
      'idempotency-key': randomUUID(),
    });
    assert(status >= 400 && status < 500, `${method} ${path}: ${status}`);
  }
  assert.equal(
    (await one('trip', 'SELECT name FROM trips WHERE id=$1', [trip])).name,
    `Đà Lạt <i>100%</i> ${tag}`,
  );
  pass('AD-12 the ADMIN role gives no access to the trip itself');
  return { trip };
}
