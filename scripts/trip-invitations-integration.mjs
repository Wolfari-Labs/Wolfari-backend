import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import amqp from 'amqplib';

const require = createRequire(import.meta.url);
const { TripInvitationClient } = require('../packages/contracts/dist/trip-client.js');
const { TripClient } = require('../apps/api-gateway/dist/trip-client.js');

export async function runInvitationTests(ctx) {
  const {
    request,
    query,
    transaction,
    account,
    bearer,
    waitFor,
    pass,
    ports,
    infra,
    secrets,
    children,
    docker,
    startService,
    brokerUrl,
    automationPort,
  } = ctx;
  const owner = await account('Invitation Owner');
  const recipient = await account('Invitation Recipient');
  const outsider = await account('Invitation Outsider');
  const admin = await account('Invitation Admin', 'ADMIN');
  const tokens = [];
  const write = (path, user, body, key = randomUUID()) =>
    request(path, 'POST', body, { ...bearer(user), 'idempotency-key': key });
  const tripResult = await request(
    '/api/v1/trips',
    'POST',
    {
      name: 'Invitation integration',
      start_at: new Date(Date.now() + 86400000).toISOString(),
      end_at: new Date(Date.now() + 172800000).toISOString(),
      client_request_id: randomUUID(),
    },
    bearer(owner),
  );
  assert.equal(tripResult.status, 201);
  const trip = tripResult.body.data;
  const path = `/api/v1/trips/${trip.id}/invitations`;
  const revision = async () =>
    (await query('trip', 'SELECT * FROM trips WHERE id=$1', [trip.id]))[0];
  const create = async (type = 'LINK', email, extra = {}, key = randomUUID()) =>
    write(
      path,
      owner,
      {
        invitation_type: type,
        ...(email ? { email } : {}),
        expected_membership_revision: (await revision()).membership_revision,
        ...extra,
      },
      key,
    );
  const token = (response) => {
    const value = new URLSearchParams(new URL(response.body.data.one_time_link).hash.slice(1)).get(
      'token',
    );
    assert.match(value, /^inv1_[A-Za-z0-9_-]{43}$/);
    tokens.push(value);
    return value;
  };
  const use = (action, user, value, key = randomUUID()) =>
    write(`/api/v1/invitations/${action}`, user, { token: value }, key);
  /** T4: the public answer for a closed invitation. */
  const closed = async (attempt, reason) => {
    const result = await attempt;
    assert.equal(result.status, 409, JSON.stringify(result.body));
    assert.equal(result.body.error.details?.reason, reason);
    // Nothing about the Trip leaks to someone who is not in it.
    const trip_id = reason === 'ALREADY_MEMBER' ? { trip_id: trip.id } : {};
    assert.deepEqual(result.body.error.details, { reason, ...trip_id });
  };
  const inviteRow = async (id) =>
    (await query('trip', 'SELECT * FROM invitations WHERE id=$1', [id]))[0];
  // account() must verify before login. Use the existing session to test both email states.
  const setEmailVerified = (user, verified) =>
    query(
      'identity',
      'UPDATE users SET email_verified_at = CASE WHEN $2 THEN clock_timestamp() ELSE NULL END WHERE id=$1',
      [user.id, verified],
    );
  const mail = async (email, count = 1) =>
    waitFor(async () => {
      const list = await (
        await fetch(`http://127.0.0.1:${infra.MAILPIT_UI_PORT}/api/v1/messages`)
      ).json();
      const found = list.messages.filter(
        (item) =>
          item.To?.some((address) => address.Address === email) &&
          item.Subject === 'Lời mời tham gia chuyến đi “Invitation integration” từ Invitation Owner',
      );
      if (found.length < count) return null;
      const latest = found.sort((a, b) => Date.parse(b.Created) - Date.parse(a.Created))[0];
      const detail = await (
        await fetch(`http://127.0.0.1:${infra.MAILPIT_UI_PORT}/api/v1/message/${latest.ID}`)
      ).json();
      return { text: detail.Text, count: found.length };
    }, 45000);
  const sent = async (id) =>
    waitFor(
      async () =>
        (
          await query(
            'automation',
            "SELECT * FROM notification_deliveries WHERE delivery_key=$1 AND status='SENT' AND NOT(private_context ? 'ack_pending')",
            [`invitation:${id}:1`],
          )
        )[0],
      45000,
    );
  const mailToken = (text) => {
    const value = new URLSearchParams(new URL(text.match(/https?:\/\/\S+/)[0]).hash.slice(1)).get(
      'token',
    );
    tokens.push(value);
    return value;
  };

  for (const user of [outsider, admin])
    assert.equal(
      (await write(path, user, { invitation_type: 'LINK', expected_membership_revision: 1 }))
        .status,
      404,
    );
  assert.equal(
    (
      await request(
        path,
        'POST',
        { invitation_type: 'LINK', expected_membership_revision: 1 },
        bearer(owner),
      )
    ).status,
    400,
  );
  assert.equal((await create('LINK', undefined, { actor_user_id: admin.id })).status, 400);
  assert.equal(
    (await request(`${path}?limit=2&limit=3`, 'GET', undefined, bearer(owner))).status,
    400,
  );
  assert.equal(
    (await write('/api/v1/invitations/preview', recipient, { token: 'invalid' })).status,
    400,
  );
  pass('Owner-only management, strict body/query and mandatory idempotency');

  const key = randomUUID(),
    body = { invitation_type: 'LINK', expected_membership_revision: 1 };
  const created = await write(path, owner, body, key);
  assert.equal(created.status, 201);
  const link = token(created),
    id = created.body.data.invitation.id;
  const replay = await write(path, owner, body, key);
  assert.equal(replay.status, 201);
  assert.equal(replay.body.data.one_time_link, undefined);
  assert.equal(
    (
      await write(
        path,
        owner,
        { ...body, expires_at: new Date(Date.now() + 60000).toISOString() },
        key,
      )
    ).status,
    409,
  );
  assert.equal((await revision()).membership_revision, 1);
  const preview = await use('preview', recipient, link);
  assert.equal(preview.status, 200);
  assert.deepEqual(Object.keys(preview.body.data).sort(), [
    'expires_at',
    'id',
    'invitation_type',
    'inviter_display_name',
    'status',
    'trip_end_at',
    'trip_name',
    'trip_start_at',
    'trip_timezone',
  ]);
  assert.equal(preview.body.data.trip_timezone, trip.timezone);
  assert.equal(preview.body.data.invitation_type, 'LINK');
  assert.equal(Date.parse(preview.body.data.trip_start_at), Date.parse(trip.start_at));
  assert.equal(created.body.data.invitation.max_uses, 1);
  assert.equal(created.body.data.invitation.use_count, 0);
  const share = new URL(created.body.data.share_link);
  assert.equal(share.pathname, '/invitations');
  assert.equal(new URLSearchParams(share.hash.slice(1)).get('code'), created.body.data.join_code);
  assert.equal(new URL(created.body.data.one_time_link).pathname, '/invitations');
  assert.equal((await request('/invitations')).status, 200);
  assert.equal((await inviteRow(id)).status, 'PENDING');
  const landing = await request('/invitations/local');
  assert.equal(landing.status, 200);
  assert.equal((await inviteRow(id)).status, 'PENDING');
  pass('one-time create projection, immutable replay and non-consuming recipient preview');

  const ticket = (invitationId, user = owner) => request(`${path}/${invitationId}/ticket`, 'GET', undefined, bearer(user));
  const initial = await ticket(id);
  assert.equal(initial.status, 200);
  assert.equal(initial.headers.get('cache-control'), 'no-store');
  assert.equal(initial.body.data.invitation.can_view_ticket, true);
  assert.equal(initial.body.data.join_code, created.body.data.join_code);
  assert.equal(initial.body.data.share_link, created.body.data.share_link);
  assert.equal(initial.body.data.one_time_link, undefined);
  assert.deepEqual((await ticket(id)).body.data, initial.body.data);
  assert.equal((await inviteRow(id)).use_count, 0);
  assert.equal((await inviteRow(id)).version, 1);
  assert.equal((await ticket(id, outsider)).status, 404);
  assert.equal((await ticket(id, admin)).status, 404);
  assert.equal((await request(`${path}/${id}/ticket`)).status, 401);
  assert.equal((await request(`${path}/${id}/ticket?extra=1`, 'GET', undefined, bearer(owner))).status, 400);
  assert.equal((await write(`${path}/${id}/ticket`, owner, {})).status, 404);
  assert.equal(replay.body.data.join_code, undefined);
  const listJson = JSON.stringify((await request(path, 'GET', undefined, bearer(owner))).body);
  const code = initial.body.data.join_code;
  tokens.push(code, code.replace('-', ''));
  assert(!listJson.includes(code) && !listJson.includes('ciphertext') && !listJson.includes('share_link'));
  const encrypted = (await inviteRow(id)).delivery_token_ciphertext;
  assert(encrypted && !encrypted.includes(code.replace('-', '')));
  pass('Owner reopens the same QR ticket privately without consuming uses or writing a secret receipt');

  const acceptKey = randomUUID();
  const races = await Promise.all([
    use('accept', recipient, link, acceptKey),
    use('accept', recipient, link, acceptKey),
  ]);
  for (const result of races) assert.equal(result.status, 200);
  assert.deepEqual(races[0].body.data, races[1].body.data);
  assert.equal((await ticket(id)).status, 404);
  assert.equal((await inviteRow(id)).delivery_token_ciphertext, null);
  const member = races[0].body.data.membership;
  assert.equal((await inviteRow(id)).accepted_member_id, member.id);
  assert.deepEqual(races[0].body.data.revisions, {
    plan_version: 1,
    membership_revision: 2,
    export_revision: 2,
  });
  assert.equal(
    (
      await query(
        'trip',
        "SELECT * FROM outbox_events WHERE event_type='MemberJoined' AND aggregate_id=$1",
        [member.id],
      )
    ).length,
    1,
  );
  assert.deepEqual((await use('accept', recipient, link)).body.data, races[0].body.data);
  // The link secret is known to the outsider, so "used up" is an honest answer.
  await closed(use('accept', outsider, link), 'INVITATION_USED_UP');
  await closed(use('preview', outsider, link), 'INVITATION_USED_UP');
  await closed(use('preview', recipient, link), 'ALREADY_MEMBER');
  assert.equal(
    (await write(path, recipient, { invitation_type: 'LINK', expected_membership_revision: 2 }))
      .status,
    403,
  );
  await waitFor(
    async () =>
      (
        await query(
          'automation',
          "SELECT * FROM notifications WHERE type='MEMBER_JOINED' AND source_id=$1",
          [member.id],
        )
      ).length === 1,
  );
  pass('concurrent acceptance commits one membership, revisions, receipt and MemberJoined');

  const planPath = `/api/v1/trips/${trip.id}/plan`;
  const joinedPlan = await request(planPath, 'GET', undefined, bearer(recipient));
  assert.equal(joinedPlan.status, 200);
  assert.equal(joinedPlan.body.data.permissions.can_read, true);
  assert.equal(joinedPlan.body.data.permissions.can_edit, false);
  assert.equal((await request(planPath, 'GET', undefined, bearer(outsider))).status, 404);

  await query(
    'trip',
    'INSERT INTO trip_plan_editors(trip_id,trip_member_id,granted_by_user_id) VALUES($1,$2,$3)',
    [trip.id, member.id, owner.id],
  );
  await query(
    'trip',
    "UPDATE trip_members SET left_at=clock_timestamp(),left_reason='LEFT' WHERE id=$1",
    [member.id],
  );
  assert.equal((await use('accept', recipient, link, acceptKey)).status, 404);
  await closed(use('accept', recipient, link), 'NEW_INVITATION_REQUIRED');
  assert.equal((await request(planPath, 'GET', undefined, bearer(recipient))).status, 404);
  const rejoin = await create();
  assert.equal(rejoin.status, 201);
  const rejoined = await use('accept', recipient, token(rejoin));
  assert.equal(rejoined.status, 200);
  assert.notEqual(rejoined.body.data.membership.id, member.id);
  assert.equal(
    (
      await query('trip', 'SELECT 1 FROM trip_plan_editors WHERE trip_member_id=$1', [
        rejoined.body.data.membership.id,
      ])
    ).length,
    0,
  );
  assert.equal((await use('accept', recipient, link, acceptKey)).status, 404);
  pass('departed acceptance cannot replay through a later rejoin; editor rights are not restored');
  const rejoinedPlan = await request(planPath, 'GET', undefined, bearer(recipient));
  assert.equal(rejoinedPlan.status, 200);
  assert.equal(rejoinedPlan.body.data.permissions.can_edit, false);
  pass('Planning sees invitation membership changes without restoring editor privileges');

  const pending = await create();
  const pendingToken = token(pending);
  await closed(use('accept', recipient, pendingToken), 'ALREADY_MEMBER');
  const ownPreview = await use('preview', recipient, pendingToken);
  assert.deepEqual(
    [ownPreview.body.data.already_member, ownPreview.body.data.trip_id],
    [true, trip.id],
  );
  assert.equal((await use('preview', outsider, pendingToken)).body.data.trip_id, undefined);
  assert.equal((await inviteRow(pending.body.data.invitation.id)).status, 'PENDING');
  await query('trip', 'UPDATE trips SET closure_lock_id=$2 WHERE id=$1', [trip.id, randomUUID()]);
  assert.equal((await use('accept', outsider, pendingToken)).status, 409);
  await query('trip', 'UPDATE trips SET closure_lock_id=NULL WHERE id=$1', [trip.id]);
  for (const state of ['PROCESSING', 'PENDING_RECOVERY', 'NEEDS_REVIEW']) {
    const operation = randomUUID();
    await query(
      'trip',
      "INSERT INTO trip_operations(operation_id,trip_id,operation_type,actor_user_id,request_hash,state,context_revision,started_at) VALUES($1,$2,'TEST_GUARD',$3,'fixture',$4,1,clock_timestamp())",
      [operation, trip.id, owner.id, state],
    );
    assert.equal((await use('accept', outsider, pendingToken)).status, 409);
    await query('trip', 'DELETE FROM trip_operations WHERE operation_id=$1', [operation]);
  }
  pass(
    'active member, closure lock and all busy operation states block acceptance without consumption',
  );

  for (const table of ['trip_members', 'trip_audit_logs', 'trip_operations', 'outbox_events']) {
    const before = await revision();
    await query(
      'trip',
      `CREATE FUNCTION fail_invitation_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test rollback'; END $$; CREATE TRIGGER fail_invitation_test BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION fail_invitation_test()`,
    );
    try {
      assert.equal((await use('accept', outsider, pendingToken)).status, 503);
    } finally {
      await query(
        'trip',
        `DROP TRIGGER fail_invitation_test ON ${table}; DROP FUNCTION fail_invitation_test()`,
      );
    }
    assert.equal((await inviteRow(pending.body.data.invitation.id)).status, 'PENDING');
    assert.equal((await revision()).membership_revision, before.membership_revision);
    assert.equal(
      (
        await query('trip', 'SELECT 1 FROM trip_members WHERE trip_id=$1 AND user_id=$2', [
          trip.id,
          outsider.id,
        ])
      ).length,
      0,
    );
  }
  pass('injected membership/audit/receipt/outbox errors roll back every acceptance effect');

  const declinedKey = randomUUID();
  const declined = await use('decline', outsider, pendingToken, declinedKey);
  assert.equal(declined.status, 200);
  assert.equal(declined.body.data.status, 'DECLINED');
  assert.equal((await use('decline', outsider, pendingToken, declinedKey)).status, 200);
  await closed(use('accept', outsider, pendingToken), 'INVITATION_DECLINED');
  const expiring = await create();
  const expiryToken = token(expiring);
  await query(
    'trip',
    "UPDATE invitations SET created_at=clock_timestamp()-interval '2 days',expires_at=clock_timestamp()-interval '1 day' WHERE id=$1",
    [expiring.body.data.invitation.id],
  );
  assert.equal((await ticket(expiring.body.data.invitation.id)).status, 404);
  await closed(use('preview', outsider, expiryToken), 'INVITATION_EXPIRED');
  assert.equal((await inviteRow(expiring.body.data.invitation.id)).delivery_token_ciphertext, null);
  assert.equal((await inviteRow(expiring.body.data.invitation.id)).status, 'EXPIRED');
  assert.equal(
    (
      await query(
        'trip',
        "SELECT 1 FROM trip_audit_logs WHERE entity_id=$1 AND action='INVITATION_EXPIRED'",
        [expiring.body.data.invitation.id],
      )
    ).length,
    1,
  );
  pass('decline resolves LINK once; expiration commits even when request returns conflict');

  // SRS FR-TR03: only the Owner manages invitations, whatever the plan editing policy is.
  await query('trip', "UPDATE trips SET plan_edit_policy='ALL_MEMBERS' WHERE id=$1", [trip.id]);
  assert.equal(
    (await write(path, recipient, { invitation_type: 'LINK', expected_membership_revision: (await revision()).membership_revision })).status,
    403,
  );
  assert.equal((await request(path, 'GET', undefined, bearer(recipient))).status, 403);
  const editorView = await request(`/api/v1/trips/${trip.id}`, 'GET', undefined, bearer(recipient));
  assert.equal(editorView.body.data.permissions.can_invite, false);
  await query('trip', "UPDATE trips SET plan_edit_policy='OWNER_ONLY' WHERE id=$1", [trip.id]);
  pass('plan editors cannot create or list invitations; only the Owner sees can_invite');

  // Group link: one code admits up to max_uses people; declining only dismisses it.
  assert.equal((await create('LINK', undefined, { max_uses: 21 })).status, 400);
  const prior = await create('LINK', undefined, { max_uses: 20 });
  const priorId = prior.body.data.invitation.id;
  const replace = { max_uses: 20, replaces_invitation_id: priorId, expected_invitation_version: 1 };
  assert.equal((await create('LINK', undefined, { ...replace, expected_invitation_version: 2 })).status, 409);
  assert.equal((await ticket(priorId)).status, 200);
  assert.equal((await ticket(priorId, recipient)).status, 403);
  assert.equal((await create('LINK', undefined, { replaces_invitation_id: priorId })).status, 400);
  await query('trip', `CREATE FUNCTION fail_link_replacement() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'simulated insert failure'; END; $$;
    CREATE TRIGGER fail_link_replacement BEFORE INSERT ON invitations FOR EACH ROW EXECUTE FUNCTION fail_link_replacement()`);
  try {
    const failed = await create('LINK', undefined, replace);
    assert(failed.status >= 500);
  } finally {
    await query('trip', 'DROP TRIGGER fail_link_replacement ON invitations; DROP FUNCTION fail_link_replacement()');
  }
  assert.equal((await ticket(priorId)).body.data.join_code, prior.body.data.join_code);
  assert.equal((await inviteRow(priorId)).version, 1);
  pass('A failed replacement insert restores the previous ticket and its version');
  const rotateKey = randomUUID();
  const renewed = await create('LINK', undefined, replace, rotateKey);
  assert.equal(renewed.status, 201);
  const renewedId = renewed.body.data.invitation.id;
  assert.notEqual(renewedId, priorId);
  assert.equal((await ticket(priorId)).status, 404);
  assert.equal((await inviteRow(priorId)).status, 'REVOKED');
  assert.equal((await inviteRow(priorId)).delivery_token_ciphertext, null);
  assert.equal((await ticket(renewedId)).body.data.join_code, renewed.body.data.join_code);
  const repeated = await create('LINK', undefined, replace, rotateKey);
  assert.equal(repeated.body.data.invitation.id, renewedId);
  assert.equal(repeated.body.data.join_code, undefined);
  await closed(use('preview', outsider, token(prior)), 'INVITATION_REVOKED');
  const legacy = await create();
  const legacyId = legacy.body.data.invitation.id;
  await query('trip', 'UPDATE invitations SET delivery_token_ciphertext=NULL,delivery_token_expires_at=NULL WHERE id=$1', [legacyId]);
  assert.equal((await ticket(legacyId)).status, 404);
  assert.equal((await use('preview', outsider, token(legacy))).status, 200);
  assert.equal((await create('LINK', undefined, { ...replace, replaces_invitation_id: legacyId, max_uses: 1 })).status, 201);
  assert.equal((await ticket(renewedId)).status, 200);
  pass('Rotation revokes only the selected code, supports legacy links, rejects stale writes and replays safely');
  assert.equal((await create('EMAIL', 'nobody@example.test', { max_uses: 2 })).status, 400);
  const group = await create('LINK', undefined, { max_uses: 3 });
  assert.equal(group.status, 201);
  assert.equal(group.body.data.invitation.max_uses, 3);
  const groupId = group.body.data.invitation.id;
  const groupCode = new URLSearchParams(new URL(group.body.data.share_link).hash.slice(1)).get('code');
  const byCode = (action, user, key = randomUUID()) =>
    write(`/api/v1/invitations/${action}`, user, { code: groupCode }, key);
  const guests = [];
  for (const label of ['Group guest one', 'Group guest two', 'Group guest three', 'Group guest four'])
    guests.push(await account(label));
  const dismissed = await byCode('decline', guests[0]);
  assert.equal(dismissed.status, 200);
  assert.equal(dismissed.body.data.status, 'PENDING');
  assert.equal((await inviteRow(groupId)).status, 'PENDING');
  const admitted = [];
  for (const guest of guests.slice(0, 3)) {
    const joined = await byCode('accept', guest);
    assert.equal(joined.status, 200);
    assert.equal(joined.body.data.membership.user_id, guest.id);
    admitted.push(joined.body.data);
    if (admitted.length < 3) {
      const current = (await ticket(groupId)).body.data;
      assert.equal(current.join_code, groupCode);
      assert.equal(current.invitation.use_count, admitted.length);
    }
  }
  const used = await inviteRow(groupId);
  assert.equal(used.status, 'ACCEPTED');
  assert.equal(used.use_count, 3);
  assert.equal((await ticket(groupId)).status, 404);
  assert.equal(used.delivery_token_ciphertext, null);
  assert.equal(
    (await query('trip', 'SELECT 1 FROM invitation_acceptances WHERE invitation_id=$1', [groupId])).length,
    3,
  );
  assert.deepEqual((await byCode('accept', guests[0])).body.data, admitted[0]);
  await closed(byCode('accept', guests[3]), 'INVITATION_USED_UP');
  await closed(byCode('preview', guests[0]), 'ALREADY_MEMBER');
  const listed = await request(path, 'GET', undefined, bearer(owner));
  assert.deepEqual(
    (({ max_uses, use_count, status }) => ({ max_uses, use_count, status }))(
      listed.body.data.items.find((item) => item.id === groupId),
    ),
    { max_uses: 3, use_count: 3, status: 'ACCEPTED' },
  );
  await waitFor(
    async () =>
      (
        await query(
          'automation',
          "SELECT 1 FROM notifications WHERE type='INVITATION_ACCEPTED' AND user_id=$1 AND source_id=$2",
          [owner.id, admitted[0].membership.id],
        )
      ).length === 1,
  );
  pass('group link admits up to max_uses people once each; the Owner is told who joined');

  // In-app pending list: an EMAIL invitation reaches its verified recipient without the email.
  const invitee = await account('Pending list invitee');
  await setEmailVerified(invitee, false);
  const addressed = await create('EMAIL', invitee.email);
  assert.equal(addressed.status, 201);
  assert.equal((await ticket(addressed.body.data.invitation.id)).status, 404);
  const mine = (user) => request('/api/v1/me/invitations', 'GET', undefined, bearer(user));
  assert.deepEqual((await mine(invitee)).body.data, { items: [] });
  await setEmailVerified(invitee, true);
  const pendingList = await mine(invitee);
  assert.equal(pendingList.status, 200);
  assert.equal(pendingList.body.data.items.length, 1);
  assert.deepEqual(
    (({ id, trip_name, inviter_display_name, status, invitation_type }) => ({
      id,
      trip_name,
      inviter_display_name,
      status,
      invitation_type,
    }))(pendingList.body.data.items[0]),
    {
      id: addressed.body.data.invitation.id,
      trip_name: 'Invitation integration',
      inviter_display_name: 'Invitation Owner',
      status: 'PENDING',
      invitation_type: 'EMAIL',
    },
  );
  assert.equal(pendingList.body.data.items[0].trip_timezone, trip.timezone);
  assert.equal((await request('/api/v1/me/invitations?x=1', 'GET', undefined, bearer(invitee))).status, 400);
  const byId = (action, user, body) => write(`/api/v1/invitations/${action}`, user, body);
  const pendingId = addressed.body.data.invitation.id;
  assert.equal((await byId('accept', outsider, { invitation_id: pendingId })).status, 404);
  assert.equal((await byId('preview', invitee, { invitation_id: groupId })).status, 404);
  // Unknown code, someone else's EMAIL invitation and a LINK addressed by ID look the same.
  const errors = [];
  for (const [user, body] of [
    [guests[3], { code: '00000000' }],
    [outsider, { invitation_id: randomUUID() }],
    [outsider, { invitation_id: pendingId }],
    [invitee, { invitation_id: groupId }],
  ])
    errors.push((await byId('preview', user, body)).body.error);
  for (const error of errors) assert.deepEqual(error, errors[0]);
  assert.equal(errors[0].code, 'RESOURCE_NOT_FOUND');
  assert.equal(
    (await byId('accept', invitee, { invitation_id: pendingId, code: groupCode })).status,
    400,
  );
  // The email is only sent while the invitation is pending, so read it before answering.
  const invitedMail = await mail(invitee.email);
  assert.match(invitedMail.text, /Invitation Owner mời bạn tham gia chuyến đi “Invitation integration”/);
  assert.match(invitedMail.text, /\/invitations#token=inv1_/);
  const answered = await byId('accept', invitee, { invitation_id: pendingId });
  assert.equal(answered.status, 200);
  assert.equal(answered.body.data.membership.user_id, invitee.id);
  assert.deepEqual((await mine(invitee)).body.data, { items: [] });
  pass('verified recipient lists and answers an EMAIL invitation by ID; email names trip and inviter');
  const waitingUser = await account('Waiting recipient');
  const waitingInvite = await create();
  const waitingToken = token(waitingInvite);
  let waitingRequest;
  await transaction('trip', async (client) => {
    await client.query('SELECT id FROM trips WHERE id=$1 FOR UPDATE', [trip.id]);
    waitingRequest = use('accept', waitingUser, waitingToken);
    await waitFor(
      async () =>
        (
          await query(
            'trip',
            "SELECT 1 FROM pg_stat_activity WHERE datname='trip_db' AND wait_event_type='Lock' AND query LIKE 'SELECT id FROM trips%'",
          )
        ).length > 0,
    );
    await client.query(
      "UPDATE invitations SET created_at=clock_timestamp()-interval '2 days',expires_at=clock_timestamp()-interval '1 day' WHERE id=$1",
      [waitingInvite.body.data.invitation.id],
    );
  });
  assert.equal((await waitingRequest).status, 409);
  assert.equal((await inviteRow(waitingInvite.body.data.invitation.id)).status, 'EXPIRED');
  let ownerRequest;
  await transaction('trip', async (client) => {
    await client.query('SELECT id FROM trips WHERE id=$1 FOR UPDATE', [trip.id]);
    ownerRequest = create();
    await waitFor(
      async () =>
        (
          await query(
            'trip',
            "SELECT 1 FROM pg_stat_activity WHERE datname='trip_db' AND wait_event_type='Lock' AND query LIKE 'SELECT id FROM trips%'",
          )
        ).length > 0,
    );
    await client.query(
      "UPDATE trip_members SET role='MEMBER' WHERE trip_id=$1 AND user_id=$2 AND left_at IS NULL",
      [trip.id, owner.id],
    );
  });
  assert.equal((await ownerRequest).status, 403);
  assert.equal((await write(path, owner, body, key)).status, 403);
  await query(
    'trip',
    "UPDATE trip_members SET role='OWNER' WHERE trip_id=$1 AND user_id=$2 AND left_at IS NULL",
    [trip.id, owner.id],
  );
  pass('PostgreSQL blocked requests re-read expiry and Owner authority after locks');

  const emailUser = waitingUser;
  await setEmailVerified(emailUser, false);
  const emailInvite = await create('EMAIL', `  ${emailUser.email.toUpperCase()}  `);
  assert.equal(emailInvite.status, 201);
  const emailLink = token(emailInvite),
    emailId = emailInvite.body.data.invitation.id;
  assert.equal((await create('EMAIL', emailUser.email)).status, 409);
  assert.equal((await use('preview', emailUser, emailLink)).status, 404);
  assert.equal((await use('preview', outsider, emailLink)).status, 404);
  const delivered = await mail(emailUser.email);
  assert.equal(mailToken(delivered.text), emailLink);
  await sent(emailId);
  assert.equal((await inviteRow(emailId)).delivery_token_ciphertext, null);
  await setEmailVerified(emailUser, true);
  // Legacy V001 rows can retain mixed case/whitespace; V002 does not rewrite them.
  await query('trip', 'UPDATE invitations SET email=$2 WHERE id=$1', [
    emailId,
    `  ${emailUser.email.toUpperCase()}  `,
  ]);
  assert.equal((await use('preview', emailUser, emailLink)).status, 200);
  const resendKey = randomUUID();
  const resend = await write(
    `${path}/${emailId}/resend`,
    owner,
    { expected_version: 1 },
    resendKey,
  );
  assert.equal(resend.status, 200);
  assert.equal(resend.body.data.invitation.version, 2);
  assert.equal(resend.body.data.one_time_link, undefined);
  assert.equal(resend.body.data.invitation.expires_at, emailInvite.body.data.invitation.expires_at);
  assert.equal((await use('preview', emailUser, emailLink)).status, 404);
  const replacement = mailToken((await mail(emailUser.email, 2)).text);
  assert.notEqual(replacement, emailLink);
  assert.equal(
    (await write(`${path}/${emailId}/resend`, owner, { expected_version: 1 }, resendKey)).status,
    200,
  );
  const deliveryClient = new TripInvitationClient(
    `127.0.0.1:${ports.tripGrpc}`,
    secrets.AUTOMATION_TRIP_SECRET,
  );
  try {
    assert.equal(
      (
        await deliveryClient.getInvitationDelivery({
          invitation_id: emailId,
          expected_invitation_version: 1,
        })
      ).valid,
      false,
    );
    assert.equal(
      (
        await deliveryClient.acknowledgeInvitationDelivery({
          invitation_id: emailId,
          invitation_version: 1,
        })
      ).acknowledged,
      false,
    );
  } finally {
    deliveryClient.close();
  }
  const joinedEmail = await use('accept', emailUser, replacement);
  assert.equal(joinedEmail.status, 200);
  assert.equal((await create('EMAIL', emailUser.email)).status, 409);
  pass(
    'EMAIL requires verified matching identity; full SMTP delivery, version rotation and version-scoped ACK',
  );

  const unknown = `unknown-${randomUUID()}@example.test`;
  const emailRaces = await Promise.all([create('EMAIL', unknown), create('EMAIL', unknown)]);
  assert.deepEqual(emailRaces.map((result) => result.status).sort(), [201, 409]);
  const unknownInvite = emailRaces.find((result) => result.status === 201);
  await mail(unknown);
  await sent(unknownInvite.body.data.invitation.id);
  assert.equal(
    (await query('identity', 'SELECT 1 FROM users WHERE email=$1', [unknown])).length,
    0,
  );
  const muted = admin;
  await query(
    'automation',
    'INSERT INTO notification_preferences(user_id,email_enabled) VALUES($1,false)',
    [muted.id],
  );
  const mutedInvite = await create('EMAIL', muted.email);
  const mutedId = mutedInvite.body.data.invitation.id;
  await waitFor(
    async () =>
      (
        await query(
          'automation',
          "SELECT 1 FROM notifications WHERE source_id=$1 AND type='TRIP_INVITATION'",
          [mutedId],
        )
      ).length === 1,
  );
  assert.equal(
    (
      await query('automation', 'SELECT 1 FROM notification_deliveries WHERE delivery_key=$1', [
        `invitation:${mutedId}:1`,
      ])
    ).length,
    0,
  );
  pass(
    'unregistered email recipient does not create account; preferences suppress email but retain notification',
  );

  const revoked = await create();
  const revokedId = revoked.body.data.invitation.id,
    revokedToken = token(revoked);
  assert.equal(
    (await write(`${path}/${revokedId}/revoke`, owner, { expected_version: 2 })).body.error.code,
    'VERSION_CONFLICT',
  );
  const revokeRaces = await Promise.all([
    write(`${path}/${revokedId}/revoke`, owner, { expected_version: 1 }),
    use('accept', outsider, revokedToken),
  ]);
  assert.equal(revokeRaces.filter((result) => result.status === 200).length, 1);
  const withdrawn = await create();
  const withdrawnToken = token(withdrawn);
  assert.equal(
    (
      await write(`${path}/${withdrawn.body.data.invitation.id}/revoke`, owner, {
        expected_version: 1,
      })
    ).status,
    200,
  );
  await closed(use('preview', guests[3], withdrawnToken), 'INVITATION_REVOKED');
  assert.equal((await ticket(withdrawn.body.data.invitation.id)).status, 404);
  assert.equal((await inviteRow(withdrawn.body.data.invitation.id)).delivery_token_ciphertext, null);
  // Closed answers spend the same guessing budget: 2 above, 8 more, then the code route is shut.
  for (let attempt = 0; attempt < 8; attempt++)
    await closed(byCode('preview', guests[3]), 'INVITATION_USED_UP');
  assert.equal((await byCode('preview', guests[3])).status, 429);
  const page = await request(`${path}?limit=2`, 'GET', undefined, bearer(owner));
  assert.equal(page.status, 200);
  assert.equal(page.body.data.items.length, 2);
  assert(page.body.data.next_cursor);
  const next = await request(
    `${path}?limit=2&cursor=${page.body.data.next_cursor}`,
    'GET',
    undefined,
    bearer(owner),
  );
  assert(
    !next.body.data.items.some((item) =>
      page.body.data.items.some((first) => first.id === item.id),
    ),
  );
  await query('trip', 'UPDATE trips SET archived_at=clock_timestamp() WHERE id=$1', [trip.id]);
  assert.equal((await request(path, 'GET', undefined, bearer(owner))).status, 200);
  assert.equal((await create()).status, 409);
  assert.equal((await ticket(renewedId)).status, 404);
  await query('trip', 'UPDATE trips SET archived_at=NULL WHERE id=$1', [trip.id]);
  pass('accept/revoke race has one winner, stable pagination and archived management is read-only');

  // Make ACK fail AFTER SMTP/SENT without adding a production failure hook.
  await query(
    'trip',
    `CREATE FUNCTION fail_invitation_ack() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.status='PENDING' AND OLD.delivery_token_ciphertext IS NOT NULL AND NEW.delivery_token_ciphertext IS NULL THEN RAISE EXCEPTION 'test ack outage'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_invitation_ack BEFORE UPDATE ON invitations FOR EACH ROW EXECUTE FUNCTION fail_invitation_ack()`,
  );
  const ackEmail = `ack-${randomUUID()}@example.test`;
  let ackId;
  try {
    const ackInvite = await create('EMAIL', ackEmail);
    ackId = ackInvite.body.data.invitation.id;
    await mail(ackEmail);
    await waitFor(
      async () =>
        (
          await query(
            'automation',
            "SELECT 1 FROM notification_deliveries WHERE delivery_key=$1 AND status='SENT' AND last_error='ACK_FAILED'",
            [`invitation:${ackId}:1`],
          )
        ).length === 1,
    );
  } finally {
    await query(
      'trip',
      'DROP TRIGGER fail_invitation_ack ON invitations; DROP FUNCTION fail_invitation_ack()',
    );
  }
  await query(
    'automation',
    'UPDATE notification_deliveries SET next_attempt_at=clock_timestamp() WHERE delivery_key=$1',
    [`invitation:${ackId}:1`],
  );
  await sent(ackId);
  assert.equal((await mail(ackEmail)).count, 1);
  assert.equal((await inviteRow(ackId)).delivery_token_ciphertext, null);
  pass('SENT survives ACK outage; ACK retry clears cipher without resending SMTP');

  await docker(['stop', 'mailpit']);
  const retryEmail = `retry-${randomUUID()}@example.test`;
  let retryId;
  try {
    const retryInvite = await create('EMAIL', retryEmail);
    retryId = retryInvite.body.data.invitation.id;
    await waitFor(
      async () =>
        (
          await query(
            'automation',
            "SELECT 1 FROM notification_deliveries WHERE delivery_key=$1 AND status='PENDING' AND attempt_count>0",
            [`invitation:${retryId}:1`],
          )
        ).length === 1,
    );
  } finally {
    await startService('mailpit');
  }
  await query(
    'automation',
    'UPDATE notification_deliveries SET next_attempt_at=clock_timestamp() WHERE delivery_key=$1',
    [`invitation:${retryId}:1`],
  );
  await mail(retryEmail);
  await sent(retryId);
  pass('SMTP outage retains pending delivery and recovery sends successfully');
  await docker(['stop', 'rabbitmq']);
  const brokerEmail = `broker-${randomUUID()}@example.test`;
  let brokerId;
  try {
    const brokerInvite = await create('EMAIL', brokerEmail);
    assert.equal(brokerInvite.status, 201);
    brokerId = brokerInvite.body.data.invitation.id;
    assert.equal(
      (await write(`${path}/${brokerId}/resend`, owner, { expected_version: 1 })).status,
      200,
    );
    assert.equal(
      (
        await query(
          'trip',
          "SELECT 1 FROM outbox_events WHERE aggregate_id=$1 AND status='PENDING'",
          [brokerId],
        )
      ).length,
      2,
    );
  } finally {
    await startService('rabbitmq');
  }
  const brokerMail = await mail(brokerEmail);
  assert.equal(brokerMail.count, 1);
  await waitFor(
    async () =>
      (
        await query(
          'automation',
          "SELECT 1 FROM notification_deliveries WHERE delivery_key=$1 AND status='SENT'",
          [`invitation:${brokerId}:2`],
        )
      ).length === 1,
  );
  assert.equal(
    (
      await query('automation', 'SELECT 1 FROM notification_deliveries WHERE delivery_key=$1', [
        `invitation:${brokerId}:1`,
      ])
    ).length,
    0,
  );
  pass('Trip outbox survives broker outage; stale version event does not send the rotated token');

  const rpc = new TripClient(`127.0.0.1:${ports.tripGrpc}`, secrets.GATEWAY_TRIP_SECRET);
  try {
    await assert.rejects(
      rpc.call('GetInvitationDelivery', { invitation_id: retryId }, randomUUID()),
      (error) => error.code === 7,
    );
  } finally {
    rpc.close();
  }
  const connection = await amqp.connect(brokerUrl());
  const channel = await connection.createChannel();
  try {
    const row = (
      await query(
        'trip',
        "SELECT * FROM outbox_events WHERE event_type='MemberInvited' AND aggregate_id=$1",
        [emailId],
      )
    )[0];
    const event = Object.fromEntries(
      [
        'event_id',
        'event_type',
        'schema_version',
        'producer',
        'aggregate_type',
        'aggregate_id',
        'aggregate_version',
        'correlation_id',
        'causation_id',
        'operation_id',
        'trip_id',
        'actor_user_id',
        'system_actor',
        'payload',
      ].map((key) => [key, row[key]]),
    );
    event.occurred_at = row.occurred_at.toISOString();
    channel.publish('wolfari.events.v1', 'MemberInvited', Buffer.from(JSON.stringify(event)), {
      persistent: true,
    });
    channel.sendToQueue(
      'wolfari.automation.invitations.v1',
      Buffer.from('{"event_type":"Unknown"}'),
      { persistent: true },
    );
    await waitFor(
      async () =>
        (await channel.checkQueue('wolfari.automation.invitations.v1.dlq')).messageCount >= 1,
    );
    await waitFor(
      async () =>
        (await channel.checkQueue('wolfari.automation.invitations.v1')).messageCount === 0,
    );
    const consumed = await query(
      'automation',
      "SELECT result FROM inbox_events WHERE consumer_name='AutomationInvitations' AND event_id=$1",
      [event.event_id],
    );
    assert.equal(consumed.length, 1);
    assert.equal(consumed[0].result.occurred_at_ms, row.occurred_at.getTime());
  } finally {
    await channel.close();
    await connection.close();
  }
  pass('caller capabilities, original invitation timestamp across replay, dedupe and unknown-contract DLQ');

  const privateData = JSON.stringify(
    await query('automation', 'SELECT private_context FROM notification_deliveries'),
  );
  const receipts = JSON.stringify(
    await query('trip', 'SELECT outcome,command_payload FROM trip_operations'),
  );
  const events = JSON.stringify(await query('trip', 'SELECT payload FROM outbox_events'));
  const audits = JSON.stringify(await query('trip', 'SELECT details FROM trip_audit_logs'));
  for (const value of tokens)
    for (const output of [
      privateData,
      receipts,
      events,
      audits,
      ...children.map((child) => child.output),
    ])
      assert(!output.includes(value), 'secret leaked outside RPC/email/create response');
  assert.equal((await fetch(`http://127.0.0.1:${automationPort}/health/invitations`)).status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${ports.trip}/health/dependencies`)).status, 200);
  await query('trip', 'UPDATE trips SET deleted_at=clock_timestamp() WHERE id=$1', [trip.id]);
  assert.equal((await request(path, 'GET', undefined, bearer(owner))).status, 404);
  assert.equal((await write(path, owner, body, key)).status, 404);
  assert.equal((await ticket(renewedId)).status, 404);
  pass('safe diagnostics, secret-free persistence/logging and deleted-trip masking');
}
