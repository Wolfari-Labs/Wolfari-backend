import { expect, it } from 'vitest';
import { evaluate } from './evaluate-day';
import { baseSequence, prepareDay } from './prepare-day';
import { solveRouteDay } from './solve-day';
import type { EngineDay, EngineVisit, Field, Hours } from './index';
const start = Date.parse('2026-12-07T00:00:00Z');
const end = start + 3600000;
const access: Field<Hours> = {
  value: {
    kind: 'ACCESS',
    raw: 'fixture',
    parser_version: 'v1',
    timezone: 'UTC',
    windows: [{ weekday: 1, start_minute: 0, end_minute: 60 }],
    exceptions: [],
  },
  origin: 'PROVIDER',
  status: 'SOURCE_SUPPORTED',
  stale: false,
  evidence: {
    source: 'fixture',
    record_id: '1',
    revision: '1',
    license: null,
    attribution: null,
    fetched_at: null,
  },
};
const visit: EngineVisit = {
  identity: { activity_id: 'A' },
  requested: true,
  movable: true,
  node: 0,
  savedMinutes: 20,
  taxonomy: 'cave',
  hours: access,
};
const day: EngineDay = {
  date: '2026-12-07',
  windows: [{ startMs: start, endMs: end }],
  visits: [visit],
  matrix: [[{ durationMs: 0 }]],
  applyMode: 'ORDER_ONLY',
};
it('distinguishes checked feasibility, unknown opening hours and hard closing violations', () => {
  const run = (v: EngineVisit) =>
    evaluate(prepareDay({ ...day, visits: [v] }), { order: [0], active: new Set([0]) });
  expect(run(visit).verdict).toBe('PASS');
  expect(run({ ...visit, hours: null }).verdict).toBe('UNKNOWN');
  expect(run({ ...visit, savedMinutes: 61 }).verdict).toBe('FAIL');
  const admission = {
    ...access,
    value: {
      ...access.value!,
      kind: 'LAST_ADMISSION' as const,
      windows: [{ weekday: 1, start_minute: 0, end_minute: 10 }],
    },
  };
  expect(run({ ...visit, hours: admission }).verdict).toBe('UNKNOWN'); // Entry before last admission, closing unknown.
  const arrivedLate = prepareDay({
    ...day,
    visits: [{ ...visit, hours: admission }],
    windows: [{ startMs: start + 11 * 60000, endMs: end }],
  });
  expect(evaluate(arrivedLate, { order: [0], active: new Set([0]) }).hard[0].reason).toBe(
    'LAST_ADMISSION_PASSED',
  );
});
it('reports a simulated directed leg independently of freshness', () => {
  const input = prepareDay({
    ...day,
    startAnchor: 0,
    matrix: [[{ durationMs: 0, isMock: true, stale: false, evidenceId: 'sim' }]],
  });
  const e = evaluate(input, { order: [0], active: new Set([0]) });
  expect(e.verdict).toBe('UNKNOWN');
  expect(e.unknown).toEqual([{ reason: 'MOCK_ROUTE_EVIDENCE', indices: [0], evidence: 'sim' }]);
});
it('keeps nested immutable conflicts visible across unknown route and untimed context', () => {
  const input = prepareDay({
    ...day,
    visits: [
      { ...visit, node: null, requested: false, interval: { startMs: start, endMs: end } },
      { ...visit, identity: { activity_id: 'barrier' }, requested: false },
      {
        ...visit,
        identity: { activity_id: 'B' },
        requested: false,
        interval: { startMs: start + 60000, endMs: end - 60000 },
      },
    ],
  });
  expect(evaluate(input, baseSequence(input)).hard).toContainEqual({
    reason: 'FIXED_INTERVAL_CONFLICT',
    indices: [0, 2],
  });
});

const minute = 60000;
const guess = (start_minute: number, end_minute: number, weekday = 1): Field<Hours> => ({
  ...access,
  stale: null,
  value: {
    ...access.value!,
    estimated: true,
    windows: [{ weekday, start_minute, end_minute }],
  },
});
const stop = (id: string, hours: Field<Hours>): EngineVisit => ({
  ...visit,
  identity: { activity_id: id },
  hours,
});
const free: EngineDay['matrix'] = [[{ durationMs: 0 }]];
it('orders visits by estimated hours and waits for them to begin', () => {
  // Listed late-opening first; both fit when the early one goes first.
  const visits = [stop('late', guess(35, 60)), stop('early', guess(0, 25))];
  const { result } = solveRouteDay({ ...day, visits, matrix: free });
  expect(result.ordered_occurrence_ids).toEqual(['early', 'late']);
  expect(result.outcomes.map((o) => 'timing' in o && o.timing!.starts_at)).toEqual([
    new Date(start + 35 * minute).toISOString(),
    new Date(start).toISOString(),
  ]);
  const reasons = result.unchecked_constraints.map((n) => n.reason);
  expect(reasons).toContain('OPENING_HOURS_UNVERIFIED');
  expect(reasons).not.toContain('OUTSIDE_ESTIMATED_HOURS');
});
it('never drops or rejects a visit because of estimated hours', () => {
  for (const hours of [guess(0, 60, 2), guess(50, 60), guess(0, 10)]) {
    const { result } = solveRouteDay({ ...day, visits: [stop('A', hours)], matrix: free });
    expect(result.counts).toMatchObject({ scheduled_conditional: 1, unplaced: 0 });
    expect(result.proposal_assessment.feasibility).toBe('INDETERMINATE');
    expect(result.unchecked_constraints.map((n) => n.reason)).toContain('OUTSIDE_ESTIMATED_HOURS');
  }
  // Waiting for the first visit would leave no time for the second one, so nobody waits.
  const visits = [stop('A', guess(35, 60)), stop('B', guess(35, 60))];
  const { result } = solveRouteDay({ ...day, visits, matrix: free });
  expect(result.counts).toMatchObject({ scheduled_conditional: 2, unplaced: 0 });
});
it('flags a fixed appointment outside estimated hours without calling it infeasible', () => {
  const fixed = { ...stop('A', guess(0, 10)), requested: false, interval: { startMs: start, endMs: end } };
  const input = prepareDay({ ...day, visits: [fixed] });
  const e = evaluate(input, baseSequence(input));
  expect(e.verdict).toBe('UNKNOWN');
  expect(e.unknown.map((n) => n.reason)).toContain('OUTSIDE_ESTIMATED_HOURS');
});
