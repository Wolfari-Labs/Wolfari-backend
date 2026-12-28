import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Runs inside trip:test's isolated PostgreSQL/Gateway harness, never a developer database. */
export async function runWorkspaceScenarios({
  request,
  query,
  bearer,
  tripBody,
  pass,
  users: { owner, member, outsider },
}) {
  const ok = (result, status) => {
    assert.equal(result.status, status, JSON.stringify(result.body));
    return result.body.data;
  };
  const get = async (path, user, status = 200) =>
    ok(await request(path, 'GET', undefined, bearer(user)), status);
  const put = (path, user, body) => request(path, 'PUT', body, bearer(user));

  // T2: names typed while creating the Trip survive on the server, for their author only.
  const names = ['Bà Nà', 'Chợ Hàn'];
  const input = { ...tripBody('Shared workspace'), pending_destinations: names };
  const trip = ok(await request('/api/v1/trips', 'POST', input, bearer(owner)), 201);
  ok(await request('/api/v1/trips', 'POST', input, bearer(owner)), 201);
  const root = `/api/v1/trips/${trip.id}`;
  const draft = `${root}/destination-draft`;
  await query(
    'trip',
    "INSERT INTO trip_members(trip_id,user_id,role,joined_at) VALUES($1,$2,'MEMBER',now())",
    [trip.id, member.id],
  );
  const first = await get(draft, owner);
  assert.deepEqual([first.names, first.version], [names, 1]);
  assert.deepEqual(await get(draft, member), { names: [], version: 0, updated_at: null });
  await get(draft, outsider, 404);
  ok(await put(draft, member, { names: ['Huế'], expected_version: 0 }), 403);
  ok(await put(draft, outsider, { names: ['Huế'], expected_version: 0 }), 404);
  const both = await Promise.all([
    put(draft, owner, { names: ['Hội An'], expected_version: 1 }),
    put(draft, owner, { names: ['Huế'], expected_version: 1 }),
  ]);
  assert.deepEqual(both.map((result) => result.status).sort(), [200, 409]);
  const lost = both.find((result) => result.status === 409);
  assert.equal(lost.body.error.code, 'VERSION_CONFLICT');
  assert.equal(lost.body.error.details.current_version, 2);
  const plan = await get(`${root}/plan`, owner);
  assert.deepEqual([plan.selected_locations, plan.plan_version], [[], trip.plan_version]);
  ok(await put(draft, owner, { names: [], expected_version: 2 }), 200);
  assert.equal((await get(draft, owner)).version, 3);
  pass('T2 destination draft: created with the Trip, private, versioned and outside the Plan');

  // H4 + H3
  let version = plan.plan_version;
  const write = async (method, suffix, body, user = owner, key = randomUUID()) => {
    const result = await request(
      `${root}/${suffix}`,
      method,
      { expected_plan_version: version, ...body },
      { ...bearer(user), 'idempotency-key': key },
    );
    if (result.status < 300) version = result.body.data.plan_version;
    return result;
  };
  const carrier = (
    await query('trip', 'SELECT id FROM trip_members WHERE trip_id=$1 AND user_id=$2', [
      trip.id,
      member.id,
    ])
  )[0].id;
  const items = Array.from({ length: 50 }, (_, index) => ({ name: `Món ${index}`, quantity: '2' }));
  items[1] = { ...items[1], assigned_member_id: carrier, due_at: '2030-01-01T00:00:00Z' };
  const bad = structuredClone(items);
  bad[7].quantity = '0';
  const rejected = await write('POST', 'packing-items/batch', { items: bad });
  ok(rejected, 400);
  assert.deepEqual(rejected.body.error.details, {
    reason: 'PACKING_ITEM_INVALID',
    item_index: 7,
    field: 'quantity',
  });
  bad[7] = { name: 'Lều', assigned_member_id: randomUUID() };
  assert.deepEqual(
    (await write('POST', 'packing-items/batch', { items: bad })).body.error.details,
    { reason: 'PACKING_ITEM_INVALID', item_index: 7, field: 'assigned_member_id' },
  );
  assert.equal((await get(`${root}/plan`, owner)).packing_items.length, 0);
  ok(await write('POST', 'packing-items/batch', { items }, member), 403);
  const key = randomUUID(),
    before = version;
  const batch = ok(await write('POST', 'packing-items/batch', { items }, owner, key), 201);
  assert.equal(batch.plan_version, before + 1);
  assert.deepEqual(
    ok(
      await write(
        'POST',
        'packing-items/batch',
        { items, expected_plan_version: before },
        owner,
        key,
      ),
      201,
    ),
    batch,
  );
  const listed = (await get(`${root}/plan`, member)).packing_items;
  assert.deepEqual(
    listed.map((item) => item.name),
    items.map((item) => item.name),
  );
  assert.equal(listed[1].due_at, '2030-01-01T00:00:00.000Z');
  assert.deepEqual(
    await query(
      'trip',
      `SELECT jsonb_array_length(payload->'changed_entities') AS n FROM outbox_events
       WHERE trip_id=$1 AND event_type='PlanUpdated'`,
      [trip.id],
    ),
    [{ n: 50 }],
  );
  pass('H4 packing batch: 50 items in order, all or nothing, one version/event, replay-safe');

  const [shared, carried] = listed;
  const tick = (item, status, user) =>
    write('PATCH', `packing-items/${item.id}/completion`, { status }, user);
  assert.equal(shared.can_change_completion, true);
  ok(await tick(carried, 'COMPLETED', member), 200);
  // Same right both ways: the Owner may take back a tick the carrier made, and so may the carrier.
  ok(await tick(carried, 'TODO', owner), 200);
  ok(await tick(carried, 'COMPLETED', owner), 200);
  ok(await tick(carried, 'TODO', member), 200);
  ok(await tick(carried, 'COMPLETED', member), 200);
  const edit = async (fields) =>
    ok(await write('PATCH', `packing-items/${carried.id}`, fields), 200);
  assert.deepEqual(
    (({ status, reopened }) => ({ status, reopened }))(
      await edit({ name: 'Nước', note: 'chai', quantity: '1' }),
    ),
    { status: 'COMPLETED', reopened: false },
  );
  const more = await edit({ quantity: '3' });
  assert.deepEqual(
    [more.status, more.reopened, more.completed_by_user_id, more.completed_at],
    ['TODO', true, null, null],
  );
  ok(await tick(carried, 'COMPLETED', member), 200);
  const ownerMembership = trip.current_membership.id;
  assert.equal((await edit({ assigned_member_id: ownerMembership })).reopened, true);
  const audit = (
    await query(
      'trip',
      `SELECT details FROM trip_audit_logs WHERE trip_id=$1 AND action='UPDATE_PACKING_ITEM'
       ORDER BY to_version DESC LIMIT 1`,
      [trip.id],
    )
  )[0].details;
  assert.deepEqual(audit.changed_fields, ['assigned_member_id', 'status']);
  assert.equal(audit.reopened.completed_by_user_id, member.id);
  // The flag a member reads and the answer they get from the command agree.
  const seen = (await get(`${root}/plan`, member)).packing_items.find(
    ({ id }) => id === carried.id,
  );
  assert.equal(seen.can_change_completion, false);
  ok(await tick(carried, 'COMPLETED', member), 403);
  pass('H3 finished packing reopens on more quantity or a new carrier; one rule for tick/untick');

  // One editor action creates a separate packing row per active carrier.
  const splitPath = `packing-items/${carried.id}`;
  const splitKey = randomUUID();
  const split = { assigned_member_id: ownerMembership, additional_member_ids: [carrier] };
  ok(await write('PATCH', splitPath, split, member), 403);
  for (const ids of [[], [carrier, carrier], [ownerMembership], [randomUUID()]]) {
    ok(await write('PATCH', splitPath, { ...split, additional_member_ids: ids }), 400);
  }
  assert.equal((await get(`${root}/plan`, owner)).packing_items.length, 50);
  const splitVersion = version;
  ok(await write('PATCH', splitPath, split, owner, splitKey), 200);
  ok(await write('PATCH', splitPath, { ...split, expected_plan_version: splitVersion }, owner, splitKey), 200);
  assert.equal(version, splitVersion + 1);
  const pair = (await get(`${root}/plan`, member)).packing_items.filter((row) => row.name === 'Nước');
  assert.equal(pair.length, 2);
  const copy = pair.find((row) => row.assigned_member_id === carrier);
  assert.deepEqual([copy.status, copy.note, copy.due_at, copy.quantity], ['TODO', 'chai', listed[1].due_at, more.quantity]);
  ok(await tick(copy, 'COMPLETED', member), 200);
  assert.equal((await get(`${root}/plan`, owner)).packing_items.find((row) => row.id === carried.id).status, 'TODO');
  const created = ok(await write('POST', 'packing-items', { name: 'Mũ nhóm', ...split }), 201);
  assert.equal(created.assigned_member_id, ownerMembership);
  assert.equal((await get(`${root}/plan`, member)).packing_items.filter((row) => row.name === 'Mũ nhóm').length, 2);
  pass('Multi-carrier packing is atomic and replay-safe with independent completion');

  // N4
  const rights = async (user) => (await get(root, user)).permissions;
  assert.deepEqual(await rights(member), {
    can_read: true,
    can_update: false,
    can_invite: false,
    can_edit_plan: false,
  });
  await query('trip', "UPDATE trips SET plan_edit_policy='ALL_MEMBERS' WHERE id=$1", [trip.id]);
  const allowed = await rights(member);
  assert.deepEqual([allowed.can_edit_plan, allowed.can_invite], [true, false]);
  await query('trip', "UPDATE trips SET plan_edit_policy='OWNER_ONLY' WHERE id=$1", [trip.id]);
  pass('N4 plan editing and inviting are reported separately');

  // C1
  const recapPath = `${root}/recap`;
  await get(recapPath, outsider, 404);
  const place = ok(await write('POST', 'selected-locations', { name: 'Bà Nà' }), 201);
  ok(await write('POST', 'selected-locations', { name: 'Chợ Hàn' }), 201);
  const unconfirmed = await get(recapPath, member);
  assert.deepEqual(unconfirmed.activities, { planned: 0, confirmed: null });
  assert.deepEqual(unconfirmed.places, { planned: 2, confirmed: null, without_activity: 2 });
  assert.deepEqual(unconfirmed.packing, { planned: 53, confirmed: 1 });
  assert.deepEqual(unconfirmed.members, { current: 2, left: 0, total: 2 });
  const activity = ok(
    await write('POST', 'activities', {
      title: 'Cáp treo',
      activity_type: 'OTHER',
      selected_location_id: place.id,
      position: 0,
    }),
    201,
  );
  assert.deepEqual((await get(recapPath, member)).activities, { planned: 1, confirmed: 0 });
  ok(
    await write('PATCH', `activities/${activity.id}/completion`, { status: 'COMPLETED' }, member),
    200,
  );
  const recap = await get(recapPath, member);
  assert.deepEqual(recap.activities, { planned: 1, confirmed: 1 });
  assert.deepEqual(recap.places, { planned: 2, confirmed: 1, without_activity: 1 });
  pass('C1 recap separates "no data" from 0 and is closed to outsiders');

  // C2
  const pdf = await request(`${root}/plan.pdf`, 'GET', undefined, bearer(member));
  assert.equal(pdf.status, 200);
  const directory = await mkdtemp(join(tmpdir(), 'wolfari-plan-pdf-'));
  const file = join(directory, 'plan.pdf');
  await writeFile(file, pdf.body);
  const text = spawnSync('pdftotext', ['-enc', 'UTF-8', file, '-'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  await rm(directory, { recursive: true });
  if (text.status === 0) {
    assert.match(text.stdout, /Người mang · Trip Owner/);
    assert.match(text.stdout, /Người mang · Chưa phân công/);
    pass('C2 Plan PDF names the carrier found through Identity');
  } else console.log('SKIP C2 PDF text check: pdftotext is not installed');

  // K3
  const statsPath = '/api/v1/me/trip-stats';
  const base = await get(statsPath, outsider);
  await query(
    'trip',
    `WITH created AS (
       INSERT INTO trips(name,start_at,end_at,timezone,plan_edit_policy,created_by_user_id,archived_at)
       SELECT 'K3 '||n,
         CASE WHEN n<=21 THEN '2025-01-01T17:00:00Z'::timestamptz ELSE now()+interval '30 days' END,
         CASE WHEN n<=21 THEN '2025-01-04T17:00:00Z'::timestamptz ELSE now()+interval '33 days' END,
         'Asia/Ho_Chi_Minh','OWNER_ONLY',$1,CASE WHEN n=23 THEN now() END
       FROM generate_series(1,23) n RETURNING id)
     INSERT INTO trip_members(trip_id,user_id,role,joined_at)
     SELECT id,$1,'OWNER',now() FROM created`,
    [outsider.id],
  );
  try {
    const page = await get('/api/v1/trips', outsider);
    assert.equal(page.items.length, 20);
    const stats = await get(statsPath, outsider);
    assert.deepEqual(
      Object.fromEntries(Object.keys(stats).map((name) => [name, stats[name] - base[name]])),
      // 3 calendar days in Viet Nam each; the Trip archived before it began adds none.
      { total: 23, upcoming: 1, ongoing: 0, completed: 21, archived: 1, days_travelled: 63 },
    );
  } finally {
    await query('trip', "UPDATE trips SET deleted_at=now() WHERE name LIKE 'K3 %'");
  }
  assert.deepEqual(await get(statsPath, outsider), base);
  assert.equal((await request(statsPath)).status, 401);
  pass('K3 trip totals cover every Trip, beyond one page of the list');
}
