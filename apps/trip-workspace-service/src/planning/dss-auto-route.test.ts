import { randomUUID } from 'node:crypto';
import type { DatabaseProvider } from '@wolfari/database';
import type { AssignDaysRequest, PlanQuality, RouteOrderRequest } from '@wolfari/dss-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readEffectiveDresscode } from '../dresscode/v11-read-model';
import type { QueryClient } from '../trip-common';
import { DssRouteService } from './dss-route.service';
import type { DssActivity, DssSnapshot } from './dss-snapshot';
import { ACCESS_SQL } from './plan.projection';
import type { TravelClient } from './travel.client';

vi.mock('../dresscode/v11-read-model', () => ({ readEffectiveDresscode: vi.fn(async () => ({})) }));

const MINUTE = 60_000;
const days = ['2032-01-16', '2032-01-17'];
const at = (date: string, clock: string) => new Date(`${date}T${clock}:00+07:00`).toISOString();
const clock = (value: string | null) =>
  value && new Date(Date.parse(value) + 7 * 60 * MINUTE).toISOString().slice(11, 16);
const quality = (over: Partial<PlanQuality> = {}): PlanQuality => ({
  travel_minutes: 40,
  travel_km: 18.5,
  closed_visits: 0,
  tight_transfers: 0,
  overlaps: 0,
  ...over,
});

type Row = DssActivity & { title: string; status: string; created: boolean };
type Place = { id: string; name: string; category: string; located: boolean };

/** Travel stand-in: one hour per visit, a quarter of an hour between them, around fixed times. */
function schedule(scope: RouteOrderRequest, snapshot: DssSnapshot) {
  const zero = {
    requested: 0,
    scheduled_checked: 0,
    scheduled_conditional: 0,
    retained_fixed: 0,
    unplaced: 0,
  };
  const total = { ...zero };
  const apply_groups: unknown[] = [];
  const assess = (c: typeof zero) => ({
    completeness: 'COMPLETE',
    feasibility: 'INDETERMINATE',
    scheduled: c.scheduled_conditional,
    retained_fixed: c.retained_fixed,
    unplaced: 0,
  });
  const day_results = scope.days.map((day, index) => {
    const date = day.scheduled_date;
    const present = snapshot.activities.filter((a) => a.effective_date === date);
    const asked = day.requested.map((ref) => {
      if ('activity_id' in ref)
        return { id: ref.activity_id, identity: { activity_id: ref.activity_id } };
      const { candidate_visit_id, occurrence_key, selected_location_id } = snapshot.candidates.find(
        (c) => c.occurrence_key === ref.occurrence_key,
      )!;
      const identity = { candidate_visit_id, occurrence_key, selected_location_id };
      return { id: candidate_visit_id, identity };
    });
    const flexible = new Set(
      asked
        .map((v) => v.id)
        .filter((id) => {
          const saved = present.find((a) => a.id === id);
          return !saved?.starts_at || day.movable_activity_ids.includes(id);
        }),
    );
    const busy = present.filter((a) => a.starts_at && !flexible.has(a.id));
    let cursor = Date.parse(day.available_windows[0]!.starts_at);
    const counts = { ...zero, requested: asked.length };
    const outcomes = asked.map(({ id, identity }) => {
      const saved = present.find((a) => a.id === id);
      const fixed = !flexible.has(id);
      if (!fixed)
        for (const stop of busy)
          if (
            Date.parse(stop.starts_at!) < cursor + 60 * MINUTE &&
            cursor < Date.parse(stop.ends_at!)
          )
            cursor = Date.parse(stop.ends_at!) + 15 * MINUTE;
      const starts_at = fixed ? saved!.starts_at! : new Date(cursor).toISOString();
      const ends_at = fixed ? saved!.ends_at! : new Date(cursor + 60 * MINUTE).toISOString();
      if (!fixed) cursor += 75 * MINUTE;
      counts[fixed ? 'retained_fixed' : 'scheduled_conditional']++;
      return {
        ...identity,
        status: fixed ? 'RETAINED_FIXED' : 'SCHEDULED_CONDITIONAL',
        timing: {
          starts_at,
          ends_at,
          duration_minutes: (Date.parse(ends_at) - Date.parse(starts_at)) / MINUTE,
          duration_origin: 'SAVED',
          duration_policy_version: null,
        },
        explanation: {
          reasons: fixed ? ['FIXED'] : ['BEST_TIME', 'NEAR_PREVIOUS'],
          travel_from_previous: { minutes: 15, km: 4.2 },
          open: { start: '06:00', end: '24:00' },
        },
      };
    });
    for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += counts[key];
    const start = (id: string) =>
      outcomes.find((o) => ('activity_id' in o ? o.activity_id : o.candidate_visit_id) === id)
        ?.timing.starts_at ??
      present.find((a) => a.id === id)?.starts_at ??
      '';
    const context = present.map((a) => a.id).filter((id) => !asked.some((v) => v.id === id));
    const order = [...context, ...asked.map((v) => v.id)].sort((a, b) =>
      start(a).localeCompare(start(b)),
    );
    const operations = outcomes.flatMap((o) => {
      if (o.status === 'RETAINED_FIXED') return [];
      const id = 'activity_id' in o ? o.activity_id : o.candidate_visit_id;
      const { starts_at, ends_at } = o.timing;
      return [
        ...('activity_id' in o
          ? []
          : [
              {
                type: 'CREATE_ACTIVITY',
                candidate_visit_id: id,
                selected_location_id: o.selected_location_id,
                scheduled_date: date,
                duration_minutes: o.timing.duration_minutes,
              },
            ]),
        { type: 'SET_TIME', activity_id: id, starts_at, ends_at },
      ];
    });
    if (operations.length)
      apply_groups.push({
        item_id: String(index + 1).repeat(24),
        dates: [date],
        before_order: present.map((a) => a.id),
        resulting_order: order,
        operations: [...operations, { type: 'REORDER', activity_ids: order }],
      });
    return {
      scheduled_date: date,
      scope_of_check: { requested_ids: asked.map((v) => v.id), context_ids: context },
      outcomes,
      ordered_occurrence_ids: order,
      breaks: [{ kind: 'LUNCH', starts_at: at(date, '12:00'), ends_at: at(date, '13:00') }],
      travel: { minutes: 20, km: 9.3 },
      counts,
      proposal_assessment: assess(counts),
      resulting_plan_assessment: assess(counts),
      assumptions: [],
      warnings: [],
      unchecked_constraints: [],
    };
  });
  return {
    day_results,
    counts: total,
    apply_groups,
    quality: quality(),
    proposal_assessment: assess(total),
    resulting_plan_assessment: assess(total),
    provider_evidence: [],
    decision_evidence_hash: 'a'.repeat(64),
    search_stop_reason: 'SEARCH_COMPLETED',
    versions: {
      algorithm: 'test',
      policy: 'test',
      config: 'test',
      catalog: 'test',
      enrichment: 'test',
      graph: null,
      profile: null,
    },
  };
}

function travelStub() {
  const calls: { request: AssignDaysRequest | RouteOrderRequest; deadline: number }[] = [];
  const stub = {
    calls,
    before: quality({ travel_minutes: 95, travel_km: 52 }),
    assign(request: AssignDaysRequest): Record<string, unknown> {
      const fixed = request.fixed_day;
      const scheduled = request.days.map((day, i) => ({
        scheduled_date: day.date,
        available_windows: [day.window],
        requested: [
          ...fixed.filter((a) => a.date === day.date).map(({ activity_id }) => ({ activity_id })),
          ...request.pool
            .filter((_, k) => k % request.days.length === i)
            .map((v) => ('activity_id' in v ? v : { ...v, intent: 'CREATE_ACTIVITY' as const })),
        ],
        movable_activity_ids: fixed
          .filter((a) => a.movable && a.date === day.date)
          .map((a) => a.activity_id),
      }));
      return {
        scope: {
          expected_plan_version: request.expected_plan_version,
          travel_mode: request.travel_mode,
          apply_mode: 'ORDER_AND_TIME',
          meal_breaks: request.meal_breaks,
          days: scheduled.filter((day) => day.requested.length),
        },
        unassigned: [],
        before: stub.before,
        areas: request.days.map((day) => ({ date: day.date, areas: ['Sơn Trà'] })),
      };
    },
    dss: async (
      _method: string,
      snapshot: DssSnapshot,
      request: AssignDaysRequest | RouteOrderRequest,
      _correlation: string,
      deadline: number,
    ): Promise<unknown> => {
      calls.push({ request, deadline });
      return structuredClone(
        'kind' in request ? stub.assign(request) : schedule(request, snapshot),
      );
    },
  };
  return stub;
}

/** The Trip tables that a preview, Apply and Undo touch, with real rollback and one writer at a time. */
class PlanStore {
  trip: string = randomUUID();
  owner: string = randomUUID();
  viewer: string = randomUUID();
  state = {
    version: 5,
    activities: [] as Row[],
    receipts: new Map<string, Record<string, unknown>>(),
    operations: new Map<string, Record<string, unknown>>(),
    events: [] as { changed_entities: { type: string; id: string; action: string }[] }[],
    audits: [] as string[],
  };
  places: Place[] = [];
  startAt = at(days[0]!, '08:00');
  private queue: Promise<unknown> = Promise.resolve();

  addPlace(name: string, category: string, located = true) {
    const row = { id: randomUUID(), name, category, located };
    this.places.push(row);
    return row;
  }
  addActivity(title: string, over: Partial<Row> = {}) {
    const row: Row = {
      id: randomUUID(),
      title,
      status: 'TODO',
      created: false,
      position: this.state.activities.length,
      scheduled_date: null,
      starts_at: null,
      ends_at: null,
      selected_location_id: null,
      activity_type: 'OTHER',
      duration_minutes: null,
      ...over,
    };
    this.state.activities.push(row);
    return row;
  }
  plan() {
    return [...this.state.activities]
      .sort((a, b) => a.position - b.position)
      .map(({ title, scheduled_date, starts_at, ends_at }) => ({
        title,
        scheduled_date,
        starts_at,
        ends_at,
      }));
  }
  withTransaction = <T>(work: (client: QueryClient) => Promise<T>): Promise<T> => {
    const run = this.queue.then(async () => {
      const saved = structuredClone(this.state);
      try {
        return await work({ query: this.query } as unknown as QueryClient);
      } catch (error) {
        this.state = saved;
        throw error;
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  };
  private query = async (sql: string, args: unknown[] = []): Promise<{ rows: unknown[] }> => {
    const { state } = this;
    const [first, second, third, fourth, fifth, sixth] = args as [
      never,
      never,
      never,
      never,
      never,
      never,
    ];
    const byPosition = [...state.activities].sort((a, b) => a.position - b.position);
    const find = (id: string) => state.activities.find((a) => a.id === id)!;
    if (sql.startsWith(ACCESS_SQL))
      return {
        rows: [this.owner, this.viewer].includes(second)
          ? [
              {
                id: this.trip,
                start_at: this.startAt,
                end_at: at(days[1]!, '22:00'),
                timezone: 'Asia/Ho_Chi_Minh',
                plan_edit_policy: 'OWNER_ONLY',
                plan_version: state.version,
                export_revision: state.version,
                archived_at: null,
                role: args[1] === this.owner ? 'OWNER' : 'MEMBER',
                selected_editor: false,
              },
            ]
          : [],
      };
    if (sql.startsWith('SELECT id,activity_type,status')) return { rows: byPosition };
    if (sql.startsWith('SELECT id,latitude IS NOT NULL'))
      return { rows: this.places.map((p) => ({ ...p, categories: [p.category] })) };
    if (sql.includes('FROM activities a WHERE trip_id=$1 AND')) {
      const dates = args[1] as string[],
        named = args[3] as string[];
      const day = (a: Row) =>
        a.scheduled_date ??
        (a.starts_at &&
          new Date(Date.parse(a.starts_at) + 7 * 60 * MINUTE).toISOString().slice(0, 10));
      return {
        rows: structuredClone(
          byPosition.filter((a) => dates.includes(day(a) ?? '') || named.includes(a.id)),
        ),
      };
    }
    if (sql.includes('FROM selected_locations'))
      return {
        rows: this.places
          .filter((p) => (args[1] as string[]).includes(p.id))
          .map((p) => ({
            id: p.id,
            name: p.name,
            source: 'PROVIDER',
            provider: 'WOLFARI',
            provider_place_id: p.id,
            latitude: p.located ? '16.06' : null,
            longitude: p.located ? '108.24' : null,
            opening_hours: null,
            categories: [p.category],
          })),
      };
    if (sql.startsWith('INSERT INTO recommendation_receipts')) {
      const row = {
        id: randomUUID(),
        trip_id: first,
        base_plan_version: third,
        proposal: JSON.parse(fourth),
        status: 'PREVIEWED',
        input_hash: sixth,
        evidence_hash: args[6],
        proposal_schema_version: 'dss-route-v1',
        recommendation_type: 'ROUTE_ORDER',
        created_at: at(days[0]!, '07:00'),
        expires_at: at(days[0]!, '07:30'),
        expired: false,
        applied_plan_version: null,
        apply_outcome: null,
      };
      state.receipts.set(row.id, row);
      return { rows: [structuredClone(row)] };
    }
    if (sql.startsWith("UPDATE recommendation_receipts SET status='APPLIED'")) {
      const row = state.receipts.get(first)!;
      Object.assign(row, {
        status: 'APPLIED',
        applied_plan_version: fourth,
        apply_outcome: JSON.parse(fifth),
      });
      return { rows: [structuredClone(row)] };
    }
    if (sql.startsWith('UPDATE recommendation_receipts')) {
      const row = state.receipts.get(first)!;
      row.apply_outcome = { ...(row.apply_outcome as object), undone_plan_version: second };
      return { rows: [structuredClone(row)] };
    }
    if (sql.includes('FROM recommendation_receipts')) {
      const row = state.receipts.get(first);
      return { rows: row ? [structuredClone(row)] : [] };
    }
    if (sql.includes('FROM trip_operations')) {
      const row = state.operations.get(first);
      return { rows: row ? [row] : [] };
    }
    if (sql.startsWith('INSERT INTO trip_operations'))
      state.operations.set(first, {
        trip_id: second,
        operation_type: third,
        actor_user_id: fourth,
        request_hash: fifth,
        state: 'SUCCEEDED',
        outcome: args[6],
      });
    else if (sql.startsWith('SELECT id,position FROM activities'))
      return { rows: byPosition.map(({ id, position }) => ({ id, position })) };
    else if (sql.startsWith('INSERT INTO activities'))
      state.activities.push({
        id: first,
        title: fourth,
        position: fifth,
        starts_at: sixth,
        ends_at: args[6] as string,
        scheduled_date: args[7] as string | null,
        selected_location_id: third,
        activity_type: args[12] as string,
        duration_minutes: args[9] as number,
        status: 'TODO',
        created: true,
      });
    else if (sql.startsWith('UPDATE activities a SET position=')) {
      const rows: { id: string }[] = [];
      for (const [position, id] of (second as string[]).entries()) {
        const row = find(id);
        const i = (third as string[]).indexOf(id);
        const next = {
          position,
          starts_at: i < 0 ? row.starts_at : fourth[i],
          ends_at: i < 0 ? row.ends_at : fifth[i],
          scheduled_date: i < 0 ? row.scheduled_date : sixth[i],
        };
        if ((Object.keys(next) as (keyof typeof next)[]).some((key) => next[key] !== row[key]))
          rows.push({ id });
        Object.assign(row, next);
      }
      return { rows };
    } else if (sql.startsWith('UPDATE activities SET position=$3,starts_at'))
      Object.assign(find(second), {
        position: third,
        starts_at: fourth,
        ends_at: fifth,
        scheduled_date: null,
      });
    else if (sql.startsWith('UPDATE activities SET position=$3')) find(second).position = third;
    else if (sql.startsWith('DELETE FROM activities'))
      state.activities = state.activities.filter((a) => !(second as string[]).includes(a.id));
    else if (sql.startsWith('UPDATE trips SET plan_version')) state.version++;
    else if (sql.startsWith('INSERT INTO outbox_events')) state.events.push(JSON.parse(sixth));
    else if (sql.startsWith('INSERT INTO trip_audit_logs')) state.audits.push(third);
    return { rows: [] };
  };
}

function setup() {
  const store = new PlanStore();
  const travel = travelStub();
  const service = new DssRouteService(
    store as unknown as DatabaseProvider,
    travel as unknown as TravelClient,
  );
  const preview = (auto: Record<string, unknown> = {}, actor = store.owner) =>
    service.preview(
      {
        actor_user_id: actor,
        trip_id: store.trip,
        request_json: JSON.stringify({ expected_plan_version: store.state.version, auto }),
      },
      randomUUID(),
      Date.now() + 8000,
    );
  type Preview = Awaited<ReturnType<typeof preview>>;
  const apply = (p: Preview, key = randomUUID(), actor = store.owner) =>
    service.applyIfRoute(
      {
        actor_user_id: actor,
        recommendation_id: p.id,
        apply_request_id: key,
        expected_plan_version: p.base_plan_version,
        item_ids: p.apply_groups.map((group) => group.item_id),
      },
      randomUUID(),
    );
  const undo = (p: Preview, key = randomUUID(), actor = store.owner) =>
    service.undo(
      { actor_user_id: actor, recommendation_id: p.id, undo_request_id: key },
      randomUUID(),
    );
  return { store, travel, preview, apply, undo };
}
const conflict = (reason: string) => ({
  code: 'STATE_CONFLICT',
  status: 409,
  details: { reason },
});

beforeEach(() => vi.mocked(readEffectiveDresscode).mockClear());

describe('Automatic plan from saved places', () => {
  it('asks Travel for days, then for a schedule, within one deadline', async () => {
    const { store, travel, preview } = setup();
    const [beach, temple] = [
      store.addPlace('Mỹ Khê', 'beach'),
      store.addPlace('Linh Ứng', 'temple'),
    ];
    const hotel = store.addPlace('Khách sạn', 'accommodation');
    const deadline = Date.now() + 8000;
    const result = await preview();
    const [assign, route] = travel.calls;
    expect(assign!.request).toMatchObject({
      kind: 'ASSIGN_DAYS',
      base_location_id: hotel.id,
      pool: [{ selected_location_id: beach.id }, { selected_location_id: temple.id }],
    });
    expect(route!.request).toEqual(result.scope);
    expect(assign!.deadline).toBeLessThan(deadline - 2000);
    expect(route!.deadline).toBeGreaterThan(assign!.deadline);

    expect(result).toMatchObject({ status: 'PREVIEWED', can_apply: true, can_undo: false });
    expect(result.summary).toEqual({
      baseline: 'SAVED_ORDER',
      before: travel.before,
      after: quality(),
      comparable: true,
      scheduled: 2,
      requested: 2,
      days: days.map((date) => ({
        date,
        visits: 1,
        areas: ['Sơn Trà'],
        starts_at: at(date, '08:00'),
        ends_at: at(date, '09:00'),
        travel_minutes: 20,
        travel_km: 9.3,
      })),
      unassigned: [],
    });
    expect(result.day_results[0]).toMatchObject({
      breaks: [{ kind: 'LUNCH' }],
      outcomes: [{ explanation: { reasons: ['BEST_TIME', 'NEAR_PREVIOUS'] } }],
    });
    // A preview never touches the plan.
    expect(store.state.activities).toEqual([]);
    expect(store.state.version).toBe(5);
  });

  it('starts the first day when the trip does', async () => {
    const { store, preview } = setup();
    store.startAt = at(days[0]!, '14:00');
    store.addPlace('Mỹ Khê', 'beach');
    const { summary } = await preview();
    expect(clock(summary!.days[0]!.starts_at)).toBe('14:00');
  });

  it('reports what was left out, and does not call a shorter list a saving', async () => {
    const { store, travel, preview } = setup();
    store.addPlace('Mỹ Khê', 'beach');
    const far = store.addPlace('Hồ Xuân Hương', 'nature_area');
    const assign = travel.assign;
    travel.assign = (request) => ({
      ...assign({ ...request, pool: request.pool.slice(0, 1) }),
      unassigned: [{ selected_location_id: far.id, reason: 'OUTSIDE_SUPPORTED_REGION' }],
    });
    expect((await preview()).summary).toMatchObject({
      scheduled: 1,
      requested: 2,
      unassigned: [{ selected_location_id: far.id, reason: 'OUTSIDE_SUPPORTED_REGION' }],
    });
    // New stops next to a plan with times: more visits after than before.
    const visit = store.addActivity('Bảo tàng', {
      selected_location_id: store.addPlace('Bảo tàng Chăm', 'museum').id,
      starts_at: at(days[0]!, '09:00'),
      ends_at: at(days[0]!, '10:00'),
    });
    travel.assign = assign;
    const mixed = (await preview()).summary!;
    expect(mixed).toMatchObject({ baseline: 'CURRENT_PLAN', comparable: false });
    expect(store.state.activities).toEqual([visit]);
  });

  it('answers 422 with the shared reason when no place fits', async () => {
    const { store, travel, preview } = setup();
    const places = [store.addPlace('A', 'beach'), store.addPlace('B', 'museum')];
    let reasons = ['OUTSIDE_SUPPORTED_REGION', 'OUTSIDE_SUPPORTED_REGION'];
    travel.assign = (request) => ({
      scope: {
        expected_plan_version: request.expected_plan_version,
        travel_mode: 'DRIVING',
        apply_mode: 'ORDER_AND_TIME',
        meal_breaks: true,
        days: [],
      },
      unassigned: places.map((p, i) => ({ selected_location_id: p.id, reason: reasons[i] })),
      before: quality(),
      areas: [],
    });
    const refused = (reason: string) => ({
      code: 'UNSUPPORTED_DSS_SCOPE',
      status: 422,
      details: { reason },
    });
    await expect(preview()).rejects.toMatchObject(refused('OUTSIDE_SUPPORTED_REGION'));
    reasons = ['OUTSIDE_SUPPORTED_REGION', 'DAYS_FULL'];
    await expect(preview()).rejects.toMatchObject(refused('NO_PLACE_FITS'));
    expect(store.state.receipts.size).toBe(0);
  });

  it.each([
    [
      'a place Trip did not ask about',
      (s: never[]) => s.push({ activity_id: randomUUID() } as never),
    ],
    ['a place answered twice', (s: never[]) => s.push(s[0]!)],
    ['a missing place', (s: never[]) => s.pop()],
  ])('rejects an assignment with %s', async (_name, change) => {
    const { store, travel, preview } = setup();
    store.addPlace('A', 'beach');
    store.addPlace('B', 'museum');
    const assign = travel.assign;
    travel.assign = (request) => {
      const answer = assign(request) as { scope: { days: { requested: never[] }[] } };
      change(answer.scope.days[0]!.requested);
      return answer;
    };
    await expect(preview()).rejects.toMatchObject({
      status: 503,
      details: { reason: 'INVALID_DSS_PROPOSAL' },
    });
  });
});

describe('Repairing a plan that has times', () => {
  it('separates overlapping visits and leaves a lunch without a location alone', async () => {
    const { store, travel, preview, apply } = setup();
    const spot = (name: string) => store.addPlace(name, 'attraction').id;
    const visit = (title: string, from: string, to: string) =>
      store.addActivity(title, {
        selected_location_id: spot(title),
        starts_at: at(days[0]!, from),
        ends_at: at(days[0]!, to),
      });
    visit('Ngũ Hành Sơn', '09:00', '11:00');
    visit('Linh Ứng', '10:00', '11:30');
    visit('Cầu Rồng', '12:15', '13:00');
    const lunch = store.addActivity('Ăn trưa', {
      starts_at: at(days[0]!, '12:00'),
      ends_at: at(days[0]!, '13:00'),
    });
    travel.before = quality({ overlaps: 2 });
    const result = await preview();
    const asked = travel.calls[0]!.request as AssignDaysRequest;
    expect(asked.baseline).toEqual({ kind: 'CURRENT_PLAN' });
    expect(asked.fixed_day.map((item) => item.movable)).toEqual([true, true, true]);
    expect(result.day_results[0]!.scope_of_check.context_ids).toEqual([lunch.id]);
    expect(result.summary).toMatchObject({
      baseline: 'CURRENT_PLAN',
      before: { overlaps: 2 },
      after: { overlaps: 0 },
      comparable: true,
      scheduled: 3,
      requested: 3,
    });
    await apply(result);
    const plan = store.plan();
    expect(plan.map((a) => [a.title, clock(a.starts_at), clock(a.ends_at)])).toEqual([
      ['Ngũ Hành Sơn', '08:00', '09:00'],
      ['Linh Ứng', '09:15', '10:15'],
      ['Cầu Rồng', '10:30', '11:30'],
      ['Ăn trưa', '12:00', '13:00'],
    ]);
  });
});

describe('An overnight hotel stay in the plan', () => {
  it('does not count as a visit that fills the day, and keeps its place after Apply', async () => {
    const { store, travel, preview, apply } = setup();
    const hotel = store.addPlace('Khách sạn', 'accommodation');
    store.addPlace('Mỹ Khê', 'beach');
    const stay = store.addActivity('Ở khách sạn', {
      selected_location_id: hotel.id,
      starts_at: at(days[0]!, '08:00'),
      ends_at: at(days[1]!, '11:00'),
    });
    const lunch = store.addActivity('Ăn trưa tại khách sạn', {
      selected_location_id: hotel.id,
      starts_at: at(days[0]!, '12:00'),
      ends_at: at(days[0]!, '13:00'),
    });
    const result = await preview();
    expect((travel.calls[0]!.request as AssignDaysRequest).fixed_day).toEqual([
      { activity_id: lunch.id, date: days[0], movable: false },
    ]);
    const [stored] = store.state.receipts.values();
    const { snapshot } = stored!.proposal as { snapshot: DssSnapshot };
    expect(snapshot.activities.map((a) => a.id)).toEqual([lunch.id]);
    await apply(result);
    expect(store.plan()).toContainEqual(
      expect.objectContaining({ title: stay.title, starts_at: stay.starts_at }),
    );
    expect(store.plan().map((a) => a.title)).toContain('Mỹ Khê');
  });
});

describe('Apply and Undo of an automatic plan', () => {
  async function applied() {
    const h = setup();
    h.store.addPlace('Mỹ Khê', 'beach');
    h.store.addPlace('Bếp Trang', 'restaurant');
    h.store.addActivity('Mua quà');
    h.store.addActivity('Bảo tàng', {
      selected_location_id: h.store.addPlace('Bảo tàng Chăm', 'museum').id,
      starts_at: at(days[0]!, '15:00'),
      ends_at: at(days[0]!, '16:00'),
    });
    const original = h.store.plan();
    const proposal = await h.preview();
    const result = await h.apply(proposal);
    return { ...h, original, proposal, result };
  }

  it('creates activities of a type that packing and dress advice understand', async () => {
    const { store, result } = await applied();
    expect(result).toMatchObject({ status: 'APPLIED', can_apply: false, can_undo: true });
    expect(result!.summary).toBeDefined();
    expect(result!.applied).not.toHaveProperty('previous_order');
    const created = store.state.activities.filter((a) => a.created);
    expect(new Map(created.map((a) => [a.title, a.activity_type]))).toEqual(
      new Map([
        ['Mỹ Khê', 'BEACH'],
        ['Bếp Trang', 'FOOD'],
      ]),
    );
  });

  it('takes the whole plan back once, at a new version, and replays the same answer', async () => {
    const { store, original, proposal, undo } = await applied();
    expect(store.plan()).not.toEqual(original);
    const created = store.state.activities.filter((a) => a.created).map((a) => a.id);
    const key = randomUUID();
    const undone = await undo(proposal, key);
    expect(store.plan()).toEqual(original);
    expect(store.state.activities.map((a) => a.position).sort()).toEqual([0, 1]);
    expect(store.state.version).toBe(7);
    expect(undone).toMatchObject({
      status: 'APPLIED',
      can_undo: false,
      applied: { undone_plan_version: 7 },
    });
    const event = store.state.events.at(-1)!;
    expect(
      event.changed_entities
        .filter((c) => c.action === 'DELETE')
        .map((c) => c.id)
        .sort(),
    ).toEqual(created.sort());
    expect(event.changed_entities.some((c) => c.action === 'UPSERT')).toBe(true);
    expect(store.state.audits).toEqual(['APPLY_RECOMMENDATION', 'UNDO_RECOMMENDATION']);

    expect(await undo(proposal, key)).toEqual(undone);
    expect(store.state.version).toBe(7);
    await expect(undo(proposal)).rejects.toMatchObject(conflict('ALREADY_UNDONE'));
  });

  it('refuses to undo over somebody else’s later edit', async () => {
    const { store, proposal, undo } = await applied();
    store.state.version++;
    const plan = store.plan();
    await expect(undo(proposal)).rejects.toMatchObject(conflict('PLAN_CHANGED'));
    expect(store.plan()).toEqual(plan);
    expect(store.state.events).toHaveLength(1);
  });

  it('lets editors undo, and nobody undo a preview', async () => {
    const { store, proposal, undo, preview } = await applied();
    await expect(undo(proposal, randomUUID(), store.viewer)).rejects.toMatchObject({ status: 403 });
    await expect(undo(proposal, randomUUID(), randomUUID())).rejects.toMatchObject({ status: 404 });
    const next = await preview();
    await expect(undo(next)).rejects.toMatchObject(conflict('NOTHING_TO_UNDO'));
    // Receipts written before Undo existed do not know the old order.
    const receipt = store.state.receipts.get(proposal.id)!;
    delete (receipt.apply_outcome as { previous_order?: unknown }).previous_order;
    await expect(undo(proposal)).rejects.toMatchObject(conflict('NOTHING_TO_UNDO'));
  });

  it('applies one of two simultaneous requests', async () => {
    const { store, preview, apply } = setup();
    store.addPlace('Mỹ Khê', 'beach');
    const [mine, theirs] = [await preview(), await preview()];
    const outcomes = await Promise.allSettled([apply(mine), apply(theirs)]);
    expect(outcomes.map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = outcomes.find((o) => o.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ code: 'VERSION_CONFLICT', status: 409 });
    expect(store.state.activities).toHaveLength(1);
    expect(store.state.version).toBe(6);
  });
});
