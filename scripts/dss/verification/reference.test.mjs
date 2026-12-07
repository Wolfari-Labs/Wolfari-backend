import assert from 'node:assert/strict';
import test from 'node:test';
import { enumerate, verifyDay, overlapPairs } from './reference.ts';

const input = {
  visits: [
    { id: 'late', node: 0, duration: 2, windows: [[8, 12]] },
    { id: 'early', node: 0, duration: 2, windows: [[0, 3]], lastAdmission: 0 },
    { id: 'fixed', node: 1, duration: 3, windows: [], fixed: [3, 6] },
  ],
  window: [0, 12],
  routes: [
    [0, 1],
    [2, 0],
  ],
};
test('independent enumerator returns a complete permutation including both visits to one place', () => {
  assert.deepEqual(enumerate(input), [
    { id: 'early', start: 0, end: 2 },
    { id: 'fixed', start: 3, end: 6 },
    { id: 'late', start: 8, end: 10 },
  ]);
  const missing = structuredClone(input);
  missing.routes[1][0] = null;
  assert.equal(enumerate(missing).length, 2);
  assert.throws(() => enumerate({ ...input, visits: Array(9).fill(input.visits[0]) }), /eight/);
});
test('reference rejects altered service witnesses at millisecond boundaries', () => {
  const exact = enumerate(input);
  const actual = {
    counts: {
      requested: 3,
      scheduled_checked: 2,
      scheduled_conditional: 0,
      retained_fixed: 1,
      unplaced: 0,
    },
    ordered_occurrence_ids: exact.map((row) => row.id),
    outcomes: exact.map((row) => ({
      activity_id: row.id,
      status: row.id === 'fixed' ? 'RETAINED_FIXED' : 'SCHEDULED_CHECKED',
      timing: {
        starts_at: new Date(row.start).toISOString(),
        ends_at: new Date(row.end).toISOString(),
        duration_minutes: (row.end - row.start) / 60000,
      },
    })),
  };
  assert.deepEqual(verifyDay(input, actual), []);
  actual.outcomes[0].timing.starts_at = new Date(1).toISOString();
  assert.deepEqual(verifyDay(input, actual), ['duration:early', 'admission:early']);
  actual.outcomes[1] = actual.outcomes[2];
  assert.ok(verifyDay(input, actual).includes('missing:fixed'));
});
test('reference overlap enumerates nested pairs and excludes touching', () => {
  const rows = [
    [0, 10],
    [1, 2],
    [2, 5],
    [9, 12],
    [12, 13],
  ].map(([startMs, endMs], i) => ({ id: String(i), startMs, endMs }));
  assert.deepEqual(overlapPairs(rows), ['0/1', '0/2', '0/3']);
});

test('enumerator compares travel before disruption on equally complete directed orders', () => {
  const fixture = {
    visits: ['A', 'B'].map((id, node) => ({ id, node, duration: 1, windows: [[0, 100]] })),
    routes: [
      [0, 50],
      [1, 0],
    ],
    window: [0, 100],
  };
  assert.deepEqual(
    enumerate(fixture).map((v) => v.id),
    ['B', 'A'],
  );
  fixture.routes[0][1] = 1;
  assert.deepEqual(
    enumerate(fixture).map((v) => v.id),
    ['A', 'B'],
  );
});

test('reference rejects lost untimed context, extraneous IDs and overlap with a retained reservation', () => {
  const fixture = {
    window: [0, 1000],
    routes: [[0]],
    visits: [
      { id: 'saved', node: 0, duration: 10, windows: [], reservation: [10, 20] },
      { id: 'new', node: 0, duration: 10, windows: [[0, 1000]] },
    ],
    context: [{ id: 'untimed' }],
  };
  const timing = (start) => ({
    starts_at: new Date(start).toISOString(),
    ends_at: new Date(start + 10).toISOString(),
    duration_minutes: 10 / 60000,
  });
  const actual = {
    counts: {
      requested: 2,
      scheduled_checked: 1,
      scheduled_conditional: 0,
      retained_fixed: 0,
      unplaced: 1,
    },
    ordered_occurrence_ids: ['saved', 'untimed', 'new'],
    outcomes: [
      { activity_id: 'saved', status: 'UNPLACED', reason: 'OUTSIDE_SCOPE' },
      { candidate_visit_id: 'new', status: 'SCHEDULED_CHECKED', timing: timing(20) },
    ],
  };
  assert.deepEqual(verifyDay(fixture, actual), []);
  actual.outcomes[1].timing = timing(19);
  assert.deepEqual(verifyDay(fixture, actual), ['reserved:new/saved']);
  actual.ordered_occurrence_ids[1] = 'unrelated';
  assert.ok(verifyDay(fixture, actual).includes('order'));
  actual.ordered_occurrence_ids[1] = 'saved';
  assert.ok(verifyDay(fixture, actual).includes('order'));
});
