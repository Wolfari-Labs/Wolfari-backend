import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import type { ApplyGroup, PlanningFacts, ScheduleValidationRequest } from '@wolfari/dss-core';
import type { QueryClient } from '../trip-common';
import { projectGroups } from './dss-proposal';
import { overlayDraft, type DssSnapshot } from './dss-snapshot';
import { validateTripSchedule } from './dss-validation';
import { ACCESS_SQL } from './plan.projection';
import type { TravelClient } from './travel.client';

const date = '2030-04-01';
const place = randomUUID();
const activity = (id: string, position: number) => ({
  id,
  position,
  title: 'Activity',
  activity_type: 'OTHER',
  selected_location_id: place,
  scheduled_date: date,
  starts_at: null,
  ends_at: null,
  duration_minutes: null,
});
const create = (id: string) => ({
  type: 'CREATE_ACTIVITY' as const,
  candidate_visit_id: id,
  selected_location_id: place,
  scheduled_date: date,
  duration_minutes: 45,
});

describe('DS04 proposed schedule', () => {
  const saved: DssSnapshot = {
    trip_id: randomUUID(),
    plan_version: 1,
    timezone: 'UTC',
    activities: ['A', 'X', 'B', 'Y'].map(activity),
    selected_locations: [{ id: place, name: 'stop', planning_facts: {} as PlanningFacts }],
    candidates: [],
  };
  it('inserts C between A and B before the unselected X in both DS04 and Apply', () => {
    const plan = { ...saved, activities: ['A', 'B', 'X'].map(activity) };
    const order = ['A', 'C', 'B'];
    const group: ApplyGroup = {
      item_id: 'first',
      dates: [date],
      before_order: ['A', 'B'],
      resulting_order: order,
      operations: [create('C'), { type: 'REORDER', activity_ids: order }],
    };
    const expected = ['A', 'C', 'B', 'X'];
    expect(overlayDraft(plan, [date], group.operations).activities.map((a) => a.id)).toEqual(
      expected,
    );
    expect(projectGroups(plan, [group]).order).toEqual(expected);
    expect(plan.activities.map((a) => a.id)).toEqual(['A', 'B', 'X']);
  });

  it('projects the same slots as Apply, including multiple new occurrences before a trailing row', () => {
    const order = ['B', 'C', 'A', 'D'];
    const group: ApplyGroup = {
      item_id: 'first',
      dates: [date],
      before_order: ['A', 'B'],
      resulting_order: order,
      operations: [
        create('C'),
        create('D'),
        {
          type: 'SET_TIME',
          activity_id: 'D',
          starts_at: date + 'T10:00:00Z',
          ends_at: date + 'T10:45:00Z',
        },
        { type: 'REORDER', activity_ids: order },
      ],
    };
    const draft = overlayDraft(saved, [date], group.operations);
    expect(draft.activities.map((a) => a.id)).toEqual(projectGroups(saved, [group]).order);
    expect(draft.activities.map((a) => a.id)).toEqual(['B', 'X', 'C', 'A', 'D', 'Y']);
    expect(draft.activities[4]).toMatchObject({
      position: 4,
      scheduled_date: null,
      effective_date: date,
    });
    expect(saved.activities.map((a) => a.id)).toEqual(['A', 'X', 'B', 'Y']);
  });
  it('appends untouched candidates and handles repeated ordering without duplicating a row', () => {
    const draft = overlayDraft(
      saved,
      [date],
      [
        create('C'),
        create('D'),
        { type: 'REORDER', activity_ids: ['C', 'A'] },
        { type: 'REORDER', activity_ids: ['A', 'C'] },
      ],
    );
    expect(draft.activities.map((a) => a.id)).toEqual(['A', 'C', 'X', 'B', 'Y', 'D']);
  });
});

function fixture() {
  const trip = randomUUID(),
    owner = randomUUID();
  const access = {
    id: trip,
    plan_version: 1,
    timezone: 'UTC',
    start_at: date + 'T00:00:00Z',
    end_at: '2030-04-02T00:00:00Z',
  };
  const activities = ['A', 'B', 'C'].map((id, position) => ({
    ...activity(id, position),
    scheduled_date: null,
    inspected: 3,
    starts_at: date + 'T09:00:00Z',
    ends_at: date + 'T10:00:00Z',
  }));
  let stored: Record<string, unknown> | undefined;
  const query = vi.fn(async (sql: string, args: unknown[] = []) => {
    if (sql.startsWith(ACCESS_SQL)) return { rows: [access] };
    if (sql.includes('INSERT INTO dss_validation_snapshots')) {
      const compact = JSON.parse(String(args[5]));
      expect(compact.actor_user_id).toBe(owner);
      stored = {
        id: randomUUID(),
        base_plan_version: args[1],
        candidate_hash: args[2],
        evidence_hash: args[3],
        result_hash: args[4],
        compact_input: compact,
        leg_evidence: JSON.parse(String(args[6])),
        counts: JSON.parse(String(args[7])),
        expires_at: '2030-04-01T00:10:00Z',
        expired: false,
      };
      return { rows: [stored] };
    }
    if (sql.includes('FROM dss_validation_snapshots')) {
      expect(sql).toContain("compact_input->>'actor_user_id'=$3");
      return { rows: stored && args[2] === owner ? [stored] : [] };
    }
    if (sql.includes('FROM activities a')) return { rows: activities };
    if (sql.includes('OUTSIDE_TRIP')) return { rows: [{ reason: 'OUTSIDE_TRIP' }] };
    return { rows: [] };
  });
  const db = {
    withTransaction: (run: (client: QueryClient) => Promise<unknown>) =>
      run({ query } as unknown as QueryClient),
  } as unknown as DatabaseProvider;
  const travel = { dss: vi.fn() } as unknown as TravelClient;
  const validate = (request: ScheduleValidationRequest, actor = owner, signal?: AbortSignal) =>
    validateTripSchedule(db, travel, actor, trip, request, randomUUID(), Date.now() + 3000, signal);
  return { validate, query, owner, access };
}

describe('DS04 snapshot lifecycle', () => {
  const first = { dates: [date], expected_plan_version: 1, page_size: 1 };
  it('binds pages to their actor and rechecks the current version', async () => {
    const f = fixture();
    const page = await f.validate(first);
    expect(page.total_warnings).toBe(3);
    const next = {
      validation_id: page.validation_id,
      cursor: page.next_cursor!,
      expected_plan_version: 1,
    };
    await expect(f.validate(next, randomUUID())).rejects.toMatchObject({ status: 404 });
    await expect(f.validate(next)).resolves.toMatchObject({
      validation_id: page.validation_id,
      result_hash: page.result_hash,
      warnings: [{ activity_ids: ['A', 'C'] }],
    });
    f.access.plan_version++;
    await expect(f.validate(next)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  });
  it('checks edited dates but allows historical saved dates to be read after trip changes', async () => {
    const f = fixture();
    const historical = { ...first, dates: ['2029-01-01'] };
    await expect(f.validate(historical)).resolves.toMatchObject({ base_plan_version: 1 });
    await expect(
      f.validate({
        ...historical,
        proposed_changes: [{ ...create('new'), scheduled_date: '2029-01-01' }],
      }),
    ).rejects.toMatchObject({ status: 400, details: { reason: 'OUTSIDE_TRIP' } });
  });
  it('does not retain a snapshot for a cancelled validation', async () => {
    const f = fixture();
    await expect(f.validate(first, f.owner, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(
      f.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO dss_validation_snapshots')),
    ).toBe(false);
  });
});
