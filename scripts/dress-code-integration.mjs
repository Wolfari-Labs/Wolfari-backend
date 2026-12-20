import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sharp = createRequire(
  new URL('../apps/trip-workspace-service/package.json', import.meta.url),
)('sharp');
const {
  dressCodeRequestHash,
  normalizeDressCodeFields,
} = require('../apps/trip-workspace-service/dist/planning/dress-code.service.js');

/** FR-PL03 / API050-053: historical reads and retired writes through the real Gateway. */
export async function runDressCodeScenarios({ request, query, bearer, tripBody, pass, users }) {
  const { owner, member, outsider } = users;
  const created = await request(
    '/api/v1/trips',
    'POST',
    tripBody('Legacy dress codes'),
    bearer(owner),
  );
  assert.equal(created.status, 201);
  const trip = created.body.data,
    root = `/api/v1/trips/${trip.id}`;
  let version = trip.plan_version;
  await query(
    'trip',
    `INSERT INTO trip_members(trip_id,user_id,role,joined_at) VALUES($1,$2,'MEMBER',now())`,
    [trip.id, member.id],
  );
  const assertStatus = (response, status) =>
    assert.equal(response.status, status, JSON.stringify(response.body));
  async function send(method, suffix, body, user = owner, key = randomUUID(), expected = version) {
    const result = await request(
      `${root}/${suffix}`,
      method,
      { expected_plan_version: expected, ...body },
      { ...bearer(user), 'idempotency-key': key, 'x-correlation-id': key },
    );
    if (result.status < 300) version = result.body.data.plan_version;
    return result;
  }
  const plan = async (user = owner) =>
    (await request(`${root}/plan`, 'GET', undefined, bearer(user))).body.data;
  const counts = async () =>
    (
      await query(
        'trip',
        `SELECT
    (SELECT count(*)::int FROM dress_codes WHERE trip_id=$1) AS dress_codes,
    (SELECT count(*)::int FROM trip_audit_logs WHERE trip_id=$1) AS audits,
    (SELECT count(*)::int FROM outbox_events WHERE trip_id=$1) AS events,
    (SELECT count(*)::int FROM trip_operations WHERE trip_id=$1) AS receipts,
    plan_version,export_revision FROM trips WHERE id=$1`,
        [trip.id],
      )
    )[0];

  assert.deepEqual((await plan()).capabilities, {
    dress_codes_write: false,
    dress_code_images_write: true,
    packing_write: true,
    locations_write: true,
    locations_reorder: true,
  });
  const activity = await send('POST', 'activities', {
    title: 'Temple',
    activity_type: 'OTHER',
    position: 0,
  });
  assertStatus(activity, 201);
  const activityId = activity.body.data.id;
  const firstDay = new Intl.DateTimeFormat('en-CA', {
    timeZone: trip.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(trip.start_at));
  // Model rows written before the typed workflow replaced API051-053.
  const ids = { whole: randomUUID(), day: randomUUID(), activity: randomUUID() };
  await query(
    'trip',
    `INSERT INTO dress_codes(id,trip_id,scope_type,plan_date,activity_id,label,source,created_by_user_id)
     VALUES($1,$4,'TRIP',NULL,NULL,'Comfortable','DSS',$7),
           ($2,$4,'DAY',$5::date,NULL,'Beachwear','MANUAL',$7),
           ($3,$4,'ACTIVITY',NULL,$6,'Covered shoulders','MANUAL',$7)`,
    [ids.whole, ids.day, ids.activity, trip.id, firstDay, activityId, owner.id],
  );
  const listed = await request(`${root}/dress-codes`, 'GET', undefined, bearer(member));
  assertStatus(listed, 200);
  assert.equal(listed.body.data.next_cursor, null);
  assert.deepEqual(
    listed.body.data.items.map((item) => item.scope_type),
    ['TRIP', 'DAY', 'ACTIVITY'],
  );
  assert.deepEqual(listed.body.data.items, (await plan(member)).dress_codes);
  assert.equal(listed.body.data.items[0].source, 'DSS');
  assertStatus(await request(`${root}/dress-codes`, 'GET', undefined, bearer(outsider)), 404);
  assertStatus(await request(`${root}/dress-codes?limit=1`, 'GET', undefined, bearer(owner)), 400);
  pass('Legacy dress code list: all scopes, source and Plan order remain readable by members only');

  const stable = await counts(),
    snapshot = await plan();
  for (const body of [
    { scope_type: 'DAY', label: 'No date' },
    { scope_type: 'DAY', plan_date: firstDay, activity_id: activityId, label: 'Two scopes' },
    { scope_type: 'TRIP', plan_date: firstDay, label: 'Trip with date' },
    { scope_type: 'DAY', plan_date: '2026-02-30', label: 'Invalid date' },
    { scope_type: 'ACTIVITY', activity_id: 'invalid', label: 'Invalid activity' },
    { scope_type: 'WEEK', label: 'Unknown scope' },
    { scope_type: 'TRIP', label: '' },
    { scope_type: 'TRIP', label: 'x'.repeat(101) },
    { scope_type: 'TRIP', label: 'Source', source: 'DSS' },
  ])
    assertStatus(await send('POST', 'dress-codes', body), 400);
  assertStatus(await send('PATCH', `dress-codes/${ids.day}`, {}), 400);
  assertStatus(await send('DELETE', `dress-codes/${ids.whole}`, { confirmed: true }), 400);
  const stale = await send(
    'POST',
    'dress-codes',
    { scope_type: 'TRIP', label: 'Stale' },
    owner,
    randomUUID(),
    version - 1,
  );
  assertStatus(stale, 409);
  assert.equal(stale.body.error.code, 'VERSION_CONFLICT');
  assert.equal(stale.body.error.details.plan_version, version);
  for (const [method, suffix, body] of [
    ['POST', 'dress-codes', { scope_type: 'TRIP', label: 'Denied' }],
    ['PATCH', `dress-codes/${ids.day}`, { label: 'Denied' }],
    ['DELETE', `dress-codes/${ids.day}`, {}],
  ]) {
    assertStatus(await send(method, suffix, body, member), 403);
    assertStatus(await send(method, suffix, body, outsider), 404);
  }
  for (const [method, suffix, body, reason] of [
    ['POST', 'dress-codes', { scope_type: 'TRIP', label: 'New' }, 'TYPED_DRESSCODE_REQUIRED'],
    [
      'POST',
      'dress-codes',
      { scope_type: 'DAY', plan_date: '1900-01-01', label: 'Old day' },
      'TYPED_DRESSCODE_REQUIRED',
    ],
    [
      'POST',
      'dress-codes',
      { scope_type: 'ACTIVITY', activity_id: randomUUID(), label: 'Missing activity' },
      'TYPED_DRESSCODE_REQUIRED',
    ],
    ['PATCH', `dress-codes/${ids.day}`, { label: 'Beachwear' }, 'LEGACY_REVIEW_REQUIRED'],
    [
      'PATCH',
      `dress-codes/${ids.whole}`,
      { description: 'Edited by hand' },
      'LEGACY_REVIEW_REQUIRED',
    ],
    ['PATCH', `dress-codes/${randomUUID()}`, { label: 'Missing' }, 'LEGACY_REVIEW_REQUIRED'],
    ['DELETE', `dress-codes/${ids.whole}`, {}, 'LEGACY_REVIEW_REQUIRED'],
    ['DELETE', `dress-codes/${randomUUID()}`, {}, 'LEGACY_REVIEW_REQUIRED'],
  ]) {
    const rejected = await send(method, suffix, body);
    assertStatus(rejected, 409);
    assert.equal(rejected.body.error.details.reason, reason);
    assert.deepEqual(await counts(), stable);
    assert.deepEqual(await plan(), snapshot);
  }
  pass(
    'Retired dress code writes preserve validation, version and access checks and never mutate legacy rows or effects',
  );

  // Existing Activity cascade behavior still applies to historical ACTIVITY rows.
  assertStatus(await send('DELETE', `activities/${activityId}`, { confirmed: true }), 200);
  assert.deepEqual(
    (await plan()).dress_codes.map((row) => row.id),
    [ids.whole, ids.day],
  );
  pass(
    'Deleting an Activity still removes its historical dress code while preserving broader scopes',
  );

  // Real private storage remains readable for images attached before legacy writes were retired.
  const bytes = await sharp({
    create: { width: 32, height: 24, channels: 3, background: '#50a090' },
  })
    .png()
    .toBuffer();
  const upload = async (user = owner, photo = bytes, mime = 'image/png') => {
    const data = new FormData();
    data.append('file', new Blob([photo], { type: mime }), 'dress.png');
    return request(`${root}/dress-code-images`, 'POST', data, bearer(user));
  };
  assertStatus(await upload(member), 403);
  assertStatus(await upload(outsider), 404);
  assertStatus(await upload(owner, Buffer.from('invalid')), 400);
  const staged = await upload();
  assertStatus(staged, 201);
  assert.equal(staged.body.data.mime_type, 'image/jpeg');
  assert.equal(Object.hasOwn(staged.body.data, 'object_key'), false);
  const imageFields = {
    scope_type: 'TRIP',
    label: 'Dress reference',
    reference_image_id: staged.body.data.image_id,
  };
  const beforeImage = await counts();
  const refusedAttachment = await send('POST', 'dress-codes', imageFields);
  assertStatus(refusedAttachment, 409);
  assert.equal(refusedAttachment.body.error.details.reason, 'TYPED_DRESSCODE_REQUIRED');
  assert.deepEqual(await counts(), beforeImage);
  const imageStorageKey = `trips/${trip.id}/dress-images/${owner.id}/${staged.body.data.image_id}.jpg`;
  await query('trip', 'UPDATE dress_codes SET reference_image_key=$2 WHERE id=$1', [
    ids.whole,
    imageStorageKey,
  ]);
  const imagePath = `${root}/dress-codes/${ids.whole}/reference-image`;
  const downloaded = await request(imagePath, 'GET', undefined, bearer(member));
  assertStatus(downloaded, 200);
  assert.equal(downloaded.headers.get('cache-control'), 'no-store');
  assert.equal(downloaded.body[0], 255);
  assert.equal(downloaded.body[1], 216);
  const imageDress = (await plan()).dress_codes.find((row) => row.id === ids.whole);
  assert.equal(imageDress.reference_image_available, true);
  assert.equal(Object.hasOwn(imageDress, 'reference_image_key'), false);
  assertStatus(await request(imagePath, 'GET', undefined, bearer(outsider)), 404);
  await query('trip', "UPDATE trips SET plan_edit_policy='ALL_MEMBERS' WHERE id=$1", [trip.id]);
  assertStatus(await send('POST', 'dress-codes', imageFields, member), 404);
  await query('trip', "UPDATE trips SET plan_edit_policy='OWNER_ONLY' WHERE id=$1", [trip.id]);
  await query('trip', 'UPDATE dress_codes SET reference_image_key=NULL WHERE id=$1', [ids.whole]);
  assertStatus(await request(imagePath, 'GET', undefined, bearer(member)), 404);
  assert.equal(
    (await plan()).dress_codes.find((row) => row.id === ids.whole).reference_image_available,
    undefined,
  );
  pass(
    'Historical dress reference images retain private MinIO JPEG reads, editor isolation and safe projections',
  );

  // A persisted success from the previous API remains replayable even after archive/image removal.
  const imageKey = randomUUID(),
    expected = version;
  const outcome = {
    version: {
      trip_id: trip.id,
      plan_version: version,
      export_revision: (await counts()).export_revision,
    },
    dress_code: { ...imageDress, label: imageFields.label },
  };
  const requestHash = dressCodeRequestHash({
    command: 'CREATE_DRESS_CODE',
    actorUserId: owner.id,
    tripId: trip.id,
    expectedPlanVersion: expected,
    fields: normalizeDressCodeFields(imageFields, true),
  });
  await query(
    'trip',
    `INSERT INTO trip_operations(operation_id,trip_id,operation_type,actor_user_id,request_hash,
      state,context_revision,outcome,started_at,completed_at)
     VALUES($1,$2,'CREATE_DRESS_CODE',$3,$4,'SUCCEEDED',$5,$6::jsonb,now(),now())`,
    [imageKey, trip.id, owner.id, requestHash, version, JSON.stringify(outcome)],
  );
  await query('trip', 'UPDATE trips SET archived_at=now() WHERE id=$1', [trip.id]);
  assertStatus(await upload(), 409);
  const archivedCounts = await counts();
  const imageReplay = await send('POST', 'dress-codes', imageFields, owner, imageKey, expected);
  assertStatus(imageReplay, 201);
  assert.deepEqual(imageReplay.body.data, outcome.dress_code);
  assert.deepEqual(await counts(), archivedCounts);
  assertStatus(await send('POST', 'dress-codes', { scope_type: 'TRIP', label: 'Archived' }), 409);
  assert.deepEqual(await counts(), archivedCounts);
  pass(
    'Historical receipt replays after archive and image removal without allowing new legacy writes',
  );
}
