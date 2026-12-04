import { describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import { LocationService, readLocationOrder } from './location.service';

const actor = '10000000-0000-4000-8000-000000000001',
  trip = '20000000-0000-4000-8000-000000000001',
  operation = '40000000-0000-4000-8000-000000000001',
  correlation = '50000000-0000-4000-8000-000000000001';
const place = (n: number) => `30000000-0000-4000-8000-00000000000${n}`;
const access = {
  id: trip,
  start_at: '2026-12-01T00:00:00Z',
  end_at: '2026-12-03T00:00:00Z',
  timezone: 'UTC',
  role: 'OWNER',
  selected_editor: false,
  membership_id: actor,
  plan_edit_policy: 'OWNER_ONLY',
  plan_version: 4,
  export_revision: 7,
  archived_at: null,
};
const request = (ids: string[], version = 4) => ({
  actor_user_id: actor,
  operation_id: operation,
  trip_id: trip,
  expected_plan_version: version,
  entity_type: 'SELECTED_LOCATION',
  action: 'REORDER',
  fields_json: JSON.stringify({ location_ids: ids }),
});

function harness(overrides: Partial<typeof access> = {}) {
  const current = [place(1), place(2), place(3)];
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('FROM trips t JOIN'))
      return { rows: [{ ...access, ...overrides }], rowCount: 1 };
    if (sql.includes('FROM trip_operations')) return { rows: [], rowCount: 0 };
    if (sql.startsWith('SELECT id FROM selected_locations'))
      return { rows: current.map((id) => ({ id })), rowCount: current.length };
    if (sql.startsWith('UPDATE trips SET'))
      return { rows: [{ trip_id: trip, plan_version: 5, export_revision: 8 }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });
  const db = {
    withTransaction: async (work: (client: { query: typeof query }) => Promise<unknown>) =>
      work({ query }),
  };
  const service = new LocationService(
    db as unknown as DatabaseProvider,
    {} as unknown as ConfigService,
  );
  const sqls = () => query.mock.calls.map(([sql]) => String(sql));
  return { service, query, sqls };
}

describe('selected location order', () => {
  it('reads only a non-empty list of distinct ids', () => {
    expect(readLocationOrder(JSON.stringify({ location_ids: [place(2), place(1)] }))).toEqual([
      place(2),
      place(1),
    ]);
    for (const bad of [
      '{',
      JSON.stringify({ location_ids: [] }),
      JSON.stringify({ location_ids: [place(1), place(1)] }),
      JSON.stringify({ location_ids: ['not-a-uuid'] }),
      JSON.stringify({ location_ids: [place(1)], extra: true }),
      JSON.stringify([place(1)]),
    ])
      expect(() => readLocationOrder(bad)).toThrow();
  });

  it('saves a new order with positions, a new version, an audit row, an event and a receipt', async () => {
    const { service, query, sqls } = harness();
    const result = await service.reorder(
      request([place(3), place(1), place(2)]) as never,
      correlation,
    );
    expect(result.version).toMatchObject({ plan_version: 5, export_revision: 8 });
    // The fake ignores parameters, but the service passes them as the second argument.
    const update = (query.mock.calls as unknown as [string, unknown[]][]).find(([sql]) =>
      sql.includes('SET position=o.n-1'),
    );
    expect(update?.[1]).toEqual([trip, [place(3), place(1), place(2)]]);
    expect(sqls().some((sql) => sql.startsWith('UPDATE trips SET plan_version'))).toBe(true);
    expect(sqls().some((sql) => sql.includes('INSERT INTO trip_audit_logs'))).toBe(true);
  });

  it('keeps the version when the order does not change', async () => {
    const { service, sqls } = harness();
    const result = await service.reorder(
      request([place(1), place(2), place(3)]) as never,
      correlation,
    );
    expect(result.version).toMatchObject({ plan_version: 4 });
    expect(sqls().some((sql) => sql.includes('SET position'))).toBe(false);
    expect(sqls().some((sql) => sql.startsWith('UPDATE trips SET'))).toBe(false);
  });

  it('rejects a list that is not every location once, a stale version and a viewer', async () => {
    await expect(
      harness().service.reorder(request([place(1), place(2)]) as never, correlation),
    ).rejects.toThrow();
    await expect(
      harness().service.reorder(request([place(2), place(1), place(3)], 3) as never, correlation),
    ).rejects.toThrow();
    await expect(
      harness({ role: 'MEMBER' }).service.reorder(
        request([place(2), place(1), place(3)]) as never,
        correlation,
      ),
    ).rejects.toThrow();
  });
});
