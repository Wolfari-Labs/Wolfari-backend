import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import {
  DSS_POLICY,
  type AssignDaysRequest,
  type DayScope,
  type Field,
  type PlanningFacts,
  type RouteOrderRequest,
} from '@wolfari/dss-core';
import { DSS_BOUNDARY_V1 } from '../dss-catalog-boundary';
import type { RouteNode, RouteRequest, TableEvidence } from '../dss-route';
import { DssService } from './dss.service';
import type { Activity, Snapshot } from './preview-input';
import { SearchPool } from './search-pool';
import { assignTrip, solveDays } from './search-worker';

const adapter = vi.hoisted(() => ({ matrix: vi.fn(), legs: vi.fn() }));
vi.mock('../dss-route-config', () => ({ createDssRouteAdapter: () => adapter }));
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const dates = ['2026-12-07', '2026-12-08'] as const;
const source = {
  source: 'TEST_FIXTURE',
  record_id: 'travel-integration',
  revision: 'r1',
  attribution: 'fixture',
  license: null,
  fetched_at: null,
};
const field = <T>(value: T | null): Field<T> => ({
  value,
  origin: 'PROVIDER',
  status: value === null ? 'UNKNOWN' : 'SOURCE_SUPPORTED',
  stale: false,
  evidence: value === null ? null : source,
});
function activity(i: number, date: string): Activity {
  return {
    id: id(i),
    selected_location_id: id(i + 10),
    scheduled_date: date,
    effective_date: date,
    position: i,
    starts_at: null,
    ends_at: null,
    activity_type: 'VISIT',
    duration_minutes: 20,
  };
}
function selection(i: number) {
  const early = i % 2 === 0;
  const facts: PlanningFacts = {
    version: 'dss-facts-v1',
    canonical_key: null,
    catalog_revision: null,
    region: field({ code: '48', boundary_revision: DSS_BOUNDARY_V1.revision }),
    coordinates: field({
      latitude: 16 + i / 100,
      longitude: 108,
      quality: 'ENTRANCE' as const,
      pileup: false,
    }),
    duration_minutes: field(30),
    hours: field({
      timezone: 'Asia/Ho_Chi_Minh',
      kind: 'ACCESS',
      parser_version: 'fixture-v1',
      raw: 'fixture',
      exceptions: [],
      windows: [1, 2].map((weekday) => ({
        weekday,
        start_minute: early ? 480 : 550,
        end_minute: early ? 510 : 590,
      })),
    }),
  };
  return { id: id(i + 10), name: 'fixture ' + i, planning_facts: facts };
}
function snapshot(): Snapshot {
  return {
    trip_id: id(90),
    plan_version: 8,
    timezone: 'Asia/Ho_Chi_Minh',
    activities: [
      activity(1, dates[0]),
      activity(2, dates[0]),
      activity(3, dates[1]),
      activity(4, dates[1]),
    ],
    selected_locations: [1, 2, 3, 4].map(selection),
    candidates: [],
  };
}
function request(s: Snapshot): RouteOrderRequest {
  return {
    expected_plan_version: 8,
    travel_mode: 'WALKING',
    apply_mode: 'ORDER_AND_TIME',
    days: dates.map((date) => ({
      scheduled_date: date,
      available_windows: [
        { starts_at: date + 'T08:00:00+07:00', ends_at: date + 'T10:00:00+07:00' },
      ],
      requested: s.activities
        .filter((a) => a.effective_date === date)
        .map((a) => ({ activity_id: a.id })),
      movable_activity_ids: [],
    })),
  };
}
const signal = () => new AbortController().signal;
function tableEvidence(): TableEvidence {
  return {
    key: 'fixture-table',
    provider: 'OSRM',
    model: 'PROFILE_ESTIMATE',
    mode: 'WALKING',
    graphRevision: 'graph-7',
    profileRevision: 'walk-7',
    fetchedAt: 1700000000000,
    cacheAgeMs: 0,
    stale: false,
    isMock: true,
    attribution: 'Synthetic route table',
    sourceSnaps: [],
    destinationSnaps: [],
  };
}
describe('Travel orchestration with pinned synthetic evidence', () => {
  const query = vi.fn();
  let svc: DssService;
  beforeEach(() => {
    vi.clearAllMocks();
    query.mockResolvedValue({ rows: [{ id: 'catalog-7' }] });
    adapter.matrix.mockImplementation(async (nodes: RouteNode[]) => ({
      cells: nodes.map(() =>
        nodes.map(() => ({
          durationSeconds: 0,
          distanceM: 0,
          evidenceIndex: 0,
        })),
      ),
      // Identical cached route, observed at a different age on every lookup.
      evidence: [{ ...tableEvidence(), cacheAgeMs: adapter.matrix.mock.calls.length * 1000 }],
    }));
    adapter.legs.mockImplementation(async (pairs: unknown[]) => ({
      cells: pairs.map(() => ({
        durationSeconds: 2700,
        distanceM: 1000,
        evidenceIndex: 0,
      })),
      evidence: [tableEvidence()],
    }));
    svc = new DssService({ query } as unknown as DatabaseProvider, new ConfigService({}));
    // Preserve the worker entry point, search and deadline accounting; unit tests
    // use a deterministic dispatch. Worker admission/termination has its own suite.
    vi.spyOn(SearchPool.prototype, 'search').mockImplementation(
      async (days, deadlineMs, signal) => {
        const flag = new Int32Array(new SharedArrayBuffer(4));
        Atomics.store(flag, 0, Number(signal.aborted));
        return solveDays({ days, deadlineMs, flag: flag.buffer });
      },
    );
    vi.spyOn(SearchPool.prototype, 'assign').mockImplementation(async (trip, deadlineMs) =>
      assignTrip({ trip, deadlineMs, flag: new SharedArrayBuffer(4) }),
    );
  });
  afterEach(async () => {
    await svc.onApplicationShutdown();
    vi.restoreAllMocks();
  });
  it('pins one catalog and shares one parent routing budget; each day can reorder and has honest evidence', async () => {
    const s = snapshot(),
      req = request(s),
      limit = Date.now() + 1600,
      cancel = signal();
    const response = await svc.preview(s, req, limit, cancel);
    expect(query).toHaveBeenCalledTimes(1);
    expect(adapter.matrix).toHaveBeenCalledTimes(2);
    for (const [nodes, r] of adapter.matrix.mock.calls as [RouteNode[], RouteRequest][]) {
      expect(nodes).toHaveLength(2);
      expect(r.mode).toBe('WALKING');
      expect(r.deadlineMs).toBe(limit);
      expect(r.signal).toBe(cancel);
    }
    expect(response.counts).toMatchObject({ requested: 4, scheduled_conditional: 4, unplaced: 0 });
    const constraints = response.day_results.flatMap((d) =>
      d.unchecked_constraints.map((n) => n.reason),
    );
    expect(constraints).toContain('MOCK_ROUTE_EVIDENCE');
    expect(constraints).not.toContain('STALE_ROUTE_EVIDENCE');
    expect(response.day_results.map((d) => d.ordered_occurrence_ids)).toEqual([
      [id(2), id(1)],
      [id(4), id(3)],
    ]);
    expect(response.apply_groups).toHaveLength(2);
    expect(response.versions).toMatchObject({
      catalog: 'catalog-7',
      graph: 'graph-7',
      profile: 'walk-7',
    });
    expect(response.provider_evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'OSRM', is_mock: true, record_id: 'fixture-table' }),
        expect.objectContaining({ source: 'TEST_FIXTURE', record_id: 'travel-integration' }),
      ]),
    );
    expect(response.evaluations).toBeLessThanOrEqual(DSS_POLICY.evaluations);
    const repeated = await svc.preview(s, req, limit, cancel);
    expect(repeated.decision_evidence_hash).toBe(response.decision_evidence_hash);
    s.selected_locations[0].planning_facts.hours.stale = true;
    expect((await svc.preview(s, req, limit, cancel)).decision_evidence_hash).not.toBe(
      response.decision_evidence_hash,
    );
  });
  it('waits for roads and catalogue without holding the search slot', async () => {
    const s = snapshot(),
      req = request(s);
    let release!: () => void;
    const slowRoads = new Promise<void>((resolve) => (release = resolve));
    const fast = adapter.matrix.getMockImplementation()!;
    adapter.matrix.mockImplementationOnce(async (nodes: RouteNode[]) => {
      await slowRoads;
      return fast(nodes);
    });
    const slow = svc.preview(s, req, Date.now() + 5000, signal());
    await vi.waitFor(() => expect(adapter.matrix).toHaveBeenCalledTimes(1));
    // The router still thinks about the first group; the second one is served meanwhile.
    const other = await svc.preview(s, req, Date.now() + 5000, signal());
    expect(other.counts.unplaced).toBe(0);
    release();
    expect((await slow).counts.unplaced).toBe(0);
  });
  it('keeps unresolved scope and a cross-date immutable boundary in the accounted result', async () => {
    const s = snapshot(),
      req = request(s);
    req.days = [req.days[0]];
    s.selected_locations[0].planning_facts.region =
      field<NonNullable<PlanningFacts['region']['value']>>(null);
    const boundary = activity(8, dates[1]);
    boundary.scheduled_date = dates[1];
    boundary.starts_at = dates[0] + 'T23:45:00+07:00';
    boundary.ends_at = dates[1] + 'T00:30:00+07:00';
    s.activities.push(boundary);
    const r = await svc.preview(s, req, Date.now() + 1800, signal());
    expect(r.counts.requested).toBe(2);
    expect(r.day_results[0].outcomes.find((v) => v.activity_id === id(1))).toMatchObject({
      status: 'UNPLACED',
      reason: 'ADMIN_SCOPE_UNVERIFIED',
    });
    expect(r.day_results[0].scope_of_check.context_ids).toContain(id(8));
    expect(r.apply_groups.flatMap((g) => g.resulting_order)).not.toContain(id(8));
  });
  it('rejects occurrence caps and cancellation before acquisition; timeout keeps completed scope accounting', async () => {
    const s = snapshot(),
      r = request(s);
    const excessive: DayScope = {
      ...r.days[0],
      requested: Array.from({ length: 51 }, (_, i) => ({ activity_id: id(500 + i) })),
    };
    await expect(
      svc.preview(s, { ...r, days: [excessive] }, Date.now() + 1000, signal()),
    ).rejects.toMatchObject({ actual: 51, limit: 50 });
    const wide = {
      ...s,
      activities: Array.from({ length: 501 }, (_, i) => activity(i + 1, dates[0])),
    };
    await expect(svc.preview(wide, r, Date.now() + 1000, signal())).rejects.toMatchObject({
      actual: 501,
      limit: 500,
    });
    const c = new AbortController();
    c.abort();
    await expect(svc.preview(s, r, Date.now() + 1000, c.signal)).rejects.toThrow('CANCELLED');
    expect(query).not.toHaveBeenCalled();
    expect(adapter.matrix).not.toHaveBeenCalled();
    const result = await svc.preview(s, r, Date.now() - 1, signal());
    expect(result.evaluations).toBe(0);
    expect(result.counts).toMatchObject({ requested: 4, unplaced: 4 });
    expect(result.apply_groups).toEqual([]);
  });
  it('E2-10 accounts for every visit in a mixed day without changing unavailable activities', async () => {
    const s = snapshot();
    const date = dates[0];
    s.activities = [1, 2, 3, 4].map((i) => activity(i, date));
    const facts = s.selected_locations.map((s) => s.planning_facts);
    facts[1].region = field({ code: '56', boundary_revision: DSS_BOUNDARY_V1.revision });
    facts[2].region = field<NonNullable<PlanningFacts['region']['value']>>(null);
    facts[3].coordinates = field<NonNullable<PlanningFacts['coordinates']['value']>>(null);
    const req = request(s);
    req.days = [req.days[0]];
    const response = await svc.preview(s, req, Date.now() + 2000, signal());
    const [day] = response.day_results;
    const ids = s.activities.map((a) => a.id);
    expect(day.scope_of_check.requested_ids).toEqual(ids);
    expect(day.outcomes.map((v) => v.activity_id)).toEqual(ids);
    expect(day.counts).toEqual({
      requested: 4,
      scheduled_checked: 1,
      scheduled_conditional: 0,
      retained_fixed: 0,
      unplaced: 3,
    });
    expect(day.proposal_assessment.completeness).toBe('PARTIAL');
    expect(day.outcomes[0].status).toBe('SCHEDULED_CHECKED');
    expect(day.outcomes.slice(1)).toEqual([
      { activity_id: id(2), status: 'UNPLACED', reason: 'OUTSIDE_SUPPORTED_REGION' },
      { activity_id: id(3), status: 'UNPLACED', reason: 'ADMIN_SCOPE_UNVERIFIED' },
      { activity_id: id(4), status: 'UNPLACED', reason: 'MISSING_COORDINATE' },
    ]);
    expect(response.apply_groups).toHaveLength(1);
    const [group] = response.apply_groups;
    expect(group.before_order).toEqual(ids);
    expect(group.resulting_order).toEqual(ids);
    expect(group.operations.filter((op) => op.type !== 'REORDER')).toEqual([
      {
        type: 'SET_TIME',
        activity_id: id(1),
        starts_at: day.outcomes[0].timing!.starts_at,
        ends_at: day.outcomes[0].timing!.ends_at,
      },
    ]);
  });
  it('charges each daily matrix against the 200-node request budget even when places repeat across days', async () => {
    const s = snapshot(),
      req = request(s);
    s.selected_locations = Array.from({ length: 67 }, (_, i) => selection(i + 1));
    const datesToCheck = [...dates, '2026-12-09'];
    s.activities = datesToCheck.flatMap((date, day) =>
      s.selected_locations.map((loc, i) => ({
        ...activity(1000 + 100 * day + i, date),
        selected_location_id: loc.id,
      })),
    );
    req.days = datesToCheck.map((date, day) => ({
      scheduled_date: date,
      available_windows: [
        { starts_at: date + 'T08:00:00+07:00', ends_at: date + 'T10:00:00+07:00' },
      ],
      requested: [{ activity_id: id(1000 + 100 * day) }],
      movable_activity_ids: [],
    }));
    await expect(svc.preview(s, req, Date.now() + 2000, signal())).rejects.toMatchObject({
      actual: 201,
      limit: 200,
    });
    expect(adapter.matrix).not.toHaveBeenCalled();
    // The third day still contains 67 occurrences, but two share a routing node.
    s.activities[200].selected_location_id = s.activities[199].selected_location_id;
    const within = await svc.preview(s, req, Date.now() + 2000, signal());
    expect(within.counts.requested).toBe(3);
    expect(adapter.matrix.mock.calls.map(([nodes]) => nodes.length)).toEqual([67, 67, 66]);
  });
  describe('day assignment', () => {
    const profile = { priority: 5, area: 'Hoi An', duration_min: 45, preferred: [], meals: [] };
    /** Saved places 11-14 from the catalogue, approved by the team; nothing scheduled yet. */
    function trip() {
      const s = snapshot();
      s.activities = [];
      s.selected_locations.forEach((l) => {
        l.planning_facts.canonical_key = 'key-' + l.id;
        l.planning_facts.coordinates.value!.quality = 'PROVIDER_REPORTED';
        l.planning_facts.hours.value = {
          ...l.planning_facts.hours.value!,
          windows: [1, 2].map((weekday) => ({ weekday, start_minute: 480, end_minute: 1200 })),
        };
      });
      query.mockImplementation(async (sql: string) => ({
        rows: /JOIN pois/.test(sql)
          ? s.selected_locations.map((l) => ({
              ...profile,
              wolfari_key: l.planning_facts.canonical_key,
              category: 'museum',
              planning_facts: null,
              province_code: '48',
              approved_on: '2026-12-27',
            }))
          : [{ id: 'catalog-7' }],
      }));
      return s;
    }
    const assign = (s: Snapshot, over: Partial<AssignDaysRequest> = {}): AssignDaysRequest => ({
      kind: 'ASSIGN_DAYS',
      expected_plan_version: 8,
      travel_mode: 'DRIVING',
      pace: 'BALANCED',
      meal_breaks: false,
      base_location_id: null,
      baseline: { kind: 'SAVED_ORDER' },
      days: dates.map((date) => ({
        date,
        window: { starts_at: date + 'T08:00:00+07:00', ends_at: date + 'T14:00:00+07:00' },
      })),
      pool: s.selected_locations.map((l) => ({
        selected_location_id: l.id,
        occurrence_key: 'auto:' + l.id,
      })),
      fixed_day: [],
      ...over,
    });
    const run = (s: Snapshot, request: AssignDaysRequest) =>
      svc.assignDays(s, request, Date.now() + 4000, signal());

    it('returns an ordinary request that previews to the same checked plan', async () => {
      const s = trip();
      const { scope, unassigned, before, areas } = await run(s, assign(s));
      expect(unassigned).toEqual([]);
      expect(scope).toMatchObject({
        expected_plan_version: 8,
        travel_mode: 'DRIVING',
        apply_mode: 'ORDER_AND_TIME',
        meal_breaks: false,
      });
      expect(areas).toEqual(dates.map((date) => ({ date, areas: ['Hoi An'] })));
      expect(before.overlaps).toBe(0);
      s.candidates = scope.days.flatMap((day) =>
        day.requested.flatMap((ref) =>
          'occurrence_key' in ref
            ? [
                {
                  ...ref,
                  candidate_visit_id: 'c-' + ref.occurrence_key,
                  scheduled_date: day.scheduled_date,
                },
              ]
            : [],
        ),
      );
      const preview = await svc.preview(s, scope, Date.now() + 4000, signal());
      expect(preview.counts).toMatchObject({ requested: 4, unplaced: 0 });
      expect(preview.day_results.map((d) => d.ordered_occurrence_ids)).toEqual(
        scope.days.map((d) =>
          d.requested.map((ref) => 'c-' + ('occurrence_key' in ref ? ref.occurrence_key : '')),
        ),
      );
      // The team approved these places, so nothing about them is left to verify.
      const notes = preview.day_results.flatMap((d) =>
        d.unchecked_constraints.map((n) => n.reason),
      );
      expect(new Set(notes)).toEqual(new Set(['MOCK_ROUTE_EVIDENCE']));
      expect(preview.quality).toMatchObject({ closed_visits: 0, overlaps: 0, tight_transfers: 0 });
      expect(preview.day_results[0]).toMatchObject({ breaks: [], travel: { minutes: 0, km: 0 } });
      expect(preview.day_results[0].outcomes[0]).toHaveProperty('explanation.reasons');
    });
    it('keeps activities on their day, moves only what may move, and starts from the base', async () => {
      const s = trip();
      const [dated, locked, loose] = [
        activity(1, dates[1]),
        activity(2, dates[0]),
        activity(3, dates[0]),
      ];
      for (const a of [dated, locked]) {
        a.starts_at = a.effective_date + 'T09:00:00+07:00';
        a.ends_at = a.effective_date + 'T09:30:00+07:00';
      }
      Object.assign(loose, { scheduled_date: null, effective_date: null });
      s.activities = [dated, locked, loose];
      const { scope } = await run(
        s,
        assign(s, {
          base_location_id: id(14),
          pool: [{ activity_id: loose.id }],
          fixed_day: [
            { activity_id: dated.id, date: dates[1], movable: true },
            { activity_id: locked.id, date: dates[0], movable: false },
          ],
        }),
      );
      const refs = new Map(scope.days.map((d) => [d.scheduled_date, d]));
      expect(refs.get(dates[1])!.requested).toContainEqual({ activity_id: dated.id });
      expect(refs.get(dates[1])!.movable_activity_ids).toEqual([dated.id]);
      expect(refs.get(dates[0])!.requested).toContainEqual({ activity_id: locked.id });
      expect(refs.get(dates[0])!.movable_activity_ids).toEqual([]);
      expect(scope.days.flatMap((d) => d.requested)).toContainEqual({ activity_id: loose.id });
      for (const day of scope.days)
        expect(day).toMatchObject({
          start_anchor: { selected_location_id: id(14) },
          end_anchor: { selected_location_id: id(14) },
        });
    });
    it('gives every place it leaves out a true reason', async () => {
      const s = trip();
      const facts = s.selected_locations.map((l) => l.planning_facts);
      facts.forEach((f) => (f.canonical_key = null));
      facts[0].coordinates = field<NonNullable<PlanningFacts['coordinates']['value']>>(null);
      facts[1].region = field({ code: '56', boundary_revision: DSS_BOUNDARY_V1.revision });
      facts[2].hours.value = {
        ...facts[2].hours.value!,
        windows: [{ weekday: 5, start_minute: 480, end_minute: 600 }],
      };
      const { scope, unassigned } = await run(s, assign(s));
      expect(unassigned).toEqual([
        { selected_location_id: id(11), reason: 'NEEDS_LOCATION' },
        { selected_location_id: id(12), reason: 'OUTSIDE_SUPPORTED_REGION' },
        { selected_location_id: id(13), reason: 'CLOSED_ON_THESE_DAYS' },
      ]);
      expect(scope.days.flatMap((d) => d.requested)).toHaveLength(1);
      const nothing = await run(s, assign(s, { pool: assign(s).pool.slice(0, 3) }));
      expect(nothing.scope.days).toEqual([]);
      expect(nothing.unassigned).toHaveLength(3);
    });
    it('plans a place without a known visit length for an hour, and says so in the request', async () => {
      const s = trip();
      const [place] = s.selected_locations;
      place.planning_facts.canonical_key = null;
      place.planning_facts.duration_minutes = field<number>(null);
      const { scope } = await run(s, assign(s, { pool: assign(s).pool.slice(0, 1) }));
      expect(scope.days[0]?.duration_overrides ?? scope.days[1]?.duration_overrides).toEqual([
        expect.objectContaining({ minutes: 60 }),
      ]);
    });
    it('refuses more places than one matrix can hold before asking for roads', async () => {
      const s = trip();
      const pool = Array.from({ length: 101 }, () => ({
        selected_location_id: id(11),
        occurrence_key: 'x',
      }));
      await expect(run(s, assign(s, { pool }))).rejects.toMatchObject({ actual: 101, limit: 100 });
      expect(adapter.matrix).not.toHaveBeenCalled();
    });
  });
  it('fetches only directed checkable DS04 adjacencies; no mode performs zero route IO', async () => {
    const s = snapshot();
    s.activities[0].starts_at = dates[0] + 'T14:00:00Z';
    s.activities[0].ends_at = dates[0] + 'T15:00:00Z';
    s.activities[1].starts_at = dates[0] + 'T15:10:00Z';
    s.activities[1].ends_at = dates[0] + 'T16:00:00Z';
    const cancel = signal(),
      limit = Date.now() + 1000;
    const none = await svc.validate(s, {}, limit, cancel);
    expect(none).toMatchObject({ legs: [], unchecked_reason: 'TRAVEL_MODE_NOT_PROVIDED' });
    expect(adapter.legs).not.toHaveBeenCalled();
    const checked = await svc.validate(s, { travel_mode: 'CYCLING' }, limit, cancel);
    expect(adapter.matrix).not.toHaveBeenCalled();
    expect(adapter.legs).toHaveBeenCalledTimes(1);
    const [pairs, opts] = adapter.legs.mock.calls[0];
    expect(pairs).toEqual([
      {
        from: expect.objectContaining({ latitude: 16.01 }),
        to: expect.objectContaining({ latitude: 16.02 }),
      },
    ]);
    expect(opts).toMatchObject({ mode: 'CYCLING', deadlineMs: limit, signal: cancel });
    expect(checked.legs).toMatchObject([
      { durationMs: 2700000, evidenceId: 'fixture-table', isMock: true, stale: false },
    ]);
    expect(query).not.toHaveBeenCalled();
  });
});
