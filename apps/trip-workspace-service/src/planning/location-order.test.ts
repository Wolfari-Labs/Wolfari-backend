import { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import { describe, expect, it, vi } from 'vitest';
import { MAX_INT32 } from '../trip-common';
import { LocationService } from './location.service';

const actor = '10000000-0000-4000-8000-000000000001';
const trip = '20000000-0000-4000-8000-000000000001';
const operation = '30000000-0000-4000-8000-000000000001';
const correlation = '40000000-0000-4000-8000-000000000001';
const a = 'aa000000-0000-4000-8000-000000000001';
const b = 'bb000000-0000-4000-8000-000000000002';
const c = 'cc000000-0000-4000-8000-000000000003';
const previous = [a, b, c];
const command = {
  operation_id: operation,
  actor_user_id: actor,
  trip_id: trip,
  expected_plan_version: 4,
  location_ids: [b, a, c],
};
const version = { trip_id: trip, plan_version: 5, export_revision: 8 };
const owner = {
  id: trip,
  role: 'OWNER',
  plan_edit_policy: 'OWNER_ONLY',
  selected_editor: false,
  archived_at: null,
  plan_version: 4,
  export_revision: 7,
};

// Only the transaction client is faked. Validation, permissions, receipt hashing and the
// PlanUpdated event schema all run through the actual implementation.
function harness(
  options: {
    access?: Record<string, unknown> | null;
    receipt?: Record<string, unknown>;
    failAt?: string;
  } = {},
) {
  const query = vi.fn(async (sql: string, params: unknown[]) => {
    if (options.failAt && sql.startsWith(options.failAt)) throw Error('write failed');
    if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
    if (sql.startsWith('SELECT id FROM trips')) return { rows: [{ id: trip }] };
    if (sql.includes('FROM trips t JOIN trip_members'))
      return { rows: options.access === null ? [] : [{ ...owner, ...options.access }] };
    if (sql.includes('FROM trip_operations'))
      return { rows: options.receipt ? [options.receipt] : [] };
    if (sql.includes('FROM selected_locations')) {
      expect(params).toEqual([trip]);
      return { rows: previous.map((id) => ({ id })) };
    }
    if (sql.startsWith('UPDATE trips SET')) return { rows: [version] };
    if (
      /^(INSERT INTO (trip_operations|trip_audit_logs|outbox_events)|UPDATE selected_locations)/.test(
        sql,
      )
    )
      return { rows: [], rowCount: 1 };
    throw Error('Unexpected statement: ' + sql);
  });
  const withTransaction = vi.fn(
    async (work: (client: { query: typeof query }) => Promise<unknown>) => work({ query }),
  );
  const service = new LocationService(
    { withTransaction } as unknown as DatabaseProvider,
    new ConfigService(),
  );
  const calls = query.mock.calls;
  const writes = () => calls.filter(([sql]) => /^(INSERT|UPDATE|DELETE)/.test(sql));
  const statement = (prefix: string) => {
    const matches = calls.filter(([sql]) => sql.startsWith(prefix));
    expect(matches).toHaveLength(1);
    return matches[0]!;
  };
  return { service, withTransaction, calls, writes, statement };
}

async function storedReceipt(ids = command.location_ids) {
  const first = harness();
  const outcome = await first.service.reorder({ ...command, location_ids: ids }, correlation);
  const [, args] = first.statement('INSERT INTO trip_operations');
  expect(args.slice(0, 4)).toEqual([operation, trip, 'REORDER_SELECTED_LOCATIONS', actor]);
  expect(args[5]).toBe(outcome.version!.plan_version);
  expect(JSON.parse(String(args[6]))).toEqual(outcome);
  expect(JSON.parse(String(args[7]))).toEqual({ expected_plan_version: 4, location_ids: ids });
  return {
    operation_id: operation,
    trip_id: trip,
    operation_type: args[2],
    actor_user_id: actor,
    request_hash: args[4],
    state: 'SUCCEEDED',
    outcome: args[6],
  };
}

describe('LocationService.reorder', () => {
  it('locks membership and trip order, then writes one revision, audit, event and receipt', async () => {
    const h = harness();
    expect(await h.service.reorder(command, correlation)).toEqual({ version });
    expect(h.withTransaction).toHaveBeenCalledTimes(1);
    expect(h.calls[0]).toEqual([expect.stringContaining('pg_advisory_xact_lock'), [operation]]);
    expect(h.calls[1]).toEqual([expect.stringContaining('deleted_at IS NULL FOR UPDATE'), [trip]]);
    expect(h.calls[2]).toEqual([expect.stringContaining('FOR UPDATE OF m'), [trip, actor]]);
    expect(h.calls[2]![0]).toContain('m.left_at IS NULL');
    expect(h.statement('SELECT id FROM selected_locations')[0]).toContain(
      'ORDER BY position NULLS LAST,created_at,id FOR UPDATE',
    );
    const writes = h.writes();
    expect(writes.map(([sql]) => sql.match(/^(?:UPDATE|INSERT INTO) (\w+)/)?.[1])).toEqual([
      'selected_locations',
      'trips',
      'trip_audit_logs',
      'outbox_events',
      'trip_operations',
    ]);
    const [update, values] = writes[0]!;
    expect(update).toContain('unnest($2::uuid[]) WITH ORDINALITY');
    expect(update).toContain('l.trip_id=$1 AND l.id=o.id');
    expect(update).toContain('position = (o.ord - 1)::integer');
    expect(values).toEqual([trip, [b, a, c]]);
    expect(writes[1]![0]).toContain(
      'plan_version=plan_version+1,export_revision=export_revision+1',
    );
    expect(writes[1]![1]).toEqual([trip]);
    const audit = writes[2]![1];
    expect(audit.slice(0, 5)).toEqual([trip, actor, 'REORDER_SELECTED_LOCATIONS', 4, 5]);
    expect(JSON.parse(String(audit[5]))).toEqual({ previous, location_ids: [b, a, c] });
    expect(audit[6]).toBe(correlation);
    const event = writes[3]![1];
    expect(event.slice(1, 5)).toEqual(['PlanUpdated', trip, 5, correlation]);
    expect(event.slice(7)).toEqual([operation, actor]);
    expect(JSON.parse(String(event[5]))).toMatchObject({
      trip_id: trip,
      plan_version: 5,
      source_version: 5,
      tombstones: [],
      changed_entities: [b, a].map((id) => ({ id, type: 'SELECTED_LOCATION', action: 'UPSERT' })),
    });
    expect(h.calls.some(([sql]) => /\bactivities\b/.test(sql))).toBe(false);
  });

  it.each([
    { plan_edit_policy: 'ALL_MEMBERS', selected_editor: false },
    { plan_edit_policy: 'SELECTED_MEMBERS', selected_editor: true },
  ])('allows an authorized editor under $plan_edit_policy', async (policy) => {
    const h = harness({ access: { role: 'MEMBER', ...policy } });
    expect(await h.service.reorder(command, correlation)).toEqual({ version });
  });

  it.each([
    { access: null, code: 'RESOURCE_NOT_FOUND', status: 404 },
    { access: { role: 'MEMBER' }, code: 'PERMISSION_DENIED', status: 403 },
    {
      access: { role: 'MEMBER', plan_edit_policy: 'SELECTED_MEMBERS' },
      code: 'PERMISSION_DENIED',
      status: 403,
    },
    { access: { archived_at: '2026-12-20T00:00:00Z' }, code: 'STATE_CONFLICT', status: 409 },
    { access: { export_revision: MAX_INT32 }, code: 'STATE_CONFLICT', status: 409 },
  ])('rejects $code before any writes for $access', async ({ access, code, status }) => {
    const h = harness({ access });
    await expect(h.service.reorder(command, correlation)).rejects.toMatchObject({ code, status });
    expect(h.writes()).toEqual([]);
  });

  it('reports the current version before reading locations on a stale command', async () => {
    const h = harness({ access: { plan_version: 6 } });
    await expect(h.service.reorder(command, correlation)).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      status: 409,
      details: { plan_version: 6 },
    });
    expect(h.calls.some(([sql]) => sql.includes('selected_locations'))).toBe(false);
    expect(h.writes()).toEqual([]);
  });

  it.each([
    { location_ids: [] },
    { location_ids: undefined },
    { location_ids: [a, 'invalid', c] },
    { expected_plan_version: 0 },
    { expected_plan_version: MAX_INT32 + 1 },
    { actor_user_id: 'invalid' },
    { operation_id: 'invalid' },
    { trip_id: 'invalid' },
  ])('validates %j before taking transaction locks', async (patch) => {
    const h = harness();
    await expect(h.service.reorder({ ...command, ...patch }, correlation)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      status: 400,
    });
    expect(h.withTransaction).not.toHaveBeenCalled();
  });

  it.each([
    { ids: [a, b] },
    { ids: [a, b, c, trip] },
    { ids: [a, a.toUpperCase(), c] },
    { ids: [a, b, trip] },
  ])('requires an exact permutation of this trip for $ids', async ({ ids }) => {
    const h = harness();
    await expect(
      h.service.reorder({ ...command, location_ids: ids }, correlation),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      status: 400,
    });
    expect(h.writes()).toEqual([]);
  });

  it('records a no-op without a revision, audit or event and replays its original result', async () => {
    const h = harness();
    const same = { ...command, location_ids: previous };
    const unchanged = { version: { trip_id: trip, plan_version: 4, export_revision: 7 } };
    expect(await h.service.reorder(same, correlation)).toEqual(unchanged);
    expect(h.writes()).toEqual([h.statement('INSERT INTO trip_operations')]);
    const replay = harness({ receipt: await storedReceipt(previous), access: { plan_version: 6 } });
    expect(await replay.service.reorder(same, correlation)).toEqual(unchanged);
    expect(replay.writes()).toEqual([]);
  });

  it('replays a normalized intent after the plan changed without applying it again', async () => {
    const h = harness({ receipt: await storedReceipt(), access: { plan_version: 9 } });
    const request = { ...command, location_ids: [b.toUpperCase(), a, c] };
    expect(await h.service.reorder(request, actor)).toEqual({ version });
    expect(h.calls.some(([sql]) => sql.includes('selected_locations'))).toBe(false);
    expect(h.writes()).toEqual([]);
  });

  it.each([
    { location_ids: previous },
    { expected_plan_version: 5 },
    { actor_user_id: trip },
    { trip_id: actor },
  ])('rejects a reused operation for a different intent %j', async (patch) => {
    const h = harness({ receipt: await storedReceipt() });
    await expect(h.service.reorder({ ...command, ...patch }, correlation)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
      status: 409,
    });
    expect(h.writes()).toEqual([]);
  });

  it('does not reveal an old receipt after editing rights are revoked', async () => {
    const h = harness({ receipt: await storedReceipt(), access: { role: 'MEMBER' } });
    await expect(h.service.reorder(command, correlation)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      status: 403,
    });
    expect(h.calls.some(([sql]) => sql.includes('trip_operations'))).toBe(false);
    expect(h.writes()).toEqual([]);
  });

  it.each([
    'INSERT INTO trip_audit_logs',
    'INSERT INTO outbox_events',
    'INSERT INTO trip_operations',
  ])('propagates a failure at %s to the transaction and issues no later writes', async (failAt) => {
    const h = harness({ failAt });
    await expect(h.service.reorder(command, correlation)).rejects.toThrow('write failed');
    expect(h.withTransaction).toHaveBeenCalledTimes(1);
    await expect(h.withTransaction.mock.results[0]!.value).rejects.toThrow('write failed');
    expect(h.calls.at(-1)![0]).toContain(failAt);
  });
});
