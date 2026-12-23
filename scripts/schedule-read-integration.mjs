import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function runScheduleReadScenarios({
  request,
  query,
  owner,
  member,
  outsider,
  bearer,
  tripBody,
  pass,
}) {
  const status = (result, expected) => {
    assert.equal(result.status, expected, JSON.stringify(result.body));
    return result.body?.data;
  };
  const from = '2032-05-01T00:00:00+07:00';
  const to = '2032-05-04T00:00:00+07:00';
  const create = async (name, start_at = from, end_at = to) =>
    status(
      await request(
        '/api/v1/trips',
        'POST',
        {
          ...tripBody(name),
          start_at,
          end_at,
        },
        bearer(owner),
      ),
      201,
    );
  const trip = await create('Midnight schedule');
  const other = await create('Second schedule', '2032-05-02T10:00:00+07:00');
  const root = '/api/v1/trips/' + trip.id;
  const conflicts = root + '/plan/conflicts';
  const read = (path, user = owner) => request(path, 'GET', undefined, bearer(user));
  await query(
    'trip',
    "INSERT INTO trip_members(trip_id,user_id,role,joined_at) VALUES($1,$2,'MEMBER',now())",
    [trip.id, member.id],
  );
  status(await request(conflicts), 401);
  status(await read(conflicts, outsider), 404);
  status(await read(conflicts + '?unknown=1'), 400);
  status(await request(conflicts, 'POST', {}, bearer(owner)), 404);
  assert.deepEqual(status(await read(conflicts), 200), {
    plan_version: trip.plan_version,
    travel_checked: true,
    items: [],
    travel_coverage: {
      travel_mode: 'DRIVING',
      total_legs: 0,
      checked_legs: 0,
      unchecked_legs: 0,
      unchecked: [],
    },
  });
  for (const mode of ['MOTORBIKE', 'driving', ''])
    status(await read(conflicts + '?travel_mode=' + mode), 400);
  assert.equal(
    status(await read(conflicts + '?travel_mode=WALKING'), 200).travel_coverage.travel_mode,
    'WALKING',
  );
  let version = trip.plan_version;
  const ids = [];
  for (const [start, end] of [
    ['01T23:30', '02T00:30'],
    ['02T00:15', '02T01:00'],
    ['02T01:00', '02T02:00'],
    ['02T23:00', '03T00:00'],
  ]) {
    const created = status(
      await request(
        root + '/activities',
        'POST',
        {
          expected_plan_version: version,
          title: 'Stop ' + ids.length,
          activity_type: 'OTHER',
          position: ids.length,
          starts_at: '2032-05-' + start + ':00+07:00',
          ends_at: '2032-05-' + end + ':00+07:00',
        },
        { ...bearer(owner), 'idempotency-key': randomUUID() },
      ),
      201,
    );
    version = created.plan_version;
    ids.push(created.id);
  }
  const revisions = () =>
    query('trip', 'SELECT plan_version, export_revision FROM trips WHERE id=$1', [trip.id]);
  const before = await revisions();
  const result = status(await read(conflicts, member), 200);
  assert.equal(result.plan_version, version);
  // None of these stops has a place, so no transfer may be reported as checked.
  assert.equal(result.travel_checked, false);
  assert.deepEqual(result.travel_coverage, {
    travel_mode: 'DRIVING',
    total_legs: 2,
    checked_legs: 0,
    unchecked_legs: 2,
    unchecked: [
      {
        from_activity_id: ids[1],
        to_activity_id: ids[2],
        plan_date: '2032-05-02',
        gap_seconds: 0,
        reason: 'MISSING_LOCATION',
      },
      {
        from_activity_id: ids[2],
        to_activity_id: ids[3],
        plan_date: '2032-05-02',
        gap_seconds: 75_600,
        reason: 'MISSING_LOCATION',
      },
    ],
  });
  assert.deepEqual(result.items, [
    {
      kind: 'PAST_MIDNIGHT',
      plan_date: '2032-05-01',
      activity_ids: [ids[0]],
      overlap_seconds: null,
      gap_seconds: null,
      travel_seconds: null,
      planned_seconds: null,
    },
    {
      kind: 'OVERLAP',
      plan_date: '2032-05-02',
      activity_ids: ids.slice(0, 2),
      overlap_seconds: 900,
      gap_seconds: null,
      travel_seconds: null,
      planned_seconds: null,
    },
  ]);
  assert.deepEqual(await revisions(), before);
  pass(
    'Plan conflicts use local dates, include cross-midnight overlaps, exclude touching intervals, enforce membership and preserve revisions',
  );

  const [{ id: placeId }] = await query(
    'trip',
    `INSERT INTO selected_locations(trip_id,name,latitude,longitude,metadata,created_by_user_id)
     VALUES($1,'Mỹ Khê',16.0612,108.2465,'{"categories":["beach"]}',$2) RETURNING id`,
    [trip.id, owner.id],
  );
  await query('trip', 'UPDATE activities SET selected_location_id=$2 WHERE id=$1', [
    ids[1],
    placeId,
  ]);
  const plan = status(await read(root + '/plan', member), 200);
  assert.equal(plan.selected_locations[0].category, 'beach');
  const unknown = {
    source: null,
    selected_location_id: null,
    activity_id: null,
    arrival_location_id: null,
  };
  assert.deepEqual(plan.day_anchors, [
    { plan_date: '2032-05-01', ...unknown, missing_reason: 'LOCATION_MISSING' },
    {
      plan_date: '2032-05-02',
      ...unknown,
      source: 'ACTIVITY',
      selected_location_id: placeId,
      activity_id: ids[1],
      missing_reason: null,
    },
    { plan_date: '2032-05-03', ...unknown, missing_reason: 'NO_ACTIVITY' },
  ]);
  await query('trip', 'UPDATE activities SET selected_location_id=NULL WHERE id=$1', [ids[1]]);
  pass('Plan day anchors name a known place per day and stay empty when the place is unknown');

  const list = (params, user = owner) => read('/api/v1/trips?' + new URLSearchParams(params), user);
  const range = { overlaps_from: from, overlaps_to: to };
  const listed = async (params, user) => status(await list(params, user), 200);
  const filteredIds = async (params, user) =>
    (await listed(params, user)).items.map((item) => item.id);
  assert.deepEqual(await filteredIds(range, member), [trip.id]);
  assert.deepEqual(await filteredIds(range, outsider), []);
  assert.deepEqual(
    await filteredIds({ overlaps_from: '2032-04-30T00:00:00+07:00', overlaps_to: from }),
    [],
  );
  assert.deepEqual(
    await filteredIds({ overlaps_from: to, overlaps_to: '2032-05-05T00:00:00+07:00' }),
    [],
  );
  const first = await listed({ ...range, limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.next_cursor);
  const next = { ...range, cursor: first.next_cursor, limit: 1 };
  const second = await listed(next);
  assert.equal(second.next_cursor, null);
  assert.deepEqual([first.items[0].id, second.items[0].id].sort(), [trip.id, other.id].sort());
  status(await list(next, member), 400);
  status(await list({ ...next, lifecycle: 'ARCHIVED' }), 400);
  status(await list({ ...next, overlaps_from: '2032-05-01T00:00:01+07:00' }), 400);
  status(await list({ cursor: next.cursor }), 400);
  status(await list({ overlaps_from: from }), 400);
  status(await list({ overlaps_to: to }), 400);
  status(await list({ ...range, overlaps_to: from }), 400);
  status(await list({ ...range, overlaps_to: '2034-01-01T00:00:00Z' }), 400);
  status(await read('/api/v1/trips?' + new URLSearchParams(range) + '&overlaps_to=invalid'), 400);
  await query('trip', 'UPDATE trips SET archived_at=now() WHERE id=$1', [trip.id]);
  assert.deepEqual(await filteredIds(range), [other.id]);
  assert.deepEqual(await filteredIds({ ...range, lifecycle: 'ARCHIVED' }), [trip.id]);
  assert.deepEqual(status(await read(conflicts, member), 200), result);
  await query(
    'trip',
    "UPDATE trip_members SET left_at=now(),left_reason='TEST' WHERE trip_id=$1 AND user_id=$2",
    [trip.id, member.id],
  );
  status(await read(conflicts, member), 404);
  assert.deepEqual(await filteredIds({ ...range, lifecycle: 'ARCHIVED' }, member), []);
  pass(
    'Trip overlap filters enforce paired, half-open windows, scoped cursors and active membership, including archived trips',
  );
}
