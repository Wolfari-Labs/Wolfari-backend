import { describe, expect, it } from 'vitest';
import { solveRouteDay } from './index';
import type { EngineDay, EngineVisit, Field, Hours, TimeRange } from './index';

const M = 60000;
const base = Date.parse('2026-12-07T00:00:00Z'); // Monday
const range = (a: number, b: number): TimeRange => ({ startMs: base + a * M, endMs: base + b * M });
const hours = (opens: number, closes: number): Field<Hours> => ({
  value: {
    kind: 'ACCESS',
    raw: 'fixture',
    parser_version: 'v1',
    timezone: 'UTC',
    windows: [{ weekday: 1, start_minute: opens, end_minute: closes }],
    exceptions: [],
  },
  status: 'SOURCE_SUPPORTED',
  origin: 'PROVIDER',
  stale: false,
  evidence: {
    source: 'fixture',
    record_id: 'f1',
    revision: 'r1',
    license: null,
    attribution: null,
    fetched_at: null,
  },
});
const visit = (id: string, i: number, extra: Partial<EngineVisit> = {}): EngineVisit => ({
  identity: { activity_id: id },
  requested: true,
  movable: false,
  node: i,
  taxonomy: 'museum',
  savedMinutes: 20,
  hours: hours(0, 1440),
  ...extra,
});
function setup(visits: EngineVisit[]): EngineDay {
  return {
    date: '2026-12-07',
    windows: [range(0, 180)],
    visits,
    applyMode: 'ORDER_AND_TIME',
    matrix: visits.map(() => visits.map(() => ({ durationMs: 0 }))),
  };
}
describe('day evaluation and bounded scheduling', () => {
  it('reorders without sacrificing requests and retains distinct directed and zero duration legs', () => {
    const d = setup([
      visit('late', 0, { hours: hours(80, 110) }),
      visit('early', 1, { hours: hours(0, 35) }),
    ]);
    d.matrix = [
      [{ durationMs: 0 }, { durationMs: null }],
      [{ durationMs: 0 }, { durationMs: 0 }],
    ];
    const { result } = solveRouteDay(d);
    expect(result.ordered_occurrence_ids).toEqual(['early', 'late']);
    expect(result.counts.scheduled_checked).toBe(2);
    expect(result.proposal_assessment.feasibility).toBe('FEASIBLE');
    expect(result.resulting_plan_assessment).toEqual(result.proposal_assessment);
    expect(
      solveRouteDay({ ...d, applyMode: 'ORDER_ONLY' }).result.resulting_plan_assessment.feasibility,
    ).toBe('INDETERMINATE');
  });
  it('obeys multiple shifts, explicit venue timezone, overnight hours, last admission, and dated exceptions', () => {
    const access = hours(0, 1440);
    access.value = {
      ...access.value!,
      timezone: 'Asia/Ho_Chi_Minh',
      windows: [
        { weekday: 1, start_minute: 1380, end_minute: 1440 },
        { weekday: 2, start_minute: 0, end_minute: 60 },
      ],
      exceptions: [],
    };
    const d = setup([visit('night', 0, { hours: access, savedMinutes: 90 })]);
    d.windows = [range(965, 1080)];
    const timing = solveRouteDay(d).result.outcomes[0].timing;
    expect(timing?.starts_at).toBe('2026-12-07T16:05:00.000Z');
    expect(timing?.ends_at).toBe('2026-12-07T17:35:00.000Z');
    access.value.exceptions = [{ date: '2026-12-08', windows: [] }];
    expect(solveRouteDay(d).result.outcomes[0]).toMatchObject({
      status: 'UNPLACED',
      reason: 'NO_OPEN_INTERVAL_LONG_ENOUGH',
    });
    const v = visit('split', 0, { savedMinutes: 45, hours: hours(10, 30) });
    v.hours!.value!.windows = [
      { weekday: 1, start_minute: 10, end_minute: 30 },
      { weekday: 1, start_minute: 70, end_minute: 130 },
    ];
    expect(solveRouteDay(setup([v])).result.outcomes[0].timing?.starts_at).toBe(
      '2026-12-07T01:10:00.000Z',
    );
    v.lastAdmissionMs = [base + 15 * M, base + 65 * M];
    expect(solveRouteDay(setup([v])).result.outcomes[0]).toMatchObject({
      reason: 'LAST_ADMISSION_PASSED',
    });
  });
  it('keeps stale evidence conditional and missing duration unplaced with reason', () => {
    const h = hours(0, 1440);
    h.stale = true;
    const d = setup([
      visit('stale', 0, { hours: h }),
      visit('unknown', 1, { taxonomy: 'other', savedMinutes: null }),
    ]);
    const r = solveRouteDay(d).result;
    expect(r.outcomes[0].status).toBe('SCHEDULED_CONDITIONAL');
    expect(r.outcomes[1]).toMatchObject({ status: 'UNPLACED', reason: 'NEEDS_DURATION' });
    expect(r.proposal_assessment).toMatchObject({
      completeness: 'PARTIAL',
      feasibility: 'INDETERMINATE',
    });
  });
  it('keeps unplaced movable appointments as reservations and unselected untimed activities as barriers', () => {
    const d = setup([
      visit('m', 0, {
        interval: range(15, 55),
        movable: true,
        unavailableReason: 'OUTSIDE_SUPPORTED_REGION',
      }),
      visit('visit', 1, { savedMinutes: 30 }),
      visit('barrier', 2, { requested: false }),
      visit('later', 3),
    ]);
    d.windows = [range(0, 75)];
    const r = solveRouteDay(d).result;
    expect(r.counts.scheduled_checked + r.counts.scheduled_conditional).toBe(0);
    expect(r.ordered_occurrence_ids).toEqual(['m', 'visit', 'barrier', 'later']);
    expect(r.unchecked_constraints.some((n) => n.reason === 'UNTIMED_CONTEXT_BARRIER')).toBe(true);
  });
  it.each(['ORDER_ONLY', 'ORDER_AND_TIME'] as const)(
    'preserves fixed appointments and unplaced rows when a later visit moves ahead in %s',
    (applyMode) => {
      const d = setup([
        visit('overnight', 0, { requested: false, interval: range(-20, 15), hours: null }),
        visit('fixed', 1, { interval: range(120, 180) }),
        visit('missing', 2, { node: null, unavailableReason: 'MISSING_COORDINATE' }),
        visit('unknown', 3, { taxonomy: 'other', savedMinutes: null }),
        visit('early', 4, { savedMinutes: 30 }),
      ]);
      const r = solveRouteDay({ ...d, applyMode }).result;
      expect(r.ordered_occurrence_ids).toEqual([
        'overnight',
        'early',
        'fixed',
        'missing',
        'unknown',
      ]);
      expect(r.outcomes.map((o) => o.status)).toEqual([
        'RETAINED_FIXED',
        'UNPLACED',
        'UNPLACED',
        'SCHEDULED_CHECKED',
      ]);
      expect(r.outcomes[0].timing?.starts_at).toBe(new Date(range(120, 180).startMs).toISOString());
      expect(r.resulting_plan_assessment.feasibility).toBe('INDETERMINATE');
    },
  );
  it('honors inbound/outbound anchor routes, distinguishes missing anchors from unprovided ones', () => {
    const d = setup([visit('x', 0)]);
    d.startAnchor = 1;
    d.endAnchor = 2;
    d.matrix = [
      [{ durationMs: 0 }, { durationMs: 0 }, { durationMs: 50 * M }],
      [{ durationMs: 20 * M }, { durationMs: 0 }, { durationMs: 0 }],
      [],
    ];
    d.windows = [range(0, 85)]; // 20+20+50=90
    expect(solveRouteDay(d).result.outcomes[0]).toMatchObject({
      status: 'UNPLACED',
      reason: 'END_ANCHOR_UNREACHABLE',
    });
    d.endAnchor = -1;
    expect(solveRouteDay(d).result.outcomes[0]).toMatchObject({
      status: 'UNPLACED',
      reason: 'ROUTE_UNAVAILABLE',
    });
    delete d.endAnchor;
    expect(solveRouteDay(d).result.outcomes[0].timing?.starts_at).toBe('2026-12-07T00:20:00.000Z');
    expect(
      solveRouteDay(d).result.assumptions.some((a) => a.reason === 'END_DESTINATION_NOT_PROVIDED'),
    ).toBe(true);
  });
  it('retains original fixed times and flags conflicting fixed anchors', () => {
    const d = setup([
      visit('a', 0, { interval: range(-20, 15) }),
      visit('b', 1, { interval: range(12, 40) }),
    ]);
    expect(solveRouteDay(d).result).toMatchObject({
      counts: { retained_fixed: 2 },
      proposal_assessment: { feasibility: 'INFEASIBLE' },
    });
  });
  it('returns only a checked incumbent or honest unplaced reasons after cutoff', () => {
    const d = setup([visit('x', 0), visit('y', 1)]);
    const r = solveRouteDay(d, { maxEvaluations: 0 });
    expect(r).toMatchObject({
      evaluations: 0,
      stopReason: 'EVALUATION_LIMIT',
      result: { counts: { unplaced: 2 } },
    });
    expect(
      r.result.outcomes.every(
        (o) => o.status === 'UNPLACED' && o.reason === 'NOT_SELECTED_WITHIN_SEARCH_BUDGET',
      ),
    ).toBe(true);
    expect(solveRouteDay(d, { cancelled: () => true }).stopReason).toBe('CANCELLED');
  });
});
