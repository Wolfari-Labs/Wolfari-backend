import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import type { TravelClient } from '../planning/travel.client';
import { DresscodeService, type DresscodeInput } from './dresscode.service';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const tripId = id(1),
  actor = id(2);
const access = {
  id: tripId,
  timezone: 'Asia/Ho_Chi_Minh',
  start_at: '2026-12-08T00:00:00Z',
  end_at: '2026-12-12T00:00:00Z',
  plan_edit_policy: 'OWNER_ONLY',
  plan_version: 4,
  export_revision: 4,
  archived_at: null,
  membership_id: id(3),
  role: 'MEMBER',
  selected_editor: false,
};
const white = { id: 'white', name_vi: 'Trắng', hex: '#FFFFFF' };
const navy = { id: 'navy', name_vi: 'Xanh navy', hex: '#000080' };
const ranking = {
  status: 'READY',
  primary_color: white,
  alternatives: [navy],
  ranking: [white, navy],
  warnings: ['EXPERIMENTAL_SCORING_NOT_PROBABILITY'],
};
const activity = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: id(n),
  title: 'Stored itinerary occurrence',
  activity_type: 'SIGHTSEEING',
  plan_date: '2026-12-09',
  starts_at: '2026-12-09T02:00:00Z',
  ends_at: '2026-12-09T03:00:00Z',
  local_hour: 9,
  session: null,
  latitude: '16.05',
  longitude: '108.2',
  metadata: { category: 'historic', environment: 'OUTDOOR' },
  provider: 'WOLFARI',
  provider_place_id: `stored-poi-${n}`,
  ...overrides,
});

function fixture(
  activities = [
    activity(101),
    activity(102, { session: 'EVENING' }),
    activity(103, { local_hour: 19 }),
    activity(104, { plan_date: '2026-12-10' }),
  ],
  initialAccess: Record<string, unknown> | null = access,
) {
  let reads = 0;
  let currentAccess = initialAccess;
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    if (sql.includes('FROM trips t JOIN trip_members')) {
      reads++;
      const row = reads === 1 ? initialAccess : currentAccess;
      return { rows: row ? [row] : [] };
    }
    if (sql.startsWith('SELECT $1::date'))
      return {
        rows: [{ valid: String(values[0]) >= '2026-12-08' && String(values[0]) <= '2026-12-12' }],
      };
    if (sql.startsWith('SELECT id FROM activities WHERE id='))
      return { rows: activities.filter((item) => item.id === values[0]).map(({ id }) => ({ id })) };
    if (sql.includes('FROM activities a JOIN trips')) return { rows: activities };
    return { rows: [] };
  });
  const withTransaction = vi.fn(
    async (work: (client: { query: typeof query }) => Promise<unknown>) => work({ query }),
  );
  const travel = {
    rankDresscode: vi.fn().mockResolvedValue({ result_json: JSON.stringify(ranking) }),
  };
  const service = new DresscodeService(
    { query, withTransaction } as unknown as DatabaseProvider,
    travel as unknown as TravelClient,
    { get: () => 's'.repeat(32) } as unknown as ConfigService,
  );
  const input = (payload: Record<string, unknown>): DresscodeInput => ({
    action: 'RECOMMEND',
    tripId,
    actorUserId: actor,
    correlationId: randomUUID(),
    payload: { schema_version: 2, ...payload },
  });
  return {
    query,
    travel,
    withTransaction,
    service,
    run: (payload: Record<string, unknown>) => service.execute(input(payload)),
    setCurrentAccess: (row: Record<string, unknown> | null) => {
      currentAccess = row;
    },
  };
}

describe('read-only typed color suggestions', () => {
  it('lets current members request ranked swatches without an operation or any Trip write', async () => {
    const h = fixture();
    expect(await h.run({ scope_type: 'TRIP' })).toMatchObject({
      schema_version: 2,
      plan_version: 4,
      scope: { scope_type: 'TRIP', selection_mode: 'ALL', activity_ids: [] },
      primary_color: white,
      alternatives: [navy],
      ranking: [white, navy],
    });
    expect(h.travel.rankDresscode).toHaveBeenCalledTimes(1);
    expect(h.withTransaction).toHaveBeenCalledTimes(2);
    expect(h.query.mock.calls.filter(([sql]) => sql.startsWith('SET TRANSACTION'))).toHaveLength(2);
    expect(
      h.query.mock.calls.some(([sql]) =>
        /\b(INSERT|UPDATE|DELETE)\b|FOR UPDATE|trip_operations|dresscode_polls|outbox_events|audit_logs|dresscode_recommendations/.test(
          sql,
        ),
      ),
    ).toBe(false);
    const result = await h.run({ scope_type: 'TRIP' });
    expect(result).not.toHaveProperty('recommendation_id');
    expect(result).not.toHaveProperty('expires_at');
    expect(result.primary_color).not.toHaveProperty('image_url');
  });

  it('uses stored context and honors exact subsets and manual session assignments', async () => {
    for (const [payload, expectedIds] of [
      [{ scope_type: 'TRIP', selection_mode: 'SELECTED', activity_ids: [id(101)] }, [id(101)]],
      [
        {
          scope_type: 'DAY',
          plan_date: '2026-12-09',
          selection_mode: 'SELECTED',
          activity_ids: [id(102)],
        },
        [id(102)],
      ],
      [{ scope_type: 'SESSION', plan_date: '2026-12-09', session: 'EVENING' }, [id(102), id(103)]],
      [{ scope_type: 'ACTIVITY', target_id: id(104) }, [id(104)]],
    ] as [Record<string, unknown>, string[]][]) {
      const h = fixture();
      await h.run(payload);
      const context = JSON.parse(h.travel.rankDresscode.mock.calls[0]![0].context_json);
      expect(context.activities.map((item: { id: string }) => item.id)).toEqual(expectedIds);
      expect(context.timezone).toBe('Asia/Ho_Chi_Minh');
      expect(context.activities[0]).toMatchObject({
        category: 'historic',
        environment: 'OUTDOOR',
        provider: 'WOLFARI',
      });
      expect(context.activities[0]).not.toHaveProperty('weather');
    }
  });

  it('rejects injected evidence and invalid selections before calling Travel', async () => {
    for (const payload of [
      { scope_type: 'TRIP', weather: {} },
      { scope_type: 'TRIP', activities: [] },
      { scope_type: 'TRIP', category: 'temple' },
      { scope_type: 'TRIP', actor_user_id: actor },
      { scope_type: 'TRIP', title: 'Huế' },
      { scope_type: 'TRIP', selection_mode: 'ALL', activity_ids: [id(101)] },
      { scope_type: 'TRIP', selection_mode: 'SELECTED', activity_ids: [] },
      { scope_type: 'TRIP', selection_mode: 'SELECTED', activity_ids: [id(101), id(101)] },
      { scope_type: 'TRIP', selection_mode: 'SELECTED', activity_ids: [id(999)] },
      {
        scope_type: 'DAY',
        plan_date: '2026-12-10',
        selection_mode: 'SELECTED',
        activity_ids: [id(101)],
      },
      {
        scope_type: 'SESSION',
        plan_date: '2026-12-09',
        session: 'MORNING',
        selection_mode: 'SELECTED',
        activity_ids: [id(102)],
      },
      { scope_type: 'ACTIVITY', target_id: id(999) },
      { scope_type: 'DAY', plan_date: '2099-12-09' },
    ]) {
      const h = fixture();
      await expect(h.run(payload)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(h.travel.rankDresscode).not.toHaveBeenCalled();
    }
  });

  it('never silently truncates large scopes and accepts a valid 200-item subset', async () => {
    const activities = Array.from({ length: 201 }, (_, n) => activity(n + 100));
    const h = fixture(activities);
    await expect(h.run({ scope_type: 'TRIP' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { reason: 'ACTIVITY_LIMIT_EXCEEDED' },
    });
    expect(h.travel.rankDresscode).not.toHaveBeenCalled();
    await h.run({
      scope_type: 'TRIP',
      selection_mode: 'SELECTED',
      activity_ids: activities.slice(0, 200).map((item) => item.id),
    });
    const context = JSON.parse(h.travel.rankDresscode.mock.calls[0]![0].context_json);
    expect(context.activities).toHaveLength(200);
  });

  it('keeps the existing editor-only rule for verified ranking constraints', async () => {
    const constraints = [
      {
        type: 'REQUIRED_COLOR',
        color_id: 'white',
        verified: true,
        source_url: 'https://example.test/rule',
      },
    ];
    const member = fixture();
    await expect(member.run({ scope_type: 'TRIP', constraints })).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(member.travel.rankDresscode).not.toHaveBeenCalled();
    const owner = fixture(undefined, { ...access, role: 'OWNER' });
    await owner.run({ scope_type: 'TRIP', constraints });
    expect(
      JSON.parse(owner.travel.rankDresscode.mock.calls[0]![0].context_json).constraints,
    ).toEqual(constraints);
    const demoted = fixture(undefined, { ...access, role: 'OWNER' });
    demoted.setCurrentAccess(access);
    await expect(demoted.run({ scope_type: 'TRIP', constraints })).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(demoted.travel.rankDresscode).toHaveBeenCalledTimes(1);
  });

  it('rechecks membership, archive state and revision after the ranking provider call', async () => {
    for (const [currentAccess, code] of [
      [null, 'RESOURCE_NOT_FOUND'],
      [{ ...access, plan_version: 5 }, 'VERSION_CONFLICT'],
      [{ ...access, archived_at: new Date() }, 'VERSION_CONFLICT'],
    ] as [Record<string, unknown> | null, string][]) {
      const h = fixture();
      h.setCurrentAccess(currentAccess);
      await expect(h.run({ scope_type: 'TRIP' })).rejects.toMatchObject({ code });
      expect(h.travel.rankDresscode).toHaveBeenCalledTimes(1);
    }
    const missing = fixture(undefined, null);
    await expect(missing.run({ scope_type: 'TRIP' })).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    expect(missing.travel.rankDresscode).not.toHaveBeenCalled();
  });

  it('preserves the existing no-activities result instead of inventing swatches', async () => {
    const h = fixture([]);
    h.travel.rankDresscode.mockResolvedValue({
      result_json: JSON.stringify({
        ...ranking,
        status: 'NEED_ACTIVITIES',
        primary_color: null,
        ranking: [],
        alternatives: [],
      }),
    });
    expect(await h.run({ scope_type: 'TRIP' })).toMatchObject({
      status: 'NEED_ACTIVITIES',
      primary_color: null,
      ranking: [],
      alternatives: [],
    });
  });

  it('rejects malformed upstream results and preserves provider error classification', async () => {
    for (const result of [
      null,
      {},
      { ...ranking, primary_color: null },
      { ...ranking, ranking: [{ ...white, hex: '#INVALID' }] },
    ]) {
      const h = fixture();
      h.travel.rankDresscode.mockResolvedValue({ result_json: JSON.stringify(result) });
      await expect(h.run({ scope_type: 'TRIP' })).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
      });
    }
    for (const [providerCode, code] of [
      [3, 'VALIDATION_FAILED'],
      [14, 'SERVICE_UNAVAILABLE'],
    ]) {
      const h = fixture();
      h.travel.rankDresscode.mockRejectedValue({ code: providerCode });
      await expect(h.run({ scope_type: 'TRIP' })).rejects.toMatchObject({ code });
    }
  });
});
