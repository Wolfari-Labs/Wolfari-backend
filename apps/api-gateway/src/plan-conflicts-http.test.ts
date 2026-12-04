import { describe, expect, it } from 'vitest';
import { planRoute, projectPlanConflicts } from './plan-proxy';

const trip = '10000000-0000-4000-8000-000000000001';
const activity = '20000000-0000-4000-8000-000000000001';

describe('plan conflicts over HTTP', () => {
  it('routes only GET /trips/{id}/plan/conflicts as a read', () => {
    expect(planRoute('GET', `/api/v1/trips/${trip}/plan/conflicts`)).toEqual({
      kind: 'conflicts',
      tripId: trip,
    });
    expect(planRoute('POST', `/api/v1/trips/${trip}/plan/conflicts`)).toBeNull();
    expect(planRoute('GET', `/api/v1/trips/${trip}/plan/other`)).toBeNull();
  });

  it('projects conflicts with every number present or null', () => {
    expect(
      projectPlanConflicts({
        plan_version: 7,
        travel_checked: true,
        conflicts: [
          {
            kind: 1,
            plan_date: '2027-07-12',
            activity_ids: [activity, activity],
            overlap_seconds: 1800,
          },
          {
            kind: 2,
            plan_date: '2027-07-12',
            activity_ids: [activity, activity],
            gap_seconds: 900,
            travel_seconds: 2400,
          },
        ],
      }),
    ).toEqual({
      plan_version: 7,
      travel_checked: true,
      items: [
        {
          kind: 'OVERLAP',
          plan_date: '2027-07-12',
          activity_ids: [activity, activity],
          overlap_seconds: 1800,
          gap_seconds: null,
          travel_seconds: null,
          planned_seconds: null,
        },
        {
          kind: 'TIGHT_TRANSFER',
          plan_date: '2027-07-12',
          activity_ids: [activity, activity],
          overlap_seconds: null,
          gap_seconds: 900,
          travel_seconds: 2400,
          planned_seconds: null,
        },
      ],
    });
    // proto3 leaves out an empty list and a false flag.
    expect(projectPlanConflicts({ plan_version: 1 })).toEqual({
      plan_version: 1,
      travel_checked: false,
      items: [],
    });
    expect(() =>
      projectPlanConflicts({ plan_version: 1, conflicts: [{ kind: 9, plan_date: '2027-07-12' }] }),
    ).toThrow();
  });
});
