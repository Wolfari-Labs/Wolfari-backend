import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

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
    const response = await request(api, 'GET', undefined, bearer(user));
    check(response, 200);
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
  check(await request(api, 'GET', undefined, bearer(outsider)), 404);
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
  async function proposal(scope, title = 'Màu nhóm', extra = {}) {
    const response = await action('proposals', { ...scope, title, options: colors, ...extra });
    check(response, 201);
    return response.body.data;
  }
  const image = await sharp({
    create: {
      width: 40,
      height: 30,
      channels: 3,
      background: '#FFFFFF',
    },
  })
    .png()
    .toBuffer();
  const imageForm = new FormData();
  imageForm.append('file', new Blob([image], { type: 'image/png' }), 'dresscode.png');
  const uploadedImage = await request(
    `${root}/dress-code-images`,
    'POST',
    imageForm,
    bearer(owner),
  );
  check(uploadedImage, 201);
  const tripProposal = await proposal({ scope_type: 'TRIP' }, 'Màu nhóm', {
    reference_image_id: uploadedImage.body.data.image_id,
  });
  assert.equal(tripProposal.reference_image_available, true);
  assert(!JSON.stringify(tripProposal).includes('dress-images/'));
  const proposalImage = await request(
    `${api}/proposals/${tripProposal.id}/reference-image`,
    'GET',
    undefined,
    bearer(member),
  );
  check(proposalImage, 200);
  assert.equal((await sharp(proposalImage.body).metadata()).format, 'jpeg');
  check(
    await request(
      `${api}/proposals/${tripProposal.id}/reference-image`,
      'GET',
      undefined,
      bearer(outsider),
    ),
    404,
  );
  pass(
    'Manual proposal reference images upload to private MinIO and require current Trip membership',
  );
  const firstDecision = await action('decisions', {
    proposal_id: tripProposal.id,
    option_id: tripProposal.options[0].id,
    expected_scope_version: 0,
  });
  check(firstDecision, 201);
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
        relevant: true,
        fingerprint: 'a'.repeat(64),
      };
      assert.equal(await repository.complete(event, confirmedContext.notifications), 'APPLIED');
      assert.equal(await repository.complete(event, confirmedContext.notifications), 'DUPLICATE');
      throw rollbackProbe;
    }),
    (error) => error === rollbackProbe,
  );
  const dayProposal = await proposal({ scope_type: 'DAY', plan_date: date });
  check(
    await action('decisions', {
      proposal_id: dayProposal.id,
      option_id: dayProposal.options[1].id,
      expected_scope_version: 0,
    }),
    201,
  );
  let state = await read(member);
  assert.equal(state.effective_by_activity[0].option.colors[0].id, 'black');
  const dayDecision = state.decisions.find((d) => d.scope_key === `DAY:${date}` && d.active);
  check(
    await send(
      `${root}/dress-codes/${dayDecision.legacy_dress_code_id}`,
      {
        label: 'Không được sửa bản chốt qua API cũ',
      },
      { method: 'PATCH' },
    ),
    409,
  );
  const sessionProposal = await proposal({ scope_type: 'SESSION', plan_date: date, session });
  check(
    await action('decisions', {
      proposal_id: sessionProposal.id,
      option_id: sessionProposal.options[0].id,
      expected_scope_version: 0,
    }),
    201,
  );
  const activityProposal = await proposal({ scope_type: 'ACTIVITY', target_id: activityId });
  check(
    await action('decisions', {
      proposal_id: activityProposal.id,
      option_id: activityProposal.options[1].id,
      expected_scope_version: 0,
    }),
    201,
  );
  state = await read();
  assert.equal(state.effective_by_activity[0].option.id, activityProposal.options[1].id);
  pass(
    'Confirmed decisions resolve ACTIVITY > SESSION > DAY > TRIP and protect legacy mirror writes',
  );

  const replacement = await action(
    `proposals/${activityProposal.id}`,
    {
      scope_type: 'ACTIVITY',
      target_id: activityId,
      title: 'Bản thay thế',
      options: colors,
      expected_version: state.proposals.find((p) => p.id === activityProposal.id).version,
    },
    { method: 'PATCH' },
  );
  check(replacement, 200);
  const nextProposal = replacement.body.data;
  assert.notEqual(nextProposal.id, activityProposal.id);
  const opened = await action('polls', {
    proposal_id: nextProposal.id,
    closes_at: new Date(Date.now() + 3600_000).toISOString(),
  });
  check(opened, 201);
  const pollId = opened.body.data.id;
  await assert.rejects(
    query('trip', "UPDATE dresscode_options SET label='Changed' WHERE id=$1", [
      nextProposal.options[0].id,
    ]),
    (error) => error.code === '23514',
  );
  await addMember(late);
  check(
    await action(
      `polls/${pollId}/vote`,
      { option_id: nextProposal.options[0].id },
      { method: 'PUT', user: late, expected: undefined },
    ),
    403,
  );
  check(
    await action(
      `polls/${pollId}/vote`,
      { option_id: nextProposal.options[0].id },
      { method: 'PUT', user: member, expected: undefined },
    ),
    200,
  );
  check(
    await action(
      `polls/${pollId}/vote`,
      { option_id: nextProposal.options[1].id },
      { method: 'PUT', user: member, expected: undefined },
    ),
    200,
  );
  check(
    await action(
      `polls/${pollId}/vote`,
      { option_id: nextProposal.options[0].id },
      { method: 'PUT', expected: undefined },
    ),
    200,
  );
  const frozen = await action(
    `proposals/${nextProposal.id}`,
    {
      scope_type: 'ACTIVITY',
      target_id: activityId,
      title: 'Sửa giữa poll',
      options: colors,
      expected_version: 2,
    },
    { method: 'PATCH' },
  );
  check(frozen, 409);
  assert.equal((await read()).effective_by_activity[0].option.id, activityProposal.options[1].id);
  await query('trip', 'UPDATE trip_members SET left_at=clock_timestamp() WHERE id=$1', [memberId]);
  const closed = await action(`polls/${pollId}/close`, {});
  check(closed, 200);
  assert.equal(closed.body.data.tally.total_votes, 1);
  check(
    await action('decisions', {
      proposal_id: nextProposal.id,
      option_id: nextProposal.options[0].id,
      expected_scope_version: 1,
    }),
    201,
  );
  assert.equal((await read()).effective_by_activity[0].option.id, nextProposal.options[0].id);
  pass(
    'Poll freezes options/electorate, permits vote changes, excludes departed members and preserves old decisions until confirmation',
  );

  const empty = await proposal({ scope_type: 'TRIP' }, 'Không phiếu');
  const emptyPoll = await action('polls', {
    proposal_id: empty.id,
    closes_at: new Date(Date.now() + 60000).toISOString(),
  });
  check(emptyPoll, 201);
  await query(
    'trip',
    "UPDATE dresscode_polls SET closes_at=clock_timestamp()-interval '1 second',opened_at=clock_timestamp()-interval '1 minute' WHERE id=$1",
    [emptyPoll.body.data.id],
  );
  const beforePreview = await snapshotDresscodeState(trip.id);
  const preview = await request(
    `${api}/clothing-notices/preview`,
    'POST',
    { scope_type: 'ACTIVITY', target_id: activityId },
    bearer(owner),
  );
  check(preview, 200);
  assert.equal(preview.body.data.rule_version, '2.1');
  assert.equal(preview.body.data.plan_version, version);
  assert.equal(preview.body.data.by_activity[0].activity_id, activityId);
  assert.deepEqual(await snapshotDresscodeState(trip.id), beforePreview);
  assert.equal(
    (
      await query('trip', 'SELECT status FROM dresscode_polls WHERE id=$1', [
        emptyPoll.body.data.id,
      ])
    )[0].status,
    'OPEN',
  );
  pass(
    'Clothing preview leaves expired polls, confirmed colors, votes, manual text, receipts, audit and revisions unchanged',
  );
  state = await read();
  assert.equal(state.polls.find((p) => p.id === emptyPoll.body.data.id).status, 'CLOSED');
  check(
    await action('decisions', {
      proposal_id: empty.id,
      option_id: empty.options[0].id,
      expected_scope_version: 1,
    }),
    409,
  );
  const tie = await proposal({ scope_type: 'DAY', plan_date: date }, 'Hòa phiếu');
  const tiePoll = await action('polls', {
    proposal_id: tie.id,
    closes_at: new Date(Date.now() + 60000).toISOString(),
  });
  check(tiePoll, 201);
  check(
    await action(
      `polls/${tiePoll.body.data.id}/vote`,
      { option_id: tie.options[0].id },
      { method: 'PUT', expected: undefined },
    ),
    200,
  );
  check(
    await action(
      `polls/${tiePoll.body.data.id}/vote`,
      { option_id: tie.options[1].id },
      { method: 'PUT', expected: undefined, user: late },
    ),
    200,
  );
  const tieClosed = await action(`polls/${tiePoll.body.data.id}/close`, {});
  check(tieClosed, 200);
  assert.equal(tieClosed.body.data.tally.tied, true);
  assert.equal(
    (await read()).decisions.find((d) => d.scope_key === `DAY:${date}` && d.active).id,
    dayDecision.id,
  );
  check(await action('decisions', { proposal_id: tie.id, expected_scope_version: 1 }), 400);
  check(
    await action('decisions', {
      proposal_id: tie.id,
      option_id: tie.options[0].id,
      expected_scope_version: 1,
    }),
    201,
  );
  const a = await proposal({ scope_type: 'TRIP' }, 'Đồng thời A');
  const b = await proposal({ scope_type: 'TRIP' }, 'Đồng thời B');
  const simultaneousVersion = version;
  const concurrent = await Promise.all(
    [a, b].map((p) =>
      action(
        'decisions',
        {
          proposal_id: p.id,
          option_id: p.options[0].id,
          expected_scope_version: 1,
        },
        { expected: simultaneousVersion },
      ),
    ),
  );
  assert.deepEqual(concurrent.map((r) => r.status).sort(), [201, 409]);
  assert.equal(
    (
      await query(
        'trip',
        "SELECT count(*)::integer AS n FROM dresscode_decisions WHERE trip_id=$1 AND scope_key='TRIP' AND active",
        [trip.id],
      )
    )[0].n,
    1,
  );
  pass(
    'Deadline closure, no-vote resolution and concurrent confirmation preserve one active version per scope',
  );

  await read();
  check(
    await send(
      `${root}/activities/${activityId}`,
      {
        starts_at: new Date(new Date(start).getTime() + 86400_000).toISOString(),
        ends_at: new Date(new Date(end).getTime() + 86400_000).toISOString(),
      },
      { method: 'PATCH' },
    ),
    200,
  );
  state = await read();
  assert.equal(state.effective_by_activity[0].option.id, nextProposal.options[0].id);
  assert(state.history.some((h) => h.action === 'CONTEXT_CHANGED'));
  const cancellation = await proposal(
    { scope_type: 'ACTIVITY', target_id: activityId },
    'Sẽ bị hủy',
  );
  const cancellationPoll = await action('polls', {
    proposal_id: cancellation.id,
    closes_at: new Date(Date.now() + 60000).toISOString(),
  });
  check(cancellationPoll, 201);
  check(
    await send(`${root}/activities/${activityId}`, { confirmed: true }, { method: 'DELETE' }),
    200,
  );
  state = await read();
  assert.equal(state.polls.find((p) => p.id === cancellationPoll.body.data.id).status, 'CANCELLED');
  assert(
    state.decisions.filter((d) => d.scope_key === `ACTIVITY:${activityId}`).every((d) => !d.active),
  );
  assert(state.history.some((h) => h.action === 'ACTIVITY_CANCELLED'));
  assert.equal(state.effective_by_activity.length, 0);
  pass(
    'Rescheduling retains activity decisions with context warnings; deletion cancels polls and keeps historical decisions',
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
  check(await request(api, 'GET', undefined, bearer(owner)), 200);
  check(await action('proposals', { scope_type: 'TRIP', title: 'Archived', options: colors }), 409);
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
  await query('trip', 'UPDATE trips SET archived_at=clock_timestamp() WHERE id=$1', [
    noticeTrip.id,
  ]);
  check(await request(noticeApi, 'POST', { scope_type: 'TRIP' }, bearer(member)), 200);
  pass(
    'Clothing notices resolve trusted categories, repeated POI occurrences, shared advice and same-day change advice without writes',
  );
}
