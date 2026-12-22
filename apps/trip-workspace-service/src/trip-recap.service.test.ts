import { describe, expect, it } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import { projectRecap, recapPhase, TripRecapService } from './trip-recap.service';

const row = {
  start_at: '2026-12-10T00:00:00Z',
  end_at: '2026-12-13T00:00:00Z',
  archived_at: null,
  activities_planned: 0,
  activities_completed: 0,
  places_planned: 0,
  places_linked: 0,
  places_completed: 0,
  packing_planned: 0,
  packing_completed: 0,
  members_current: 1,
  members_left: 0,
};

describe('C1: trip recap', () => {
  it('reports nothing planned as no data, not as zero done', () => {
    expect(projectRecap(row)).toMatchObject({
      activities_planned: 0,
      activities_confirmed: null,
      places_confirmed: null,
      packing_confirmed: null,
    });
  });
  it('reports planned but never confirmed as 0', () => {
    expect(
      projectRecap({
        ...row,
        activities_planned: 4,
        places_planned: 3,
        places_linked: 2,
        packing_planned: 5,
      }),
    ).toMatchObject({
      activities_confirmed: 0,
      places_confirmed: 0,
      places_without_activity: 1,
      packing_confirmed: 0,
    });
  });
  it('does not guess about places no activity points to', () => {
    expect(projectRecap({ ...row, places_planned: 3 })).toMatchObject({
      places_planned: 3,
      places_confirmed: null,
      places_without_activity: 3,
    });
  });
  it.each([
    ['2026-12-09T00:00:00Z', null, 'NOT_STARTED'],
    ['2026-12-10T00:00:00Z', null, 'IN_PROGRESS'],
    ['2026-12-13T00:00:00Z', null, 'ENDED'],
    // Archived before it began: the dates passing later does not turn it into a trip that was made.
    ['2027-01-01T00:00:00Z', '2026-12-01T00:00:00Z', 'NOT_STARTED'],
    ['2027-01-01T00:00:00Z', '2026-12-20T00:00:00Z', 'ENDED'],
  ])('at %s, archived %s: %s', (now, archived_at, phase) => {
    expect(recapPhase({ ...row, archived_at }, new Date(now))).toBe(phase);
  });
  it('hides the Trip from anyone who is not an active member', async () => {
    const database = { query: async () => ({ rows: [] }) } as unknown as DatabaseProvider;
    const id = '10000000-0000-4000-8000-000000000001';
    await expect(
      new TripRecapService(database).recap({ actor_user_id: id, trip_id: id }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
