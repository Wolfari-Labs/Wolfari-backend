import { describe, expect, it, vi } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import { TripService } from '../trip.service';
import { ACCESS_SQL } from './plan.projection';

const actor = '10000000-0000-4000-8000-000000000001';
const trip = '20000000-0000-4000-8000-000000000001';
const joined = '2026-12-01T00:00:00.000Z';

// The POI gateway now asks only GetTrip. Check the actual statement bindings, not just the
// response shape of a mocked gateway call. Both reads must follow the same membership rules.
describe('Places read access via GetTrip', () => {
  it.each(['active', 'archived', 'left', 'deleted', 'non-member'])('%s', async (scenario) => {
    const rows = ['active', 'archived'].includes(scenario)
      ? [{
          id: trip, start_at: joined, end_at: '2026-12-03T00:00:00.000Z',
          archived_at: scenario === 'archived' ? joined : null, membership_role: 'MEMBER',
          membership_user_id: actor, membership_joined_at: joined, membership_left_at: null,
        }]
      : [];
    const query = vi.fn<(sql: string, args: unknown[]) => Promise<{ rows: typeof rows }>>();
    query.mockResolvedValue({ rows });
    const result = new TripService({ query } as unknown as DatabaseProvider).get(actor, trip);
    if (rows.length) await expect(result).resolves.toMatchObject({ permissions: ['TRIP_VIEW'] });
    else await expect(result).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    expect(query).toHaveBeenCalledTimes(1);
    const [statement, params] = query.mock.calls[0]!;
    expect(params).toEqual([trip, actor]);
    const membership = (sql: string) => sql.slice(sql.lastIndexOf('FROM trips t')).replace(/\s+/g, ' ').trim();
    expect(membership(statement)).toBe(membership(ACCESS_SQL));
    expect(membership(statement)).toContain('m.user_id=$2 AND m.left_at IS NULL');
    expect(membership(statement)).toContain('t.id=$1 AND t.deleted_at IS NULL');
  });
});
