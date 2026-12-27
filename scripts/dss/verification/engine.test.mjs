import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { enumerate, overlapPairs, verifyDay } from './reference.ts';

const require = createRequire(import.meta.url);
const core = require(
  process.env.DSS_CORE_DIST
    ? resolve(process.env.DSS_CORE_DIST)
    : '../../../packages/dss-core/dist/index.js',
);
const date = '2026-12-05';
const midnight = Date.parse(date + 'T00:00:00Z');
const minute = 60000;
const at = (minutes) => midnight + minutes * minute;
const makeVisit = (id, node, start, end, minutes) => ({
  id,
  node,
  duration: minutes * minute,
  windows: [[at(start), at(end)]],
});
const positive = {
  visits: [
    makeVisit('late', 0, 620, 665, 30),
    makeVisit('early', 0, 540, 570, 20),
    { ...makeVisit('anchor', 1, 580, 610, 30), fixed: [at(580), at(610)] },
  ],
  window: [at(540), at(720)],
  routes: [
    [0, 5 * minute],
    [10 * minute, 0],
  ],
};
const inputFor = (input) => ({
  date,
  applyMode: 'ORDER_AND_TIME',
  windows: [{ startMs: input.window[0], endMs: input.window[1] }],
  visits: input.visits.map((visit) => ({
    identity: { activity_id: visit.id },
    requested: true,
    movable: !visit.fixed,
    node: visit.node,
    taxonomy: 'other',
    savedMinutes: visit.duration / minute,
    ...(visit.fixed ? { interval: { startMs: visit.fixed[0], endMs: visit.fixed[1] } } : {}),
    ...(visit.lastAdmission === undefined ? {} : { lastAdmissionMs: [visit.lastAdmission] }),
    hours: {
      status: 'SOURCE_SUPPORTED',
      origin: 'PROVIDER',
      stale: false,
      evidence: {
        source: 'TEST_FIXTURE',
        record_id: visit.id,
        revision: 'reference-v1',
        license: 'TEST_FIXTURE',
        attribution: 'Synthetic verifier fixture',
        fetched_at: date + 'T00:00:00Z',
      },
      value: {
        kind: 'ACCESS',
        raw: 'test-only windows',
        parser_version: 'reference-v1',
        timezone: 'UTC',
        windows: [],
        exceptions: [
          {
            date,
            windows: visit.windows.map(([lo, hi]) => ({
              start_minute: (lo - midnight) / minute,
              end_minute: (hi - midnight) / minute,
            })),
          },
        ],
      },
    },
  })),
  matrix: input.routes.map((row) =>
    row.map((durationMs) => ({
      durationMs,
      ...(durationMs === null
        ? { reason: 'ROUTE_UNAVAILABLE' }
        : { evidenceId: 'TEST_FIXTURE:route' }),
    })),
  ),
});
const solve = (day) => core.solveRouteDay(day, { maxEvaluations: 20000 });
const verified = (input) => {
  const { result } = solve(inputFor(input));
  assert.deepEqual(verifyDay(input, result), []);
  return result;
};

test('E2-05/06 accounts for repeated nodes and reaches the enumerated feasible reorder', () => {
  const result = verified(positive);
  assert.equal(result.counts.unplaced, 0);
  assert.deepEqual(
    result.ordered_occurrence_ids,
    enumerate(positive).map((row) => row.id),
  );
  assert.equal(result.counts.retained_fixed, 1);
});
test('E2-01/02 split opening and independent last-admission prevent impossible placement', () => {
  const constrained = {
    window: [at(540), at(660)],
    routes: [[0]],
    visits: [
      {
        ...makeVisit('split', 0, 540, 660, 40),
        windows: [
          [at(540), at(560)],
          [at(600), at(629)],
        ],
      },
      { ...makeVisit('late', 0, 610, 660, 10), lastAdmission: at(590) },
    ],
  };
  assert.equal(enumerate(constrained).length, 0);
  assert.equal(verified(constrained).counts.unplaced, 2);
});
test('E2-11 a requested movable that cannot move still reserves its original interval', () => {
  const day = inputFor({
    window: [at(540), at(610)],
    routes: [[0]],
    visits: [makeVisit('reservation', 0, 540, 600, 60), makeVisit('candidate', 0, 550, 590, 20)],
  });
  Object.assign(day.visits[0], {
    interval: { startMs: at(540), endMs: at(600) },
    unavailableReason: 'OUTSIDE_SCOPE',
  });
  const { result } = solve(day);
  assert.equal(result.outcomes.length, 2);
  assert.equal(result.outcomes.find((row) => row.activity_id === 'reservation').status, 'UNPLACED');
  assert.equal(result.outcomes.find((row) => row.activity_id === 'candidate').status, 'UNPLACED');
});
function generator(seed) {
  let state = seed;
  return (max) => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return Math.floor((state / 4294967296) * max);
  };
}
function seededCase(seed) {
  const pick = generator(seed),
    n = 3 + pick(4);
  const routes = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 0 : pick(9) === 0 ? null : pick(20) * minute)),
  );
  const visits = Array.from({ length: n }, (_, i) => {
    const begin = 540 + pick(90);
    return makeVisit('visit-' + i, pick(n), begin, begin + 20 + pick(65), 5 + pick(30));
  });
  return { visits, routes, window: [at(540), at(720)] };
}
function minimize(input, fails) {
  let value = input;
  for (const visit of input.visits) {
    const reduced = { ...value, visits: value.visits.filter((row) => row.id !== visit.id) };
    if (reduced.visits.length && fails(reduced)) value = reduced;
  }
  return value;
}
// Policy v2 also keeps ten minutes between places and starts on round minutes. Both only make a day
// stricter than this reference, so every witness must still pass it.
test('64 seeded directed fixtures verify every reported witness and cutoff accounting', () => {
  for (let seed = 1; seed <= 64; seed++) {
    const input = seededCase(seed);
    const check = (candidate) => {
      verified(candidate);
      const { result, evaluations } = core.solveRouteDay(inputFor(candidate), {
        maxEvaluations: 2,
      });
      assert.ok(evaluations <= 2);
      assert.deepEqual(verifyDay(candidate, result), []);
    };
    try {
      check(input);
    } catch (error) {
      const counterexample = minimize(input, (candidate) => {
        try {
          check(candidate);
          return false;
        } catch {
          return true;
        }
      });
      const dir = resolve('.local/dss/artifacts/verification');
      mkdirSync(dir, { recursive: true });
      const target = resolve(dir, 'engine-seed-' + seed + '.json');
      writeFileSync(target, JSON.stringify({ seed, case: counterexample }, null, 2));
      throw new Error('Seed ' + seed + '; reduced fixture ' + target, { cause: error });
    }
  }
});
test('E2-25/26 nonoverlap gap reports exact deficit and nested/cross-date overlaps match independent pairs', () => {
  const make = (id, date, startMs, endMs) => ({ id, date, startMs, endMs });
  const deficit = [make('A', date, at(840), at(900)), make('B', date, at(910), at(960))];
  assert.deepEqual(core.validationLegs(deficit), [{ from: 0, to: 1 }]);
  const result = core.validateSchedulePage(deficit, [{ durationMs: 45 * minute }]);
  assert.equal(result.warnings.filter((row) => row.missing_ms === 35 * minute).length, 1);
  const rows = [
    make('A', date, at(1400), at(1500)),
    make('B', date, at(1410), at(1420)),
    make('C', '2026-12-06', at(1440), at(1460)),
    make('D', '2026-12-06', at(1500), at(1510)),
  ];
  const page = core.validateSchedulePage(rows, [], 0, 200, 'TRAVEL_MODE_NOT_PROVIDED');
  const pairs = page.warnings
    .filter((row) => row.reason.includes('OVERLAP'))
    .map((row) => [...row.activity_ids].sort().join('/'))
    .sort();
  assert.deepEqual(pairs, overlapPairs(rows));
});
test('E2-29 full pair count and bounded page for 500 overlapping activities', () => {
  const rows = Array.from({ length: 500 }, (_, i) => ({
    id: 'r' + i,
    date,
    startMs: at(540),
    endMs: at(600),
  }));
  const first = core.validateSchedulePage(rows, [], 0, 200, 'TRAVEL_MODE_NOT_PROVIDED');
  const second = core.validateSchedulePage(rows, [], 200, 200, 'TRAVEL_MODE_NOT_PROVIDED');
  assert.ok(first.total_warnings >= 124750);
  assert.equal(second.total_warnings, first.total_warnings);
  assert.equal(first.warnings.length, 200);
  assert.equal(second.warnings.length, 200);
  const all = [...first.warnings, ...second.warnings].map((w) => JSON.stringify(w));
  assert.equal(new Set(all).size, 400);
});
test('E2-04 known fixed overlap survives missing route data and an intermediate untimed barrier', () => {
  const context = (id, node, start, end) => ({
    identity: { activity_id: id },
    requested: false,
    movable: false,
    node,
    taxonomy: 'other',
    ...(start === undefined ? {} : { interval: { startMs: at(start), endMs: at(end) } }),
  });
  for (const fixed of [
    [context('A', null, 60, 100), context('B', 0, 70, 90)],
    [context('A', 0, 60, 100), context('barrier', 0), context('B', 0, 70, 90)],
  ]) {
    const day = inputFor({
      visits: [makeVisit('flex', 0, 0, 190, 5)],
      window: [at(0), at(190)],
      routes: [[0]],
    });
    day.visits.unshift(...fixed);
    const { result } = solve(day);
    // Changed on purpose with policy v2: a clash between two saved activities is reported, but it is
    // the group's to solve and no longer stops the other visits from being scheduled.
    assert.equal(result.proposal_assessment.feasibility, 'INDETERMINATE');
    assert.equal(result.resulting_plan_assessment.feasibility, 'INFEASIBLE');
    assert.ok(
      result.warnings.some((w) => w.occurrence_ids.includes('A') && w.occurrence_ids.includes('B')),
    );
  }
});
test('E2-03 venue overnight hours are independently checked at UTC instants under two host zones', () => {
  const original = process.env.TZ;
  try {
    // A Trip in UTC requests 16:50Z-18:15Z. In Vietnam the visit starts at
    // 23:50 and finishes on the following civil day, inside a 22:00-01:00 shift.
    const input = {
      window: [at(16 * 60 + 50), at(18 * 60 + 15)],
      routes: [[0]],
      visits: [makeVisit('night', 0, 15 * 60, 18 * 60, 60)],
    };
    const day = inputFor(input);
    Object.assign(day.visits[0].hours.value, {
      timezone: 'Asia/Ho_Chi_Minh',
      exceptions: [],
      windows: [{ weekday: 6, start_minute: 1320, end_minute: 60 }],
    });
    const outputs = ['UTC', 'Asia/Ho_Chi_Minh'].map((zone) => {
      process.env.TZ = zone;
      const result = solve(day).result;
      assert.deepEqual(verifyDay(input, result), []);
      assert.equal(result.counts.scheduled_checked, 1);
      return result;
    });
    assert.deepEqual(outputs[0], outputs[1]);
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});
test('E2-27 no adjacency skips an untimed row; nonlocal inversions warn without sorting', () => {
  const row = (id, start, end) => ({
    id,
    date,
    startMs: start === null ? null : at(start),
    endMs: end === null ? null : at(end),
  });
  const hasBarrier = [row('A', 0, 10), row('B', null, null), row('C', 15, 20)];
  assert.deepEqual(core.validationLegs(hasBarrier), []);
  const blocked = core.validateSchedulePage(hasBarrier, [], 0, 200, 'TRAVEL_MODE_NOT_PROVIDED');
  assert.equal(blocked.unchecked_legs, 2);
  assert.deepEqual(
    blocked.warnings.map((w) => w.activity_ids),
    [
      ['A', 'B'],
      ['B', 'C'],
    ],
  );
  const unsorted = [row('A', 100, 105), row('B', 110, 115), row('C', 10, 15)];
  const conflicts = core.validateSchedulePage(unsorted, [], 0, 200, 'TRAVEL_MODE_NOT_PROVIDED');
  assert.ok(conflicts.warnings.some((w) => w.reason === 'ORDER_TIME_MISMATCH'));
  assert.equal(conflicts.unchecked_legs, 2);
});
