import { describe, expect, it } from 'vitest';
import type { ApplyGroup, Assessment, DayResult, RouteOrderRequest } from '@wolfari/dss-core';
import { canonicalHash, parseValidation } from './dss-input';
import {
  mergeDependencies,
  projectGroups,
  validateDecision,
  hasNewConflict,
  type Decision,
} from './dss-proposal';
import { overlayDraft, replaceOrder, type DssActivity, type DssSnapshot } from './dss-snapshot';

const first = '2026-12-05',
  second = '2026-12-06',
  id = '78008000-0000-4000-a000-100000000001';
const activity = (key: string, date: string, position: number): DssActivity => ({
  id: key,
  scheduled_date: date,
  position,
  starts_at: null,
  ends_at: null,
  selected_location_id: null,
  activity_type: 'OTHER',
  duration_minutes: null,
});
const dateTime = (d: string, t: string) => d + 'T' + t + ':00.000Z';
const at = (key: string, d: string, h1: string, h2: string, position: number): DssActivity => ({
  ...activity(key, d, position),
  scheduled_date: null,
  starts_at: dateTime(d, h1),
  ends_at: dateTime(d, h2),
});
const snapshot = (activities: DssActivity[]): DssSnapshot => ({
  trip_id: id,
  timezone: 'UTC',
  plan_version: 1,
  activities,
  selected_locations: [],
  candidates: [],
});
const group = (key: string, dates: string[], before: string[], after: string[]): ApplyGroup => ({
  item_id: key,
  dates,
  before_order: before,
  resulting_order: after,
  operations: [{ type: 'REORDER', activity_ids: after }],
});
const counts = {
  requested: 1,
  scheduled_checked: 0,
  scheduled_conditional: 1,
  retained_fixed: 0,
  unplaced: 0,
};
const assessment: Assessment = {
  scheduled: 1,
  retained_fixed: 0,
  unplaced: 0,
  completeness: 'COMPLETE',
  feasibility: 'INDETERMINATE',
};
const day: DayResult = {
  scheduled_date: first,
  scope_of_check: { requested_ids: [id], context_ids: [] },
  outcomes: [
    {
      activity_id: id,
      status: 'SCHEDULED_CONDITIONAL',
      timing: {
        starts_at: dateTime(first, '09:00'),
        ends_at: dateTime(first, '10:00'),
        duration_minutes: 60,
        duration_origin: 'POLICY_ESTIMATE',
        duration_policy_version: 'dss-duration-v1',
      },
    },
  ],
  ordered_occurrence_ids: [id],
  counts,
  proposal_assessment: assessment,
  resulting_plan_assessment: assessment,
  warnings: [],
  assumptions: [],
  unchecked_constraints: [],
};
const scope: RouteOrderRequest = {
  expected_plan_version: 1,
  apply_mode: 'ORDER_ONLY',
  travel_mode: 'DRIVING',
  days: [
    {
      scheduled_date: first,
      available_windows: [
        { starts_at: dateTime(first, '09:00'), ends_at: dateTime(first, '11:00') },
      ],
      requested: [{ activity_id: id }],
      movable_activity_ids: [],
    },
  ],
};
const decision: Decision = {
  day_results: [day],
  counts,
  apply_groups: [group('4'.repeat(24), [first], [id], [id])],
  proposal_assessment: assessment,
  resulting_plan_assessment: assessment,
  provider_evidence: [],
  decision_evidence_hash: 'a'.repeat(64),
  versions: {
    algorithm: 'v1',
    config: 'v1',
    policy: 'dss-policy-v1',
    catalog: 'v1',
    enrichment: 'v1',
    graph: null,
    profile: null,
  },
  search_stop_reason: 'COMPLETE',
};

describe('Trip typed decision verification', () => {
  const s = snapshot([activity(id, first, 0)]);
  it('preserves a semantic order confirmation, proving NO_CHANGE is possible', () => {
    const d = validateDecision(decision, scope, s);
    expect(projectGroups(s, d.apply_groups).order).toEqual([id]);
    expect(s.activities[0].starts_at).toBeNull();
  });
  it.each([
    ['dss-duration-v1', true],
    ['dss-duration-v2', true],
    ['dss-duration-v9', false],
    [null, false],
  ])('checks the duration policy version %s', (version, accepted) => {
    const changed = structuredClone(decision);
    for (const plan of changed.day_results)
      for (const o of plan.outcomes) if (o.timing) o.timing.duration_policy_version = version;
    const run = () => validateDecision(changed, scope, s);
    if (accepted) expect(run).not.toThrow();
    else expect(run).toThrow('SERVICE_UNAVAILABLE');
  });
  it('requires each scheduled visit to fit a single requested window, including simulated times', () => {
    const withWindows = (...windows: [string, string][]): RouteOrderRequest => ({
      ...scope,
      days: [
        {
          ...scope.days[0],
          available_windows: windows.map(([start, end]) => ({
            starts_at: dateTime(first, start),
            ends_at: dateTime(first, end),
          })),
        },
      ],
    });
    const timed = {
      ...decision,
      apply_groups: [
        {
          ...decision.apply_groups[0],
          operations: [
            {
              type: 'SET_TIME',
              activity_id: id,
              starts_at: dateTime(first, '09:00'),
              ends_at: dateTime(first, '10:00'),
            },
          ],
        },
      ],
    };
    for (const request of [
      withWindows(['10:00', '11:00']),
      withWindows(['08:00', '09:30'], ['09:45', '11:00']),
    ]) {
      expect(() => validateDecision(decision, request, s)).toThrow('SERVICE_UNAVAILABLE');
      expect(() =>
        validateDecision(timed, { ...request, apply_mode: 'ORDER_AND_TIME' }, s),
      ).toThrow('SERVICE_UNAVAILABLE');
    }
    expect(() =>
      validateDecision(
        timed,
        { ...withWindows(['09:00', '10:00']), apply_mode: 'ORDER_AND_TIME' },
        s,
      ),
    ).not.toThrow();
  });
  it('allows an unchanged fixed appointment outside the requested windows', () => {
    const fixedCounts = { ...counts, scheduled_conditional: 0, retained_fixed: 1 };
    const fixedAssessment = { ...assessment, scheduled: 0, retained_fixed: 1 };
    const summary = {
      counts: fixedCounts,
      proposal_assessment: fixedAssessment,
      resulting_plan_assessment: fixedAssessment,
    };
    const fixedDay = {
      ...day,
      ...summary,
      outcomes: [
        {
          activity_id: id,
          status: 'RETAINED_FIXED',
          timing: {
            starts_at: dateTime(first, '07:00'),
            ends_at: dateTime(first, '08:00'),
            duration_minutes: 60,
            duration_origin: 'INTERVAL',
            duration_policy_version: null,
          },
        },
      ],
    };
    expect(() =>
      validateDecision(
        { ...decision, ...summary, day_results: [fixedDay], apply_groups: [] },
        scope,
        snapshot([at(id, first, '07:00', '08:00', 0)]),
      ),
    ).not.toThrow();
  });
  it('rejects an inconsistent aggregate, missing hash, extra patched activity and missing outcome', () => {
    for (const malformed of [
      { ...decision, counts: { ...counts, requested: 0 } },
      { ...decision, decision_evidence_hash: undefined },
      { ...decision, day_results: [{ ...day, outcomes: [] }] },
      {
        ...decision,
        day_results: [{ ...day, scope_of_check: { requested_ids: [id], context_ids: [id] } }],
      },
      {
        ...decision,
        apply_groups: [
          {
            ...decision.apply_groups[0],
            operations: [
              {
                type: 'SET_TIME',
                activity_id: id,
                starts_at: dateTime(first, '09:00'),
                ends_at: dateTime(first, '10:00'),
              },
            ],
          },
        ],
      },
    ])
      expect(() => validateDecision(malformed, scope, s)).toThrow('SERVICE_UNAVAILABLE');
  });
  it('rejects a provider which omits or reassigns an immutable day context', () => {
    expect(() =>
      validateDecision(
        decision,
        scope,
        snapshot([activity(id, first, 0), activity('barrier', first, 1)]),
      ),
    ).toThrow('SERVICE_UNAVAILABLE');
  });
  it('binds normalized JSON to a hash stable over a jsonb roundtrip', () => {
    expect(canonicalHash({ c: [1, { f: 2, e: 3 }], a: 2 })).toBe(
      canonicalHash({ a: 2, c: [1, { e: 3, f: 2 }] }),
    );
  });
});

describe('logical Apply groups', () => {
  it('replaces only the selected logical slots in a subset with interleaved context', () => {
    const base = ['a', 'x', 'b', 'y', 'c'];
    expect(replaceOrder(base, ['a', 'b'], ['b', 'n', 'a'])).toEqual(['b', 'x', 'n', 'a', 'y', 'c']);
    expect(replaceOrder(base, ['x', 'y'], ['y', 'x'])).toEqual(['a', 'y', 'b', 'x', 'c']);
  });
  it('merges shared cross-midnight reservations before selection', () => {
    const a = { ...at('a', first, '23:00', '23:59', 0), ends_at: dateTime(second, '01:00') };
    const s = snapshot([a, activity('b', second, 1), activity('c', '2026-12-07', 2)]);
    const groups = [
      group('1'.repeat(24), [first], ['a'], ['a']),
      group('2'.repeat(24), [second], ['b'], ['b']),
      group('3'.repeat(24), ['2026-12-07'], ['c'], ['c']),
    ];
    const days = [
      day,
      { ...day, scheduled_date: second },
      { ...day, scheduled_date: '2026-12-07' },
    ];
    const merged = mergeDependencies(s, { ...decision, day_results: days, apply_groups: groups });
    expect(merged.map((g) => g.dates)).toEqual([[first, second], ['2026-12-07']]);
    expect(merged[0].item_id).not.toBe(groups[0].item_id);
  });
  it('keeps the original interval of an unplaced reservation and detects new overlap', () => {
    const s = snapshot([at('old', first, '10:00', '11:00', 0), activity('new', first, 1)]);
    const g: ApplyGroup = {
      ...group('1'.repeat(24), [first], ['old', 'new'], ['old', 'new']),
      operations: [
        {
          type: 'SET_TIME',
          activity_id: 'new',
          starts_at: dateTime(first, '09:30'),
          ends_at: dateTime(first, '10:30'),
        },
      ],
    };
    expect(hasNewConflict(s, projectGroups(s, [g]))).toBe(true);
    expect(s.activities[1].starts_at).toBeNull();
    expect(projectGroups(s, [g]).activities.get('new')?.scheduled_date).toBeNull();
  });
});
describe('DS04 draft normalization', () => {
  it('applies draft times in memory and preserves base snapshot', () => {
    const s = snapshot([activity(id, first, 0)]);
    const r = parseValidation({
      expected_plan_version: 1,
      dates: [first],
      proposed_changes: [
        {
          type: 'SET_TIME',
          activity_id: id,
          starts_at: dateTime(first, '10:00'),
          ends_at: dateTime(first, '11:00'),
        },
      ],
    });
    if (!('dates' in r)) throw Error('expected draft');
    expect(overlayDraft(s, r.dates, r.proposed_changes!).activities[0]).toMatchObject({
      scheduled_date: null,
      effective_date: first,
      starts_at: dateTime(first, '10:00'),
    });
    expect(s.activities[0]).toMatchObject({ scheduled_date: first, starts_at: null });
  });
  it('rejects modified draft input on a cursor read', () => {
    expect(() =>
      parseValidation({
        expected_plan_version: 1,
        validation_id: id,
        cursor: 'anything',
        dates: [first],
      }),
    ).toThrow('VALIDATION_FAILED');
  });
});
