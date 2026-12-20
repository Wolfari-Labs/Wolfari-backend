import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const sharp = createRequire(
  new URL('../apps/trip-workspace-service/package.json', import.meta.url),
)('sharp');
const {
  DresscodeRankingService,
} = require('../apps/travel-intelligence-service/dist/dresscode/dresscode-ranking.service.js');
const {
  DresscodeService,
} = require('../apps/trip-workspace-service/dist/dresscode/dresscode.service.js');
const {
  DresscodeNotificationContextService,
} = require('../apps/trip-workspace-service/dist/dresscode-notification-context.js');
const {
  DresscodeNotificationRepository,
} = require('../apps/automation-service/dist/dresscode-notification/dresscode-notification.repository.js');

/** Real Gateway → Trip → Travel + isolated PostgreSQL/RabbitMQ acceptance checks. */
export async function runDresscodeWorkflowScenarios({
  request,
  query,
  transaction,
  bearer,
  tripBody,
  pass,
  users,
  waitFor,
}) {
  const rankingService = new DresscodeRankingService(
    {
      query: async (sql, args) => ({ rows: await query('travel', sql, args) }),
      withTransaction: (work) => transaction('travel', work),
    },
    {
      lookup: async () => {
        throw new Error('Unexpected weather without coordinates');
      },
    },
  );
  const storedCatalogue = await rankingService.rank({
    scope_type: 'ACTIVITY',
    target_id: 'catalogue-check',
    activities: [
      {
        id: 'catalogue-check',
        category: 'museum',
        activity_type: 'MUSEUM',
        plan_date: null,
        environment: 'UNKNOWN',
      },
    ],
  });
  assert.equal(storedCatalogue.status, 'READY');
  pass('Travel ranking loads seeded PostgreSQL colors, sources, evidence and approved model');
  const { owner, member, outsider, late } = users;
  const created = await request(
    '/api/v1/trips',
    'POST',
    tripBody('Dresscode workflow'),
    bearer(owner),
  );
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const trip = created.body.data;
  const root = `/api/v1/trips/${trip.id}`;
  const api = `${root}/dresscode`;
  let version = trip.plan_version;
  const check = (response, status) =>
    assert.equal(response.status, status, JSON.stringify(response.body));
  async function snapshotDresscodeState(tripId) {
    return (
      await query(
        'trip',
        `SELECT jsonb_build_object(
          'versions',(SELECT jsonb_build_object('plan_version',plan_version,'export_revision',export_revision)
            FROM trips WHERE id=$1),
          'proposals',(SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]'::jsonb)
            FROM dresscode_proposals p WHERE p.trip_id=$1),
          'options',(SELECT coalesce(jsonb_agg(to_jsonb(o) ORDER BY o.id),'[]'::jsonb)
            FROM dresscode_options o JOIN dresscode_proposals p ON p.id=o.proposal_id WHERE p.trip_id=$1),
          'polls',(SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]'::jsonb)
            FROM dresscode_polls p WHERE p.trip_id=$1),
          'votes',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY v.poll_id,v.member_id),'[]'::jsonb)
            FROM dresscode_votes v JOIN dresscode_polls p ON p.id=v.poll_id WHERE p.trip_id=$1),
          'decisions',(SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.id),'[]'::jsonb)
            FROM dresscode_decisions d WHERE d.trip_id=$1),
          'manual',(SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.id),'[]'::jsonb)
            FROM dress_codes d WHERE d.trip_id=$1),
          'typed_proposals',(SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]'::jsonb)
            FROM dresscode_v11_proposals p WHERE p.trip_id=$1),
          'typed_options',(SELECT coalesce(jsonb_agg(to_jsonb(o) ORDER BY o.id),'[]'::jsonb)
            FROM dresscode_v11_options o WHERE o.trip_id=$1),
          'typed_rounds',(SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb)
            FROM dresscode_v11_rounds r WHERE r.trip_id=$1),
          'typed_votes',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY v.poll_id,v.member_id,v.attribute),'[]'::jsonb)
            FROM dresscode_v11_votes v WHERE v.trip_id=$1),
          'typed_decisions',(SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.id),'[]'::jsonb)
            FROM dresscode_v11_decisions d WHERE d.trip_id=$1),
          'typed_media',(SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.id),'[]'::jsonb)
            FROM dresscode_v11_media_assets m WHERE m.trip_id=$1),
          'recommendations',(SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb)
            FROM dresscode_recommendations r WHERE r.trip_id=$1),
          'receipts',(SELECT coalesce(jsonb_agg(to_jsonb(o) ORDER BY o.operation_id),'[]'::jsonb)
            FROM trip_operations o WHERE o.trip_id=$1),
          'audit',(SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.id),'[]'::jsonb)
            FROM trip_audit_logs a WHERE a.trip_id=$1),
          'outbox_ids',(SELECT coalesce(jsonb_agg(event_id ORDER BY event_id),'[]'::jsonb)
            FROM outbox_events WHERE trip_id=$1)
        ) AS state`,
        [tripId],
      )
    )[0].state;
  }
  async function send(path, body = {}, options = {}) {
    const { user = owner, method = 'POST', key = randomUUID() } = options;
    const expected = Object.hasOwn(options, 'expected') ? options.expected : version;
    const response = await request(
      path,
      method,
      { ...(expected === undefined ? {} : { expected_plan_version: expected }), ...body },
      { ...bearer(user), 'idempotency-key': key, 'x-correlation-id': key },
    );
    if (response.status < 300 && response.body.data.plan_version)
      version = response.body.data.plan_version;
    return response;
  }
  const action = (suffix, body, options) => send(`${api}/${suffix}`, body, options);
  const read = async (user = owner) => {
    const response = await request(`${api}?schema_version=2`, 'GET', undefined, bearer(user));
    check(response, 200);
    assert.equal(response.body.data.schema_version, 2);
    version = response.body.data.plan_version;
    return response.body.data;
  };
  const addMember = async (user) =>
    (
      await query(
        'trip',
        "INSERT INTO trip_members(trip_id,user_id,role,joined_at) VALUES($1,$2,'MEMBER',clock_timestamp()) RETURNING id",
        [trip.id, user.id],
      )
    )[0].id;
  const memberId = await addMember(member);
  check(await request(`${api}?schema_version=2`, 'GET', undefined, bearer(outsider)), 404);
  const activity = await send(`${root}/activities`, {
    title: 'Bảo tàng',
    activity_type: 'MUSEUM',
    position: 0,
  });
  check(activity, 201);
  const activityId = activity.body.data.id;
  const directWorkflow = new DresscodeService(
    {
      query: async (sql, args) => ({ rows: await query('trip', sql, args) }),
      withTransaction: (work) => transaction('trip', work),
    },
    {
      rankDresscode: async (rpc) => ({
        result_json: JSON.stringify(await rankingService.rank(JSON.parse(rpc.context_json))),
      }),
    },
    { get: () => undefined },
  );
  const directRecommendation = await directWorkflow.execute({
    action: 'RECOMMEND',
    actorUserId: owner.id,
    tripId: trip.id,
    operationId: randomUUID(),
    correlationId: randomUUID(),
    payload: { scope_type: 'ACTIVITY', target_id: activityId },
  });
  assert.equal(directRecommendation.status, 'READY');
  const unplanned = await action(
    'recommendations',
    { scope_type: 'ACTIVITY', target_id: activityId },
    { expected: undefined },
  );
  check(unplanned, 201);
  assert.equal(unplanned.body.data.status, 'READY');
  assert(unplanned.body.data.missing_data.some((item) => String(item).includes('SCHEDULE')));
  const start = new Date(new Date(trip.start_at).getTime() + 3600_000).toISOString();
  const end = new Date(new Date(start).getTime() + 3600_000).toISOString();
  check(
    await send(
      `${root}/activities/${activityId}`,
      { starts_at: start, ends_at: end },
      { method: 'PATCH' },
    ),
    200,
  );
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: trip.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(start));
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: trip.timezone,
      hour: 'numeric',
      hourCycle: 'h23',
    }).format(new Date(start)),
  );
  const session = hour < 12 ? 'MORNING' : hour < 18 ? 'AFTERNOON' : 'EVENING';
  const key = randomUUID();
  const recBody = { scope_type: 'DAY', plan_date: date };
  const recommendation = await action('recommendations', recBody, { expected: undefined, key });
  check(recommendation, 201);
  assert.equal(recommendation.body.data.status, 'READY');
  assert.equal(recommendation.body.data.primary_color.hex, '#111111');
  assert(recommendation.body.data.alternatives.length <= 2);
  assert(recommendation.body.data.evidence_sources.length);
  const replay = await action('recommendations', recBody, { expected: undefined, key });
  check(replay, 201);
  assert.deepEqual(replay.body.data, recommendation.body.data);
  check(await action('recommendations', { scope_type: 'TRIP' }, { expected: undefined, key }), 409);
  check(
    await action(
      'recommendations',
      {
        scope_type: 'TRIP',
        model_version: 'unknown-model',
      },
      { expected: undefined },
    ),
    400,
  );
  check(
    await action(
      'recommendations',
      {
        scope_type: 'TRIP',
        activities: [{ id: activityId, category: 'beach' }],
      },
      { expected: undefined },
    ),
    400,
  );
  check(
    await action(
      'recommendations',
      {
        scope_type: 'TRIP',
        constraints: [
          {
            type: 'REQUIRED_COLOR',
            color_id: 'white',
            verified: true,
            source_url: 'https://example.org/event',
          },
          {
            type: 'FORBIDDEN_COLOR',
            color_id: 'white',
            verified: true,
            source_url: 'https://example.org/event',
          },
        ],
      },
      { expected: undefined },
    ),
    201,
  );
  pass(
    'Dresscode recommendations use stored activities, neutral missing schedule, source metadata and replay receipts',
  );

  const challenge = await action(
    'feedback/challenges',
    { recommendation_id: recommendation.body.data.recommendation_id },
    { expected: undefined, user: member },
  );
  check(challenge, 201);
  const displayed = challenge.body.data.choices;
  assert(Array.isArray(displayed) && displayed.length === 2, JSON.stringify(challenge.body));
  const feedbackKey = randomUUID();
  const feedbackBody = {
    trip_id: trip.id,
    challenge_id: challenge.body.data.challenge_id ?? challenge.body.data.id,
    chosen_color_id: displayed[0].id,
  };
  const feedback = await send('/api/v1/dresscode/feedback/pairwise', feedbackBody, {
    expected: undefined,
    user: member,
    key: feedbackKey,
  });
  check(feedback, 201);
  const sameFeedback = await send('/api/v1/dresscode/feedback/pairwise', feedbackBody, {
    expected: undefined,
    user: member,
    key: feedbackKey,
  });
  check(sameFeedback, 201);
  assert.deepEqual(sameFeedback.body.data, feedback.body.data);
  const storedFeedback = (
    await query(
      'trip',
      'SELECT participant_hash,context_snapshot FROM dresscode_pairwise_feedback WHERE trip_id=$1',
      [trip.id],
    )
  )[0];
  assert.match(storedFeedback.participant_hash, /^[a-f0-9]{64}$/);
  assert(!JSON.stringify(storedFeedback.context_snapshot).includes(member.id));
  pass(
    'Pairwise feedback binds a randomized server challenge and stores pseudonymous context with idempotency',
  );

  const colors = [
    { label: 'Trắng', colors: [{ id: 'white', name_vi: 'Trắng', hex: '#FFFFFF' }] },
    { label: 'Đen', colors: [{ id: 'black', name_vi: 'Đen', hex: '#111111' }] },
  ];
  const typed = (suffix, body, options) => action(suffix, { schema_version: 2, ...body }, options);
  const conflict = (response, reason) => {
    check(response, 409);
    assert.equal(response.body.error.details?.reason, reason, JSON.stringify(response.body));
  };
  const findProposal = (state, id) => {
    const item = state.proposals.find((p) => p.id === id);
    assert(item, `Missing proposal ${id}`);
    return item;
  };
  const colorQuestion = (mediaId) => ({
    attribute: 'COLOR',
    options: colors.map(({ label, colors: [color] }, index) => ({
      label,
      value: { mode: 'FIXED', primary_color: { name_vi: color.name_vi, hex: color.hex } },
      media_ids: index === 0 && mediaId ? [mediaId] : [],
    })),
  });
  const garmentQuestion = {
    attribute: 'GARMENT',
    options: ['Áo dài', 'Áo nhóm'].map((name) => ({
      label: name,
      value: { mode: 'REQUIRED', name, accepted_variants: [] },
    })),
  };
  const draft = (scope, title, questions = [colorQuestion()]) => ({
    ...scope,
    title,
    required_attributes: questions.map((question) => question.attribute),
    questions,
  });
  async function proposal(scope, title, questions) {
    const response = await typed('proposals', draft(scope, title, questions));
    check(response, 201);
    return findProposal(await read(), response.body.data.proposal_id);
  }
  const selections = (item, index) =>
    Object.fromEntries(item.questions.map((q) => [q.attribute, q.options[index].id]));
  const decide = (item, index, scopeVersion, direct = false, options) =>
    typed(
      'decisions',
      {
        proposal_id: item.id,
        selections: selections(item, index),
        expected_scope_version: scopeVersion,
        direct,
      },
      options,
    );
  const roundOf = (state, item) => findProposal(state, item.id).rounds.at(-1);
  async function open(item) {
    const response = await typed('polls', {
      proposal_id: item.id,
      closes_at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    check(response, 201);
    const round = roundOf(await read(), item);
    assert.equal(round.id, response.body.data.poll_id);
    assert.equal(round.status, 'OPEN');
    if (item.base_decision_id) {
      // Opening a replacement ignores the one-hour deadline supplied by this client.
      const duration = Date.parse(round.closes_at) - Date.parse(round.opened_at);
      assert(
        Math.abs(duration - 86_400_000) < 5_000,
        `Unexpected replacement duration: ${duration}`,
      );
    }
    return round;
  }
  function cast(round, user, index, key = randomUUID()) {
    const answers = Object.entries(selections(round, index)).map(([attribute, option_id]) => ({
      attribute,
      option_id,
    }));
    return typed(
      `polls/${round.id}/vote`,
      { answers },
      { method: 'PUT', user, expected: undefined, key },
    );
  }
  // Only the disposable Trip database can use this fixture. Move the published deadline
  // past all recorded ballots and membership changes, then let the real LIST command close it.
  async function expire(round) {
    await transaction('trip', async (client) => {
      await client.query(
        'ALTER TABLE dresscode_v11_rounds DISABLE TRIGGER dresscode_v11_round_lifecycle',
      );
      const result = await client.query(
        `UPDATE dresscode_v11_rounds r SET closes_at=date_trunc('milliseconds',
           greatest(clock_timestamp(),r.opened_at,
             (SELECT max(updated_at) FROM dresscode_v11_votes WHERE poll_id=r.id),
             (SELECT max(greatest(joined_at,left_at)) FROM trip_members WHERE trip_id=r.trip_id))
           + interval '10 milliseconds')
         WHERE r.id=$1 AND r.trip_id=$2 AND r.status='OPEN'`,
        [round.id, trip.id],
      );
      assert.equal(result.rowCount, 1);
      await client.query(
        'ALTER TABLE dresscode_v11_rounds ENABLE TRIGGER dresscode_v11_round_lifecycle',
      );
    });
    await waitFor(
      async () =>
        (
          await query(
            'trip',
            'SELECT clock_timestamp() >= closes_at AS due FROM dresscode_v11_rounds WHERE id=$1',
            [round.id],
          )
        )[0].due,
      5_000,
    );
  }
  // A VM clock correction can put LIST before the deadline even after the DB
  // first reports it as due. Retry only an OPEN response for this exact round.
  async function readClosedRound(item, round) {
    const limit = performance.now() + 5_000;
    for (;;) {
      const snapshot = await read();
      const current = roundOf(snapshot, item);
      assert.equal(current.id, round.id);
      if (current.status !== 'OPEN' || performance.now() >= limit) {
        assert.equal(current.status, 'CLOSED');
        return snapshot;
      }
      await delay(100);
    }
  }
  const active = (state, key) => state.decisions.find((d) => d.scope_key === key && d.active);
  const effective = (state) => state.effective_by_activity[activityId];
  const expectColor = (state, item, index) => {
    const { color } = effective(state);
    assert.equal(color.source.scope_key, item.scope_key);
    assert.equal(color.source.provenance.option_id, selections(item, index).COLOR);
    assert.equal(color.rule.primary_color.hex, colors[index].colors[0].hex);
  };

  const legacyBody = { scope_type: 'TRIP', title: 'Màu nhóm', options: colors };
  const beforeLegacy = await snapshotDresscodeState(trip.id);
  conflict(await action('proposals', legacyBody), 'TYPED_DRESSCODE_REQUIRED');
  check(await action('proposals', { ...legacyBody, schema_version: 1 }), 400);
  assert.deepEqual(await snapshotDresscodeState(trip.id), beforeLegacy);
  pass('The Gateway rejects obsolete schema-1 writes without proposals, audit rows or receipts');

  const image = await sharp({
    create: { width: 40, height: 30, channels: 3, background: '#FFFFFF' },
  })
    .png()
    .toBuffer();
  const imageForm = new FormData();
  imageForm.append('file', new Blob([image], { type: 'image/png' }), 'dresscode.png');
  const uploadedImage = await request(`${api}/media`, 'POST', imageForm, bearer(owner));
  check(uploadedImage, 201);
  const mediaId = uploadedImage.body.data.media_id;
  assert.equal(mediaId, uploadedImage.body.data.image_id);
  const imageFor = (user) => request(`${api}/media/${mediaId}`, 'GET', undefined, bearer(user));
  check(await imageFor(member), 404);
  const tripProposal = await proposal({ scope_type: 'TRIP' }, 'Màu nhóm', [colorQuestion(mediaId)]);
  assert.deepEqual(tripProposal.questions[0].options[0].media_ids, [mediaId]);
  assert(!JSON.stringify(tripProposal).includes('dress-images/'));
  const proposalImage = await imageFor(member);
  check(proposalImage, 200);
  assert.equal((await sharp(proposalImage.body).metadata()).format, 'jpeg');
  check(await imageFor(outsider), 404);
  pass(
    'Typed media remains private while staged and becomes readable only by current Trip members',
  );

  const firstKey = randomUUID();
  const firstVersion = version;
  check(await decide(tripProposal, 0, 0, true, { user: member }), 403);
  const firstDecision = await decide(tripProposal, 0, 0, true, { key: firstKey });
  check(firstDecision, 201);
  const afterFirst = await snapshotDresscodeState(trip.id);
  const firstReplay = await decide(tripProposal, 0, 0, true, {
    key: firstKey,
    expected: firstVersion,
  });
  check(firstReplay, 201);
  assert.deepEqual(firstReplay.body.data, firstDecision.body.data);
  check(await decide(tripProposal, 1, 0, true, { key: firstKey, expected: firstVersion }), 409);
  assert.deepEqual(await snapshotDresscodeState(trip.id), afterFirst);
  expectColor(await read(member), tripProposal, 0);
  const notificationContext = new DresscodeNotificationContextService({
    query: async (sql, args) => ({ rows: await query('trip', sql, args) }),
    withTransaction: (work) => transaction('trip', work),
  });
  const confirmedContext = await notificationContext.get({
    tripId: trip.id,
    sourceVersion: version,
  });
  assert(
    confirmedContext.notifications.some(
      (notice) => notice.type === 'DRESSCODE_CONFIRMED' && notice.recipient_ids.includes(owner.id),
    ),
  );
  const rollbackProbe = new Error('ROLLBACK_NOTIFICATION_PROBE');
  await assert.rejects(
    transaction('automation', async (client) => {
      const repository = new DresscodeNotificationRepository({
        withTransaction: (work) => work(client),
      });
      const event = {
        eventId: randomUUID(),
        tripId: trip.id,
        version,
        correlationId: randomUUID(),
        changedIds: [],
        deletedActivityIds: [],
        relevant: true,
        fingerprint: 'a'.repeat(64),
      };
      assert.equal(await repository.complete(event, confirmedContext.notifications), 'APPLIED');
      assert.equal(await repository.complete(event, confirmedContext.notifications), 'DUPLICATE');
      throw rollbackProbe;
    }),
    (error) => error === rollbackProbe,
  );
  const dayScope = { scope_type: 'DAY', plan_date: date };
  const activityScope = { scope_type: 'ACTIVITY', target_id: activityId };
  const dayProposal = await proposal(dayScope, 'Trang phục theo ngày', [
    colorQuestion(),
    garmentQuestion,
  ]);
  check(await decide(dayProposal, 1, 0, true), 201);
  let state = await read(member);
  expectColor(state, dayProposal, 1);
  const dayDecision = active(state, dayProposal.scope_key);
  assert.equal(effective(state).garment.source.decision_id, dayDecision.id);
  const sessionProposal = await proposal(
    { scope_type: 'SESSION', plan_date: date, session },
    'Theo buổi',
  );
  check(await decide(sessionProposal, 0, 0, true), 201);
  expectColor(await read(), sessionProposal, 0);
  const activityProposal = await proposal(activityScope, 'Theo hoạt động');
  check(await decide(activityProposal, 1, 0, true), 201);
  state = await read();
  expectColor(state, activityProposal, 1);
  assert.equal(effective(state).garment.source.decision_id, dayDecision.id);
  const original = active(state, activityProposal.scope_key);
  assert.equal(original.origins.COLOR, 'DIRECT');
  pass(
    'Typed owner decisions replay once and resolve ACTIVITY > SESSION > DAY > TRIP per attribute',
  );

  conflict(
    await typed('proposals', draft(activityScope, 'Thiếu bản gốc')),
    'DRESSCODE_SCOPE_OCCUPIED',
  );
  const replaceScope = { ...activityScope, base_decision_id: original.id };
  const nextProposal = await proposal(replaceScope, 'Bản thay thế');
  assert.notEqual(nextProposal.id, activityProposal.id);
  conflict(await decide(nextProposal, 0, 1, true), 'REQUIRES_REVOTE');
  conflict(await typed('proposals', draft(replaceScope, 'Bản trùng')), 'REPLACEMENT_PENDING');
  const round = await open(nextProposal);
  const pollVersion = version;
  const pollId = round.id;
  const beforeOldCommands = await snapshotDresscodeState(trip.id);
  conflict(
    await action('polls', { proposal_id: nextProposal.id, closes_at: round.closes_at }),
    'TYPED_DRESSCODE_REQUIRED',
  );
  conflict(
    await action(
      `polls/${pollId}/vote`,
      { option_id: selections(round, 0).COLOR },
      {
        method: 'PUT',
        user: member,
        expected: undefined,
      },
    ),
    'TYPED_DRESSCODE_REQUIRED',
  );
  conflict(
    await action('decisions', {
      proposal_id: nextProposal.id,
      option_id: selections(round, 0).COLOR,
      expected_scope_version: 1,
    }),
    'TYPED_DRESSCODE_REQUIRED',
  );
  assert.deepEqual(await snapshotDresscodeState(trip.id), beforeOldCommands);
  await assert.rejects(
    query('trip', "UPDATE dresscode_v11_options SET label='Changed' WHERE id=$1", [
      selections(round, 0).COLOR,
    ]),
    (error) => error.code === '23514',
  );
  await assert.rejects(
    query(
      'trip',
      "UPDATE dresscode_v11_rounds SET closes_at=closes_at+interval '1 second' WHERE id=$1",
      [pollId],
    ),
    (error) => error.code === '23514',
  );
  const lateId = await addMember(late);
  const pollContext = await notificationContext.get({
    tripId: trip.id,
    sourceVersion: pollVersion,
  });
  const openNotice = pollContext.notifications.find(
    (notice) => notice.type === 'DRESSCODE_POLL_OPENED',
  );
  assert.deepEqual(openNotice.recipient_ids.sort(), [owner.id, member.id, late.id].sort());
  check(await cast(round, outsider, 0), 404);
  check(await cast(round, late, 0), 200);
  const voteKey = randomUUID();
  const vote = await cast(round, member, 0, voteKey);
  check(vote, 200);
  const voteReplay = await cast(round, member, 0, voteKey);
  check(voteReplay, 200);
  assert.deepEqual(voteReplay.body.data, vote.body.data);
  check(await cast(round, member, 1, voteKey), 409);
  check(await cast(round, member, 1), 200);
  check(await cast(round, owner, 0), 200);
  state = await read(member);
  const live = roundOf(state, nextProposal);
  assert.equal(live.all_voted, true);
  assert.equal(live.tally.COLOR.total_votes, 3);
  assert.deepEqual(live.my_answers, selections(round, 1));
  assert.equal(live.tally.COLOR.counts[selections(round, 1).COLOR], 1);
  const frozen = await typed(
    `proposals/${nextProposal.id}`,
    {
      ...draft(replaceScope, 'Sửa giữa poll'),
      expected_version: findProposal(state, nextProposal.id).version,
    },
    { method: 'PATCH' },
  );
  conflict(frozen, 'QUESTION_LOCKED');
  conflict(await typed(`polls/${pollId}/close`, {}), 'REPLACEMENT_VOTE_OPEN');
  conflict(await decide(nextProposal, 0, 1), 'REPLACEMENT_VOTE_OPEN');
  expectColor(await read(), activityProposal, 1);
  await query(
    'trip',
    "UPDATE trip_members SET left_at=clock_timestamp(),left_reason='LEFT' WHERE id=$1",
    [memberId],
  );
  check(await imageFor(member), 404);
  check(await cast(round, member, 1), 404);
  assert.equal(
    (
      await notificationContext.get({
        tripId: trip.id,
        sourceId: openNotice.source_id,
        recipientUserId: member.id,
      })
    ).allowed,
    false,
  );
  await expire(round);
  state = await readClosedRound(nextProposal, round);
  const closed = roundOf(state, nextProposal);
  assert.equal(closed.status, 'CLOSED');
  assert.equal(closed.cutoff_at, closed.closes_at);
  assert.equal(closed.tally.COLOR.total_votes, 2);
  assert.equal(closed.tally.COLOR.counts[selections(round, 1).COLOR], 0);
  assert(closed.tally.COLOR.eligible_member_ids.includes(lateId));
  assert(!closed.tally.COLOR.eligible_member_ids.includes(memberId));
  const replacementVote = findProposal(state, nextProposal.id).replacement_vote;
  assert.equal(replacementVote.eligible_voter_count, 2);
  assert.equal(replacementVote.required_votes, 2);
  assert.equal(replacementVote.support_count, 2);
  assert.equal(replacementVote.has_majority, true);
  expectColor(state, activityProposal, 1);
  conflict(await decide(nextProposal, 1, 1), 'REPLACEMENT_MAJORITY_REQUIRED');
  check(await decide(nextProposal, 0, 1), 201);
  state = await read();
  expectColor(state, nextProposal, 0);
  const replacement = active(state, activityProposal.scope_key);
  assert.equal(replacement.superseded_id, original.id);
  assert.equal(replacement.origins.COLOR, 'POLL');
  assert.equal(replacement.scope_version, 2);
  const retired = await notificationContext.get({ tripId: trip.id, sourceVersion: version });
  assert(retired.cancelled_source_ids.includes(openNotice.source_id));
  pass(
    'Replacement polls enforce immutable options, current voters, ballot replay, the full deadline and a strict majority',
  );

  const empty = await proposal(
    { scope_type: 'TRIP', base_decision_id: firstDecision.body.data.id },
    'Không phiếu',
  );
  const emptyPoll = await open(empty);
  await expire(emptyPoll);
  const beforePreview = await snapshotDresscodeState(trip.id);
  const preview = await request(
    `${api}/clothing-notices/preview`,
    'POST',
    activityScope,
    bearer(owner),
  );
  check(preview, 200);
  assert.equal(preview.body.data.rule_version, '2.1');
  assert.equal(preview.body.data.plan_version, version);
  assert.equal(preview.body.data.by_activity[0].activity_id, activityId);
  assert.deepEqual(await snapshotDresscodeState(trip.id), beforePreview);
  assert.equal(beforePreview.typed_rounds.find((p) => p.id === emptyPoll.id).status, 'OPEN');
  pass(
    'Clothing preview leaves expired rounds, decisions, ballots, manual text, receipts, audit and revisions unchanged',
  );
  state = await readClosedRound(empty, emptyPoll);
  assert.equal(roundOf(state, empty).status, 'CLOSED');
  assert.equal(roundOf(state, empty).tally.COLOR.total_votes, 0);
  conflict(await decide(empty, 0, 1), 'MISSING_QUESTION_RESULT');
  assert.equal(active(await read(), 'TRIP').id, firstDecision.body.data.id);

  const tie = await proposal({ ...dayScope, base_decision_id: dayDecision.id }, 'Hòa phiếu', [
    colorQuestion(),
    garmentQuestion,
  ]);
  const tiePoll = await open(tie);
  check(
    await typed(
      `polls/${tiePoll.id}/vote`,
      {
        answers: [{ attribute: 'COLOR', option_id: selections(tiePoll, 0).COLOR }],
      },
      { method: 'PUT', expected: undefined },
    ),
    400,
  );
  check(await cast(tiePoll, owner, 0), 200);
  check(await cast(tiePoll, late, 1), 200);
  await expire(tiePoll);
  state = await readClosedRound(tie, tiePoll);
  assert.equal(roundOf(state, tie).tally.COLOR.tied, true);
  assert.equal(roundOf(state, tie).tally.GARMENT.tied, true);
  assert.equal(findProposal(state, tie.id).replacement_vote.has_majority, false);
  check(await typed('decisions', { proposal_id: tie.id, expected_scope_version: 1 }), 400);
  conflict(await decide(tie, 0, 1), 'REPLACEMENT_MAJORITY_REQUIRED');
  assert.equal(active(await read(), dayProposal.scope_key).id, dayDecision.id);

  // First-time polls can close early after complete participation. Either tied winner can
  // be selected, but concurrent confirmations must still create only one active version.
  const tomorrow = new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
  const initial = await proposal({ scope_type: 'DAY', plan_date: tomorrow }, 'Đồng thời');
  const initialPoll = await open(initial);
  check(await cast(initialPoll, owner, 0), 200);
  check(await typed(`polls/${initialPoll.id}/close`, {}), 409);
  check(await cast(initialPoll, late, 1), 200);
  check(await typed(`polls/${initialPoll.id}/close`, {}), 200);
  const initialResult = roundOf(await read(), initial);
  assert.equal(initialResult.status, 'CLOSED');
  assert.equal(initialResult.tally.COLOR.tied, true);
  const simultaneousVersion = version;
  const concurrent = await Promise.all(
    [0, 1].map((index) => decide(initial, index, 0, false, { expected: simultaneousVersion })),
  );
  assert.deepEqual(concurrent.map((r) => r.status).sort(), [201, 409]);
  const winners = (await read()).decisions.filter(
    (d) => d.scope_key === initial.scope_key && d.active,
  );
  assert.equal(winners.length, 1);
  assert.equal(winners[0].id, concurrent.find((r) => r.status === 201).body.data.id);
  pass(
    'No votes and tied replacements preserve existing decisions. Concurrent initial confirmations produce one winner',
  );

  check(
    await send(
      `${root}/activities/${activityId}`,
      {
        starts_at: new Date(new Date(start).getTime() + 86_400_000).toISOString(),
        ends_at: new Date(new Date(end).getTime() + 86_400_000).toISOString(),
      },
      { method: 'PATCH' },
    ),
    200,
  );
  state = await read();
  expectColor(state, nextProposal, 0);
  assert.equal(effective(state).garment.mode, 'UNSET');
  const changedContext = await notificationContext.get({ tripId: trip.id, sourceVersion: version });
  assert(
    changedContext.notifications.some((notice) => notice.type === 'DRESSCODE_CONTEXT_CHANGED'),
  );
  const cancellation = await proposal(
    { ...activityScope, base_decision_id: replacement.id },
    'Sẽ bị hủy',
  );
  const cancellationPoll = await open(cancellation);
  check(
    await send(`${root}/activities/${activityId}`, { confirmed: true }, { method: 'DELETE' }),
    200,
  );
  state = await read();
  assert.equal(roundOf(state, cancellation).id, cancellationPoll.id);
  assert.equal(roundOf(state, cancellation).status, 'CANCELLED');
  assert.equal(findProposal(state, cancellation.id).status, 'CANCELLED');
  const history = state.decisions.filter((d) => d.scope_key === activityProposal.scope_key);
  assert.equal(history.length, 2);
  assert(history.every((d) => !d.active && d.ended_at));
  assert.deepEqual(state.effective_by_activity, {});
  pass(
    'Rescheduling preserves activity decisions and alerts on changed inheritance. Deletion cancels polls and retains history',
  );

  try {
    await waitFor(
      async () =>
        (
          await query(
            'automation',
            "SELECT id FROM notifications WHERE trip_id=$1 AND user_id=$2 AND type='DRESSCODE_CONFIRMED'",
            [trip.id, owner.id],
          )
        ).length > 0,
      25000,
    );
  } catch (error) {
    console.error('Dresscode notification diagnostics', {
      outbox: await query(
        'trip',
        'SELECT event_type,status,last_error,count(*)::integer AS count FROM outbox_events WHERE trip_id=$1 GROUP BY event_type,status,last_error',
        [trip.id],
      ),
      inbox: await query(
        'automation',
        'SELECT consumer_name,event_type,count(*)::integer AS count FROM inbox_events GROUP BY consumer_name,event_type',
      ),
      notices: await query(
        'automation',
        'SELECT type,status,count(*)::integer AS count FROM notifications WHERE trip_id=$1 GROUP BY type,status',
        [trip.id],
      ),
    });
    throw error;
  }
  const notices = await query(
    'automation',
    'SELECT dedupe_key,count(*)::integer AS n FROM notifications WHERE trip_id=$1 GROUP BY dedupe_key',
    [trip.id],
  );
  assert(notices.length);
  assert(notices.every((notice) => notice.n === 1));
  pass(
    'PlanUpdated reaches the dedicated Automation consumer and creates deduplicated in-app notifications',
  );

  await query('trip', 'UPDATE trips SET archived_at=clock_timestamp() WHERE id=$1', [trip.id]);
  const archived = await read();
  assert.deepEqual(archived.permissions, { can_edit: false, can_confirm: false, can_vote: false });
  const unusedScope = { scope_type: 'SESSION', plan_date: tomorrow, session };
  check(await typed('proposals', draft(unusedScope, 'Archived')), 409);
  pass('Archived trips allow historical reads and reject dresscode mutations');

  // These trusted server-side snapshots belong only to this isolated harness. No external
  // POI/Weather request is needed, so acceptance does not depend on a live provider.
  const noticeCreated = await request(
    '/api/v1/trips',
    'POST',
    tripBody('Clothing notices occurrences'),
    bearer(owner),
  );
  check(noticeCreated, 201);
  const noticeTrip = noticeCreated.body.data;
  const noticeApi = `/api/v1/trips/${noticeTrip.id}/dresscode/clothing-notices/preview`;
  await query(
    'trip',
    "INSERT INTO trip_members(trip_id,user_id,role,joined_at) VALUES($1,$2,'MEMBER',clock_timestamp())",
    [noticeTrip.id, member.id],
  );
  const locationRows = [];
  for (const category of ['temple', 'beach']) {
    locationRows.push(
      (
        await query(
          'trip',
          `INSERT INTO selected_locations(trip_id,provider,provider_place_id,name,metadata,source,fetched_at,created_by_user_id)
           VALUES($1,'GEOAPIFY',$2,$3,$4::jsonb,'PROVIDER',clock_timestamp(),$5) RETURNING id`,
          [
            noticeTrip.id,
            `clothing-fixture-${randomUUID()}`,
            category,
            JSON.stringify({ categories: [category] }),
            owner.id,
          ],
        )
      )[0],
    );
  }
  const occurrences = [];
  for (let position = 0; position < 3; position++) {
    occurrences.push(
      (
        await query(
          'trip',
          `INSERT INTO activities(trip_id,selected_location_id,title,activity_type,starts_at,ends_at,position,created_by_user_id)
           VALUES($1,$2,$3,'OTHER',$4,$5,$6,$7) RETURNING id`,
          [
            noticeTrip.id,
            locationRows[position === 0 ? 0 : 1].id,
            `Occurrence ${position}`,
            noticeTrip.start_at,
            new Date(Date.parse(noticeTrip.start_at) + 3600_000).toISOString(),
            position,
            owner.id,
          ],
        )
      )[0].id,
    );
  }
  await query(
    'trip',
    `INSERT INTO dress_codes(trip_id,scope_type,label,description,created_by_user_id)
     VALUES($1,'TRIP','Manual outfit','Giữ nguyên lưu ý do người tổ chức nhập',$2)`,
    [noticeTrip.id, owner.id],
  );
  const fixtureBefore = await snapshotDresscodeState(noticeTrip.id);
  const previewNotices = await request(noticeApi, 'POST', { scope_type: 'TRIP' }, bearer(member));
  check(previewNotices, 200);
  const byActivity = previewNotices.body.data.by_activity;
  assert.deepEqual(
    byActivity.map((item) => item.activity_id),
    occurrences,
  );
  assert.equal(byActivity[0].all[0].rule_id, 'C01_TEMPLE');
  assert.equal(byActivity[0].all[0].advice_type, 'DIRECT');
  for (const beach of byActivity.slice(1)) {
    assert.equal(beach.all[0].rule_id, 'A03_SWIM');
    assert.equal(beach.all[0].advice_type, 'CONDITIONAL');
    assert.match(beach.all[0].message, /^Nếu /);
    assert(beach.visible.length <= 3);
    assert.deepEqual(beach.all, [...beach.visible, ...beach.overflow]);
  }
  assert.deepEqual(
    previewNotices.body.data.shared_notices.find((item) => item.rule_id === 'A03_SWIM')
      .activity_ids,
    occurrences.slice(1),
  );
  assert.equal(previewNotices.body.data.advisories.length, 1);
  assert(
    previewNotices.body.data.by_activity.every((item) =>
      item.all.every((n) => n.weather_scope === null),
    ),
  );
  const subset = await request(
    noticeApi,
    'POST',
    {
      scope_type: 'DAY',
      plan_date: byActivity[0].day_key,
      activity_ids: occurrences.slice(1),
    },
    bearer(member),
  );
  check(subset, 200);
  assert.deepEqual(
    subset.body.data.by_activity.map((item) => item.activity_id),
    occurrences.slice(1),
  );
  assert.deepEqual(subset.body.data.advisories, []);
  check(await request(noticeApi, 'POST', { scope_type: 'TRIP' }, bearer(outsider)), 404);
  check(
    await request(
      noticeApi,
      'POST',
      { scope_type: 'ACTIVITY', target_id: activityId },
      bearer(member),
    ),
    400,
  );
  check(
    await request(noticeApi, 'POST', { scope_type: 'TRIP', category: 'beach' }, bearer(member)),
    400,
  );
  assert.deepEqual(await snapshotDresscodeState(noticeTrip.id), fixtureBefore);
  // Model a genuinely historical mirror separately. Schema 2 never creates legacy rows.
  const mirror = await transaction('trip', async (client) => {
    const {
      rows: [manual],
    } = await client.query('SELECT id FROM dress_codes WHERE trip_id=$1', [noticeTrip.id]);
    const {
      rows: [legacy],
    } = await client.query(
      `INSERT INTO dresscode_proposals(trip_id,scope_type,scope_key,title,status,created_by)
       VALUES($1,'TRIP','TRIP','Legacy decision','DRAFT',$2) RETURNING id`,
      [noticeTrip.id, owner.id],
    );
    const {
      rows: [option],
    } = await client.query(
      `INSERT INTO dresscode_options(proposal_id,label,colors,position)
       VALUES($1,'Trắng',$2::jsonb,0) RETURNING id`,
      [legacy.id, JSON.stringify(colors[0].colors)],
    );
    await client.query("UPDATE dresscode_proposals SET status='CONFIRMED' WHERE id=$1", [
      legacy.id,
    ]);
    await client.query(
      `INSERT INTO dresscode_decisions(trip_id,proposal_id,option_id,scope_key,scope_version,legacy_dress_code_id,decided_by)
       VALUES($1,$2,$3,'TRIP',1,$4,$5)`,
      [noticeTrip.id, legacy.id, option.id, manual.id, owner.id],
    );
    return manual.id;
  });
  const protectedMirror = await snapshotDresscodeState(noticeTrip.id);
  const migratedView = await request(
    `/api/v1/trips/${noticeTrip.id}/dresscode?schema_version=2`,
    'GET',
    undefined,
    bearer(member),
  );
  check(migratedView, 200);
  const legacyRecord = migratedView.body.data.legacy.find((item) => item.id === mirror);
  assert.equal(legacyRecord.read_only, true);
  assert.equal(legacyRecord.review_required, true);
  conflict(
    await send(
      `/api/v1/trips/${noticeTrip.id}/dress-codes/${mirror}`,
      { label: 'Không được sửa bản chốt qua API cũ' },
      { method: 'PATCH', expected: noticeTrip.plan_version },
    ),
    'LEGACY_REVIEW_REQUIRED',
  );
  assert.deepEqual(await snapshotDresscodeState(noticeTrip.id), protectedMirror);
  pass('The legacy editor still cannot alter a historical confirmed mirror');
  await query('trip', 'UPDATE trips SET archived_at=clock_timestamp() WHERE id=$1', [
    noticeTrip.id,
  ]);
  check(await request(noticeApi, 'POST', { scope_type: 'TRIP' }, bearer(member)), 200);
  pass(
    'Clothing notices resolve trusted categories, repeated POI occurrences, shared advice and same-day change advice without writes',
  );
}
