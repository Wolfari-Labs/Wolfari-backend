import { describe, expect, it, vi } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import type { ConfigService } from '@nestjs/config';
import type { TravelClient } from '../planning/travel.client';
import { DresscodeService, type DresscodeInput } from './dresscode.service';
import { digest } from '../trip-common';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const tripId = id(1),
  actor = id(2),
  memberId = id(3),
  proposalId = id(4),
  pollId = id(5),
  optionId = id(6);
const access = {
  id: tripId,
  timezone: 'Asia/Ho_Chi_Minh',
  start_at: '2026-12-07T00:00:00Z',
  end_at: '2026-12-10T00:00:00Z',
  plan_edit_policy: 'OWNER_ONLY',
  plan_version: 4,
  export_revision: 4,
  archived_at: null,
  membership_id: memberId,
  role: 'OWNER',
  selected_editor: false,
};
function harness(overrides: Record<string, unknown> = {}, eligible = true, pollStatus = 'OPEN') {
  const receipts = new Map<string, Record<string, unknown>>();
  let savedVote: string | undefined;
  const query = vi.fn(
    async (sql: string, params: unknown[] = []): Promise<{ rows: Record<string, unknown>[] }> => {
      if (sql.includes('FROM trips t JOIN trip_members'))
        return { rows: [{ ...access, ...overrides }] };
      if (sql.startsWith('SELECT operation_id,trip_id'))
        return { rows: receipts.has(String(params[0])) ? [receipts.get(String(params[0]))!] : [] };
      if (sql.startsWith('SELECT * FROM dresscode_polls WHERE trip_id=')) return { rows: [] };
      if (sql.startsWith('SELECT * FROM dresscode_polls WHERE id='))
        return {
          rows: [
            {
              id: pollId,
              trip_id: tripId,
              proposal_id: proposalId,
              status: pollStatus,
              closes_at: new Date(Date.now() + 86400000),
              opened_at: new Date(),
              closed_at: null,
              tally: null,
            },
          ],
        };
      if (sql.startsWith('SELECT member_id FROM dresscode_poll_electorate'))
        return { rows: eligible ? [{ member_id: memberId }] : [] };
      if (sql.startsWith('SELECT id,label,colors'))
        return {
          rows: [
            {
              id: optionId,
              label: 'Trắng',
              colors: [{ name_vi: 'Trắng', hex: '#FFFFFF' }],
              instruction: null,
            },
          ],
        };
      if (sql.startsWith('INSERT INTO dresscode_votes')) {
        savedVote = String(params[3]);
        return { rows: [] };
      }
      if (sql.startsWith('SELECT member_id,option_id FROM dresscode_votes'))
        return { rows: savedVote ? [{ member_id: memberId, option_id: savedVote }] : [] };
      if (sql.startsWith('SELECT id FROM trip_members')) return { rows: [{ id: memberId }] };
      if (sql.includes('INSERT INTO trip_operations(')) {
        receipts.set(String(params[0]), {
          operation_id: params[0],
          trip_id: params[1],
          operation_type: params[2],
          actor_user_id: params[3],
          request_hash: params[4],
          state: 'SUCCEEDED',
          outcome: JSON.parse(String(params[6])),
        });
      }
      return { rows: [] };
    },
  );
  const database = {
    query,
    withTransaction: (work: (client: { query: typeof query }) => Promise<unknown>) =>
      work({ query }),
  } as unknown as DatabaseProvider;
  const travel = { rankDresscode: vi.fn() };
  const service = new DresscodeService(
    database,
    travel as unknown as TravelClient,
    { get: () => 's'.repeat(32) } as unknown as ConfigService,
  );
  const input = (action: string, payload: Record<string, unknown>): DresscodeInput => ({
    action,
    actorUserId: actor,
    tripId,
    operationId: id(9),
    correlationId: id(10),
    payload,
  });
  return { service, query, input, receipts, travel };
}

describe('dresscode service permission, voting and receipt boundaries', () => {
  it('requires current Trip membership before exposing any receipt', async () => {
    const h = harness();
    h.query.mockImplementation(async (sql) => ({
      rows: sql.includes('FROM trips t JOIN trip_members') ? [] : [],
    }));
    await expect(
      h.service.execute(h.input('VOTE', { poll_id: pollId, option_id: optionId })),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    expect(h.query.mock.calls.some(([sql]) => sql.startsWith('SELECT operation_id,trip_id'))).toBe(
      false,
    );
  });
  it('denies ordinary members from editor commands before receipt lookup', async () => {
    const h = harness({ role: 'MEMBER' });
    await expect(
      h.service.execute(h.input('DECIDE', { expected_plan_version: 4 })),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(h.query.mock.calls.some(([sql]) => sql.startsWith('SELECT operation_id,trip_id'))).toBe(
      false,
    );
  });
  it('requires the typed workflow for fresh legacy votes, including late joiners', async () => {
    const h = harness({ role: 'MEMBER' }, false);
    await expect(
      h.service.execute(h.input('VOTE', { poll_id: pollId, option_id: optionId })),
    ).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'TYPED_DRESSCODE_REQUIRED' },
    });
    expect(h.query.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO dresscode_votes'))).toBe(
      false,
    );
  });
  it('replays a historical legacy vote receipt without allowing a new vote write', async () => {
    const h = harness({ role: 'MEMBER' });
    const input = h.input('VOTE', { poll_id: pollId, option_id: optionId });
    const first = { tally: { total_votes: 1, counts: { [optionId]: 1 } } };
    h.receipts.set(input.operationId!, {
      operation_type: 'DRESSCODE_VOTE',
      actor_user_id: actor,
      trip_id: tripId,
      request_hash: digest({
        operationType: 'DRESSCODE_VOTE',
        tripId,
        actor,
        payload: input.payload,
      }),
      state: 'SUCCEEDED',
      outcome: first,
    });
    expect(first.tally).toMatchObject({ total_votes: 1, counts: { [optionId]: 1 } });
    expect(await h.service.execute(input)).toEqual(first);
    expect(
      h.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO dresscode_votes')),
    ).toHaveLength(0);
    expect(
      h.query.mock.calls.some(([sql]) => sql.startsWith('UPDATE trips SET plan_version')),
    ).toBe(false);
  });
  it('rejects an idempotency key reused for a different choice', async () => {
    const h = harness();
    const original = h.input('VOTE', { poll_id: pollId, option_id: optionId });
    h.receipts.set(original.operationId!, {
      operation_type: 'DRESSCODE_VOTE',
      actor_user_id: actor,
      trip_id: tripId,
      request_hash: digest({
        operationType: 'DRESSCODE_VOTE',
        tripId,
        actor,
        payload: original.payload,
      }),
      state: 'SUCCEEDED',
      outcome: {},
    });
    await expect(
      h.service.execute(h.input('VOTE', { poll_id: pollId, option_id: id(7) })),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
  it('does not reopen legacy writes through poll state, option or version changes', async () => {
    const closed = harness({}, true, 'CLOSED');
    await expect(
      closed.service.execute(closed.input('VOTE', { poll_id: pollId, option_id: optionId })),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const unknown = harness();
    await expect(
      unknown.service.execute(unknown.input('VOTE', { poll_id: pollId, option_id: id(77) })),
    ).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'TYPED_DRESSCODE_REQUIRED' },
    });
    const archived = harness({ archived_at: new Date() });
    await expect(
      archived.service.execute(archived.input('VOTE', { poll_id: pollId, option_id: optionId })),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const stale = harness();
    await expect(
      stale.service.execute(stale.input('DECIDE', { expected_plan_version: 3 })),
    ).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'TYPED_DRESSCODE_REQUIRED' },
    });
  });
  it('rejects client activity or weather injection at the recommendation boundary', async () => {
    const h = harness();
    await expect(
      h.service.execute(h.input('RECOMMEND', { scope_type: 'TRIP', activities: [] })),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      h.service.execute(h.input('RECOMMEND', { scope_type: 'TRIP', weather: {} })),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(h.query).not.toHaveBeenCalled();
  });
  it('distinguishes a rejected ranking input from an unavailable Travel service', async () => {
    for (const [code, expected] of [
      [3, 'VALIDATION_FAILED'],
      [14, 'SERVICE_UNAVAILABLE'],
    ] as const) {
      const h = harness();
      h.travel.rankDresscode.mockRejectedValue({ code });
      await expect(
        h.service.execute(
          h.input('RECOMMEND', {
            scope_type: 'TRIP',
            model_version: 'unknown-model',
          }),
        ),
      ).rejects.toMatchObject({ code: expected });
      expect(
        h.query.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO dresscode_recommendations')),
      ).toBe(false);
    }
  });
});

const plannedActivity = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: id(n),
  title: 'Địa điểm có thể lặp lại',
  activity_type: 'SWIMMING',
  starts_at: '2026-12-08T02:00:00Z',
  ends_at: '2026-12-08T03:00:00Z',
  plan_date: '2026-12-08',
  local_hour: 9,
  latitude: '16.05',
  longitude: '108.20',
  metadata: { categories: ['beach'] },
  provider: 'WOLFARI',
  provider_place_id: 'same-original-poi',
  ...overrides,
});

function previewHarness(
  activities = [plannedActivity(101)],
  initialAccess: Record<string, unknown> | null = { ...access, role: 'MEMBER' },
) {
  let reads = 0,
    inTransaction = false;
  let currentAccess = initialAccess;
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (/\b(?:INSERT|UPDATE|DELETE|FOR UPDATE|pg_advisory_xact_lock)\b/i.test(sql))
      throw new Error('A preview attempted to mutate or lock Trip data');
    if (sql.includes('FROM trips t JOIN trip_members')) {
      const row = reads++ === 0 ? initialAccess : currentAccess;
      return { rows: row ? [row] : [] };
    }
    if (sql.startsWith('SELECT id FROM activities WHERE id=')) {
      return { rows: activities.filter((activity) => activity.id === params[0]) };
    }
    if (sql.startsWith('SELECT $1::date')) return { rows: [{ valid: true }] };
    if (sql.includes('FROM activities a JOIN trips')) return { rows: activities };
    if (sql.startsWith('SET TRANSACTION')) return { rows: [] };
    throw new Error(`Unexpected preview SQL: ${sql}`);
  });
  const travel = {
    rankDresscode: vi.fn(),
    evaluateClothingNotices: vi.fn(async (rpc: { context_json: string }) => {
      expect(inTransaction).toBe(false);
      const context = JSON.parse(rpc.context_json) as {
        activities: { id: string; category_candidates: string[]; plan_date: string | null }[];
      };
      return {
        result_json: JSON.stringify({
          rule_version: '2.1',
          by_activity: context.activities.map((activity) => ({
            activity_id: activity.id,
            category: activity.category_candidates[0] ?? null,
            day_key: activity.plan_date,
            exposure: 'UNKNOWN',
            all: [],
            visible: [],
            overflow: [],
          })),
          shared_notices: [],
          individual_notices: [],
          advisories: [],
          warnings: [],
        }),
      };
    }),
  };
  const database = {
    query,
    withTransaction: async (work: (client: { query: typeof query }) => Promise<unknown>) => {
      inTransaction = true;
      try {
        return await work({ query });
      } finally {
        inTransaction = false;
      }
    },
  } as unknown as DatabaseProvider;
  const service = new DresscodeService(
    database,
    travel as unknown as TravelClient,
    { get: () => undefined } as unknown as ConfigService,
  );
  const input = (payload: Record<string, unknown>): DresscodeInput => ({
    action: 'PREVIEW_CLOTHING_NOTICES',
    actorUserId: actor,
    tripId,
    correlationId: id(10),
    payload,
  });
  return {
    service,
    query,
    travel,
    input,
    setCurrentAccess: (row: Record<string, unknown> | null) => {
      currentAccess = row;
    },
  };
}

describe('read-only clothing notices preview', () => {
  it('uses the manual session override rather than the original start hour for notices', async () => {
    const h = previewHarness([plannedActivity(101, { session: 'EVENING' }), plannedActivity(102)]);
    await h.service.execute(
      h.input({
        scope_type: 'SESSION',
        plan_date: '2026-12-08',
        session: 'EVENING',
      }),
    );
    const context = JSON.parse(h.travel.evaluateClothingNotices.mock.calls[0]![0].context_json);
    expect(context.activities.map((activity: { id: string }) => activity.id)).toEqual([id(101)]);
  });

  it('lets a current member preview without an operation ID and never calls the color workflow', async () => {
    const h = previewHarness([
      plannedActivity(101),
      plannedActivity(102, { starts_at: null, ends_at: null, local_hour: null }),
    ]);
    const result = await h.service.execute(h.input({ scope_type: 'TRIP' }));
    expect(result).toMatchObject({
      rule_version: '2.1',
      plan_version: 4,
      scope: { scope_type: 'TRIP' },
    });
    expect((result.by_activity as unknown[]).length).toBe(2);
    expect(h.travel.rankDresscode).not.toHaveBeenCalled();
    expect(h.query.mock.calls.filter(([sql]) => sql.startsWith('SET TRANSACTION'))).toHaveLength(2);
    expect(
      h.query.mock.calls.filter(([sql]) => sql.includes('FROM trips t JOIN trip_members')),
    ).toHaveLength(2);
    expect(
      h.query.mock.calls.some(([sql]) =>
        /dresscode_polls|trip_operations|dresscode_recommendations|outbox_events|audit_logs/.test(
          sql,
        ),
      ),
    ).toBe(false);
    const context = JSON.parse(h.travel.evaluateClothingNotices.mock.calls[0]![0].context_json);
    expect(context.activities.map((activity: { id: string }) => activity.id)).toEqual([
      id(101),
      id(102),
    ]);
  });

  it('only sends canonical stored location categories, never behavior, title or environment fallback', async () => {
    const h = previewHarness([
      plannedActivity(101, {
        metadata: { categories: [' Beach ', 'beach', 'tourism.beach'], environment: 'OUTDOOR' },
      }),
      plannedActivity(102, { metadata: null }),
    ]);
    await h.service.execute(h.input({ scope_type: 'TRIP' }));
    const context = JSON.parse(h.travel.evaluateClothingNotices.mock.calls[0]![0].context_json);
    expect(context.activities[0]).toEqual({
      id: id(101),
      category_candidates: ['beach'],
      plan_date: '2026-12-08',
      starts_at: '2026-12-08T02:00:00.000Z',
      ends_at: '2026-12-08T03:00:00.000Z',
      latitude: 16.05,
      longitude: 108.2,
      provider: 'WOLFARI',
      provider_place_id: 'same-original-poi',
    });
    expect(context.activities[1].category_candidates).toEqual([]);
    expect(context.activities[1]).not.toHaveProperty('activity_type');
    expect(context.activities[1]).not.toHaveProperty('title');
    expect(context.activities[1]).not.toHaveProperty('environment');
  });

  it('selects a subset inside DAY/SESSION and excludes unscheduled items from sessions', async () => {
    const h = previewHarness([
      plannedActivity(101),
      plannedActivity(102, { local_hour: 19 }),
      plannedActivity(103, { local_hour: null, starts_at: null, ends_at: null }),
      plannedActivity(104, { plan_date: '2026-12-09' }),
    ]);
    const day = await h.service.execute(
      h.input({ scope_type: 'DAY', plan_date: '2026-12-08', activity_ids: [id(103), id(101)] }),
    );
    expect((day.by_activity as { activity_id: string }[]).map((a) => a.activity_id)).toEqual([
      id(101),
      id(103),
    ]);
    const session = await h.service.execute(
      h.input({ scope_type: 'SESSION', plan_date: '2026-12-08', session: 'MORNING' }),
    );
    expect((session.by_activity as { activity_id: string }[]).map((a) => a.activity_id)).toEqual([
      id(101),
    ]);
    await expect(
      h.service.execute(
        h.input({
          scope_type: 'SESSION',
          plan_date: '2026-12-08',
          session: 'MORNING',
          activity_ids: [id(103)],
        }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('rejects missing membership, cross-trip IDs and selected IDs outside the current scope', async () => {
    const missing = previewHarness(undefined, null);
    await expect(
      missing.service.execute(missing.input({ scope_type: 'TRIP' })),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    expect(missing.travel.evaluateClothingNotices).not.toHaveBeenCalled();
    for (const payload of [
      { scope_type: 'ACTIVITY', target_id: id(999) },
      { scope_type: 'TRIP', activity_ids: [id(999)] },
      { scope_type: 'DAY', plan_date: '2026-12-09', activity_ids: [id(101)] },
    ]) {
      const h = previewHarness();
      await expect(h.service.execute(h.input(payload))).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
      expect(h.travel.evaluateClothingNotices).not.toHaveBeenCalled();
    }
  });

  it('validates selection shape and rejects injected evidence before reading Trip data', async () => {
    for (const payload of [
      { scope_type: 'TRIP', activity_ids: [] },
      { scope_type: 'TRIP', activity_ids: [id(101), id(101)] },
      { scope_type: 'TRIP', activity_ids: ['invalid'] },
      { scope_type: 'TRIP', activity_ids: Array.from({ length: 201 }, (_, n) => id(n + 100)) },
      { scope_type: 'ACTIVITY', target_id: id(101), activity_ids: [id(101)] },
      { scope_type: 'TRIP', category: 'beach' },
      { scope_type: 'TRIP', weather: {} },
      { scope_type: 'TRIP', waterEntry: true },
    ]) {
      const h = previewHarness();
      await expect(h.service.execute(h.input(payload))).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
      expect(h.query).not.toHaveBeenCalled();
    }
  });

  it('accepts 200 occurrences but refuses a larger automatically resolved scope without truncation', async () => {
    const activities = Array.from({ length: 201 }, (_, n) => plannedActivity(n + 100));
    const h = previewHarness(activities);
    await expect(h.service.execute(h.input({ scope_type: 'TRIP' }))).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { reason: 'ACTIVITY_LIMIT_EXCEEDED' },
    });
    expect(h.travel.evaluateClothingNotices).not.toHaveBeenCalled();
    const result = await h.service.execute(
      h.input({ scope_type: 'TRIP', activity_ids: activities.slice(0, 200).map((a) => a.id) }),
    );
    expect(result.by_activity).toHaveLength(200);
  });

  it('returns an empty or archived scope without changing workflow state', async () => {
    const empty = previewHarness([]);
    const result = await empty.service.execute(empty.input({ scope_type: 'TRIP' }));
    expect(result).toMatchObject({
      by_activity: [],
      warnings: [{ code: 'NO_ACTIVITIES_IN_SCOPE', activity_ids: [] }],
    });
    expect(empty.travel.evaluateClothingNotices).not.toHaveBeenCalled();
    const archived = previewHarness(undefined, { ...access, archived_at: new Date() });
    await expect(
      archived.service.execute(archived.input({ scope_type: 'ACTIVITY', target_id: id(101) })),
    ).resolves.toMatchObject({ rule_version: '2.1' });
  });

  it('rechecks current access and revision after Travel without retrying', async () => {
    const changed = previewHarness();
    changed.setCurrentAccess({ ...access, plan_version: 5 });
    await expect(
      changed.service.execute(changed.input({ scope_type: 'TRIP' })),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', details: { plan_version: 5 } });
    expect(changed.travel.evaluateClothingNotices).toHaveBeenCalledTimes(1);
    const departed = previewHarness();
    departed.setCurrentAccess(null);
    await expect(
      departed.service.execute(departed.input({ scope_type: 'TRIP' })),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
  });

  it('rejects malformed, incomplete or cross-activity upstream results as unavailable', async () => {
    for (const value of [
      null,
      { rule_version: '2.0' },
      {
        rule_version: '2.1',
        by_activity: [],
        shared_notices: [],
        individual_notices: [],
        advisories: [],
        warnings: [],
      },
      {
        rule_version: '2.1',
        by_activity: [{ activity_id: id(999), all: [], visible: [], overflow: [] }],
        shared_notices: [],
        individual_notices: [],
        advisories: [],
        warnings: [],
      },
    ]) {
      const h = previewHarness();
      h.travel.evaluateClothingNotices.mockResolvedValue({ result_json: JSON.stringify(value) });
      await expect(h.service.execute(h.input({ scope_type: 'TRIP' }))).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
      });
    }
    const h = previewHarness();
    h.travel.evaluateClothingNotices.mockRejectedValue({ code: 14 });
    await expect(h.service.execute(h.input({ scope_type: 'TRIP' }))).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
  });

  it('accepts complete notices and rejects malformed fields or references from Travel', async () => {
    const notice = {
      activity_id: id(101),
      rule_id: 'A03_SWIM',
      advice_type: 'CONDITIONAL',
      requirement: 'RECOMMENDED',
      title: 'Trang phục khi xuống nước',
      message: 'Nếu dự định xuống nước, hãy chuẩn bị đồ bơi phù hợp và quần áo khô để thay.',
      priority: 50,
      day_key: '2026-12-08',
      weather_scope: null,
      source_rule_ids: [],
    };
    const valid = {
      rule_version: '2.1',
      by_activity: [
        {
          activity_id: id(101),
          category: 'beach',
          day_key: '2026-12-08',
          exposure: 'OUTDOOR',
          all: [notice],
          visible: [notice],
          overflow: [],
        },
      ],
      shared_notices: [],
      individual_notices: [{ activity_id: id(101), rule_id: 'A03_SWIM' }],
      advisories: [],
      warnings: [],
    };
    const h = previewHarness();
    h.travel.evaluateClothingNotices.mockResolvedValue({ result_json: JSON.stringify(valid) });
    await expect(h.service.execute(h.input({ scope_type: 'TRIP' }))).resolves.toMatchObject(valid);
    for (const invalid of [
      {
        ...valid,
        by_activity: [{ ...valid.by_activity[0], day_key: '2026-12-09' }],
      },
      {
        ...valid,
        by_activity: [
          {
            ...valid.by_activity[0],
            all: [{ ...notice, requirement: 'MANDATORY' }],
            visible: [{ ...notice, requirement: 'MANDATORY' }],
          },
        ],
      },
      { ...valid, individual_notices: [{ activity_id: id(999), rule_id: 'A03_SWIM' }] },
      { ...valid, warnings: [{ code: 'WEATHER_UNAVAILABLE', activity_ids: [id(999)] }] },
      {
        ...valid,
        advisories: [
          {
            advisory_type: 'CHANGE_OF_CLOTHES',
            advice_type: 'CONDITIONAL',
            requirement: 'RECOMMENDED',
            day_key: '2026-12-09',
            activity_ids: [id(101), id(999)],
            message: 'Nếu dự định xuống nước...',
          },
        ],
      },
    ]) {
      h.travel.evaluateClothingNotices.mockResolvedValue({ result_json: JSON.stringify(invalid) });
      await expect(h.service.execute(h.input({ scope_type: 'TRIP' }))).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
      });
    }
  });
});
