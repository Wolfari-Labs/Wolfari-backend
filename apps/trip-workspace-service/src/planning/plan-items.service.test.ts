import { describe, expect, it, vi } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import {
  PlanItemsService,
  normalizeItemFields,
  normalizePackingBatch,
  reopensPacking,
} from './plan-items.service';
import { canChangePackingCompletion } from './plan.projection';

const actor = '10000000-0000-4000-8000-000000000001',
  trip = '20000000-0000-4000-8000-000000000001',
  item = '30000000-0000-4000-8000-000000000001',
  operation = '40000000-0000-4000-8000-000000000001';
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
const row = {
  id: item,
  trip_id: trip,
  scope_type: 'TRIP',
  plan_date: null,
  activity_id: null,
  label: 'White',
  description: null,
  public_description: null,
  source: 'MANUAL',
  name: 'Water',
  quantity: '1.00',
  unit: null,
  note: null,
  category: null,
  due_at: null,
  assigned_member_id: null,
  status: 'TODO',
  completed_by_user_id: null,
  completed_at: null,
};
const command = {
  actor_user_id: actor,
  operation_id: operation,
  trip_id: trip,
  expected_plan_version: 4,
  entity_type: 'DRESS_CODE',
  action: 'CREATE',
  fields_json: JSON.stringify({ scope_type: 'TRIP', label: 'White' }),
};
const packingCommand = {
  ...command,
  entity_type: 'PACKING_ITEM',
  fields_json: JSON.stringify({ name: 'Water' }),
};
function harness(
  overrides: Partial<typeof access> = {},
  saved?: unknown,
  activeMember = true,
  managed = false,
  packing: Record<string, unknown> = {},
) {
  const query = vi.fn(async (sql: string, args?: unknown[]) => {
    if (sql.includes('FROM trips t JOIN'))
      return { rows: [{ ...access, ...overrides }], rowCount: 1 };
    if (sql.includes('FROM trip_operations'))
      return { rows: saved ? [saved] : [], rowCount: saved ? 1 : 0 };
    if (sql.includes('FROM dresscode_decisions'))
      return { rows: managed ? [{ id: item }] : [], rowCount: managed ? 1 : 0 };
    if (sql.includes('id=ANY($2::uuid[])')) {
      const rows = activeMember ? (args![1] as string[]).map((id) => ({ id })) : [];
      return { rows, rowCount: rows.length };
    }
    if (sql.includes('FROM trip_members WHERE'))
      return { rows: [], rowCount: activeMember ? 1 : 0 };
    if (sql.includes('AS valid')) return { rows: [{ valid: true }], rowCount: 1 };
    if (sql.includes('FROM dress_codes') || sql.includes('FROM packing_items'))
      return { rows: [{ ...row, ...packing }], rowCount: 1 };
    if (sql.includes('FROM selected_locations'))
      return { rows: [{ ...row, latitude: '16.060000', longitude: '108.240000', provider: 'WOLFARI',
        source: 'PROVIDER', provider_place_id: 'fixture-place', opening_hours: null, metadata: {}, fetched_at: null }], rowCount: 1 };
    if (sql.includes('jsonb_to_recordset')) {
      const rows = (JSON.parse(String(args![2])) as object[]).map((value, index) => ({
        ...row,
        ...value,
        id: item.slice(0, -1) + index,
      }));
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('INSERT INTO dress_codes') || sql.startsWith('INSERT INTO packing_items'))
      return { rows: [{ id: item }], rowCount: 1 };
    if (sql.startsWith('UPDATE trips SET'))
      return { rows: [{ trip_id: trip, plan_version: 5, export_revision: 8 }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });
  const db = {
    withTransaction: async (work: (client: { query: typeof query }) => Promise<unknown>) =>
      work({ query }),
  };
  return { service: new PlanItemsService(db as unknown as DatabaseProvider), query };
}
describe('shared Plan collections', () => {
  it('patches attribution without replacing the location category or other provider data', async () => {
    const { service, query } = harness();
    const attribution = [{ text: 'OpenStreetMap', url: 'https://www.openstreetmap.org/copyright' }];
    await service.mutate({
      ...command, item_id: item, entity_type: 'SELECTED_LOCATION', action: 'UPDATE',
      fields_json: JSON.stringify({ attribution }),
    }, operation);
    const update = query.mock.calls.find(([sql]) =>
      sql.startsWith('UPDATE selected_locations')) as unknown as [string, unknown[]];
    expect(update[0]).toContain('metadata=metadata || $3::jsonb');
    expect(JSON.parse(String(update[1][2]))).toEqual({ attribution });
    expect(update[0]).not.toContain('planning_facts=');
  });
  it.each([
    [{ name: 'Another label' }, false],
    [{ latitude: '16.06', longitude: '108.2400' }, false],
    [{ latitude: '21.03', longitude: '105.85' }, true],
    [{ latitude: null, longitude: null }, true],
  ] as const)('writes planning facts in the same UPDATE only when the pin changes %j', async (fields, changed) => {
    const { service, query } = harness();
    await service.mutate({
      ...command, item_id: item, entity_type: 'SELECTED_LOCATION', action: 'UPDATE',
      fields_json: JSON.stringify(fields),
    }, operation);
    const updates = query.mock.calls.filter(([sql]) =>
      sql.startsWith('UPDATE selected_locations')) as unknown as [string, unknown[]][];
    expect(updates).toHaveLength(1);
    const [sql, args] = updates[0]!;
    expect(sql.includes('planning_facts=')).toBe(changed);
    if (changed) {
      const facts = JSON.parse(String(args.at(-1)));
      expect(facts.coordinates.origin).toBe('USER_OVERRIDE');
      expect(facts.coordinates.value?.latitude ?? null).toBe(args[2] === null ? null : Number(args[2]));
      expect(facts.canonical_key).toBe('fixture-place');
    }
  });
  it('protects active workflow mirrors from generic dresscode writes', async () => {
    for (const action of ['UPDATE', 'DELETE']) {
      const { service, query } = harness({}, undefined, true, true);
      await expect(
        service.mutate(
          {
            ...command,
            action,
            item_id: item,
            fields_json: JSON.stringify(action === 'UPDATE' ? { label: 'Changed' } : {}),
          },
          operation,
        ),
      ).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
        details: { reason: 'LEGACY_REVIEW_REQUIRED' },
      });
      expect(query.mock.calls.some(([sql]) => /^(INSERT|UPDATE|DELETE)/.test(sql))).toBe(false);
    }
  });
  it('rejects field injection, invalid decimals and malformed scopes before writes', () => {
    expect(() =>
      normalizeItemFields('PACKING_ITEM', 'CREATE', { name: 'Water', quantity: '1.234' }),
    ).toThrow();
    expect(() =>
      normalizeItemFields('PACKING_ITEM', 'UPDATE', { name: 'Water', status: 'COMPLETED' }),
    ).toThrow();
    expect(() =>
      normalizeItemFields('DRESS_CODE', 'CREATE', { label: 'x', scope_type: 'UNKNOWN' }),
    ).toThrow();
    expect(() =>
      normalizeItemFields('PACKING_ITEM', 'CREATE', { name: 'x', quantity: '0' }),
    ).toThrow();
    expect(
      normalizeItemFields('PACKING_ITEM', 'CREATE', { name: ' Water ', quantity: '1.25' }),
    ).toMatchObject({ name: 'Water', quantity: '1.25', due_at: null });
  });
  it('uses one transaction for item, plan revision, audit, outbox and receipt', async () => {
    const { service, query } = harness();
    const result = await service.mutate(packingCommand, operation);
    expect(result.version).toEqual({ trip_id: trip, plan_version: 5, export_revision: 8 });
    expect(result.item).toMatchObject({ id: item, name: 'Water' });
    const sql = query.mock.calls.map(([sql]) => sql);
    for (const table of ['packing_items', 'trip_audit_logs', 'outbox_events', 'trip_operations'])
      expect(sql.some((value) => value.startsWith('INSERT INTO ' + table))).toBe(true);
    expect(sql[0]).toContain('pg_advisory_xact_lock');
    expect(sql[1]).toContain('FOR UPDATE');
  });
  it('does not write for viewers, archived trips or stale versions', async () => {
    for (const override of [
      { role: 'MEMBER' },
      { archived_at: '2026-12-01T00:00:00Z' },
      { plan_version: 6 },
    ]) {
      const { service, query } = harness(override as Partial<typeof access>);
      await expect(service.mutate(command, operation)).rejects.toThrow();
      expect(query.mock.calls.some(([sql]) => /^(INSERT|UPDATE|DELETE)/.test(sql))).toBe(false);
    }
  });
  it('replays a matching receipt without another mutation and rejects changed intent', async () => {
    const first = harness();
    await first.service.mutate(packingCommand, operation);
    const insert = first.query.mock.calls.find(([sql]) =>
      sql.startsWith('INSERT INTO trip_operations'),
    ) as unknown as [string, unknown[]];
    const values = insert[1];
    const receipt = {
      operation_type: values[2],
      actor_user_id: actor,
      trip_id: trip,
      request_hash: values[4],
      state: 'SUCCEEDED',
      outcome: values[6],
    };
    const replay = harness({}, receipt);
    expect((await replay.service.mutate(packingCommand, operation)).version.plan_version).toBe(5);
    expect(replay.query.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(false);
    await expect(
      replay.service.mutate(
        { ...packingCommand, fields_json: JSON.stringify({ name: 'Changed' }) },
        operation,
      ),
    ).rejects.toThrow();
  });
  it('validates references within this Trip and completion membership ownership', async () => {
    const base = {
      ...command,
      entity_type: 'PACKING_ITEM',
      fields_json: JSON.stringify({ name: 'Water', assigned_member_id: actor }),
    };
    await expect(harness({}, undefined, false).service.mutate(base, operation)).rejects.toThrow();
    const complete = {
      ...base,
      action: 'COMPLETE',
      item_id: item,
      fields_json: JSON.stringify({ status: 'TODO' }),
    };
    // H3 changed this rule: marking and unmarking now need the same right, so only an item someone
    // else carries stays closed to a member who cannot edit.
    await expect(
      harness({ role: 'MEMBER' }, undefined, true, false, {
        assigned_member_id: someoneElse,
      }).service.mutate(complete, operation),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});

const someoneElse = '50000000-0000-4000-8000-000000000001';
const done = {
  status: 'COMPLETED',
  quantity: '2.00',
  assigned_member_id: actor,
  completed_by_user_id: someoneElse,
  completed_at: '2026-12-01T05:00:00.000Z',
};
type Call = [string, unknown[]];
const callsOf = (query: { mock: { calls: unknown[] } }) => query.mock.calls as Call[];
const edit = (fields: object) => ({
  ...packingCommand,
  action: 'UPDATE',
  item_id: item,
  fields_json: JSON.stringify(fields),
});

describe('H3: a finished packing item that is needed again', () => {
  it.each([
    [{ quantity: '3' }, true],
    [{ assigned_member_id: someoneElse }, true],
    [{ assigned_member_id: null }, true],
    [{ quantity: '2.00' }, false],
    [{ quantity: '1' }, false],
    [{ assigned_member_id: actor }, false],
    [{ name: 'Nước suối', note: 'chai lớn' }, false],
    [{ quantity: '1', assigned_member_id: actor, note: null }, false],
  ] as const)('%j reopens it: %s', async (fields, reopened) => {
    const { service, query } = harness({}, undefined, true, false, done);
    const result = await service.mutate(edit(fields), operation);
    expect(result.reopened).toBe(reopened);
    const update = callsOf(query).find(([sql]) => sql.startsWith('UPDATE packing_items'))!;
    // Same statement as the edit: nobody can read the new quantity with the old tick.
    expect(update[0].includes("status='TODO',completed_by_user_id=NULL,completed_at=NULL")).toBe(
      reopened,
    );
    const audit = callsOf(query).find(([sql]) => sql.startsWith('INSERT INTO trip_audit_logs'))!;
    const details = JSON.parse(String(audit[1][7])) as Record<string, unknown>;
    expect(details.changed_fields).toEqual([
      ...Object.keys(normalizeItemFields('PACKING_ITEM', 'UPDATE', fields)),
      ...(reopened ? ['status'] : []),
    ]);
    expect(details.reopened).toEqual(
      reopened
        ? { completed_by_user_id: someoneElse, completed_at: '2026-12-01T05:00:00.000Z' }
        : undefined,
    );
  });
  it('never "reopens" an item that is still to do', () => {
    expect(
      reopensPacking(
        { status: 'TODO', quantity: '1.00', assigned_member_id: null },
        { quantity: '5.00', assigned_member_id: actor },
      ),
    ).toBe(false);
  });
  it.each([
    ['editor, carried by someone else', { role: 'OWNER' }, someoneElse, true],
    ['carrier', { role: 'MEMBER' }, actor, true],
    ['nobody carries it', { role: 'MEMBER' }, null, true],
    ['carried by someone else', { role: 'MEMBER' }, someoneElse, false],
  ] as const)('marks and unmarks under one rule: %s', async (_, viewer, assigned, allowed) => {
    expect(
      canChangePackingCompletion(
        { editor: viewer.role === 'OWNER', membershipId: access.membership_id },
        assigned,
      ),
    ).toBe(allowed);
    // The tick was made by another user every time: that alone must not block taking it back.
    for (const [status, next] of [
      ['TODO', 'COMPLETED'],
      ['COMPLETED', 'TODO'],
    ]) {
      const { service } = harness(viewer, undefined, true, false, {
        ...(status === 'COMPLETED' ? done : {}),
        assigned_member_id: assigned,
      });
      const attempt = service.mutate(
        {
          ...packingCommand,
          action: 'COMPLETE',
          item_id: item,
          fields_json: JSON.stringify({ status: next }),
        },
        operation,
      );
      if (allowed)
        expect((await attempt).item).toMatchObject({ can_change_completion: true });
      else await expect(attempt).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    }
  });
});

describe('H4: packing batch', () => {
  const batch = (items: unknown, extra: object = {}) => ({
    actor_user_id: actor,
    operation_id: operation,
    trip_id: trip,
    expected_plan_version: 4,
    items_json: JSON.stringify(items),
    ...extra,
  });
  const writes = (query: { mock: { calls: unknown[] } }) =>
    callsOf(query).filter(([sql]) => /^(INSERT|UPDATE|DELETE)/.test(sql));

  it('writes every item with one version, one audit row, one event and one receipt', async () => {
    const { service, query } = harness();
    const result = await service.createPackingItems(
      batch([{ name: 'Lều' }, { name: ' Đèn pin ', quantity: '2', assigned_member_id: actor }]),
      operation,
    );
    expect(result.version.plan_version).toBe(5);
    expect(result.items.map((value) => value.name)).toEqual(['Lều', 'Đèn pin']);
    expect(result.items.every((value) => value.can_change_completion === true)).toBe(true);
    expect(writes(query).map(([sql]) => /^(\w+) (?:INTO )?(\w+)/.exec(sql)!.slice(1).join(' '))).toEqual(
      [
        'INSERT packing_items',
        'UPDATE trips',
        'INSERT trip_audit_logs',
        'INSERT outbox_events',
        'INSERT trip_operations',
      ],
    );
    const event = callsOf(query).find(([sql]) => sql.startsWith('INSERT INTO outbox_events'))!;
    expect(JSON.parse(String(event[1][5])).changed_entities).toHaveLength(2);
  });
  it.each([
    [[{ name: 'Lều' }, { name: ' ' }], 1, 'name'],
    [[{ quantity: '2' }], 0, 'name'],
    [[{ name: 'Lều' }, { name: 'Đèn' }, { name: 'Dây', quantity: '0' }], 2, 'quantity'],
    [[{ name: 'Lều', due_at: 'mai' }], 0, 'due_at'],
    [[{ name: 'Lều', assigned_member_id: 'x' }], 0, 'assigned_member_id'],
    [[{ name: 'Lều', status: 'COMPLETED' }], 0, undefined],
    [[{ name: 'Lều' }, null], 1, 'name'],
  ])('names the first bad item of %j and writes nothing', async (items, item_index, field) => {
    const { service, query } = harness();
    await expect(service.createPackingItems(batch(items), operation)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { reason: 'PACKING_ITEM_INVALID', item_index, ...(field ? { field } : {}) },
    });
    expect(query).not.toHaveBeenCalled();
  });
  it('points at the item whose carrier is not an active member', async () => {
    const { service, query } = harness({}, undefined, false);
    await expect(
      service.createPackingItems(
        batch([{ name: 'Lều' }, { name: 'Đèn', assigned_member_id: someoneElse }]),
        operation,
      ),
    ).rejects.toMatchObject({
      details: { reason: 'PACKING_ITEM_INVALID', item_index: 1, field: 'assigned_member_id' },
    });
    expect(writes(query)).toEqual([]);
  });
  it('accepts 1 to 50 items', () => {
    const many = (length: number) => Array.from({ length }, (_, i) => ({ name: `Món ${i}` }));
    expect(normalizePackingBatch(many(50))).toHaveLength(50);
    for (const bad of [[], many(51), {}, null]) expect(() => normalizePackingBatch(bad)).toThrow();
  });
  it('refuses viewers, archived trips and stale versions', async () => {
    for (const [override, code] of [
      [{ role: 'MEMBER' }, 'PERMISSION_DENIED'],
      [{ archived_at: '2026-12-01T00:00:00Z' }, 'STATE_CONFLICT'],
      [{ plan_version: 6 }, 'VERSION_CONFLICT'],
    ] as const) {
      const { service, query } = harness(override as unknown as Partial<typeof access>);
      await expect(
        service.createPackingItems(batch([{ name: 'Lều' }]), operation),
      ).rejects.toMatchObject({ code });
      expect(writes(query)).toEqual([]);
    }
  });
  it('replays the first result for the same key and rejects a changed list', async () => {
    const first = harness();
    const original = await first.service.createPackingItems(batch([{ name: 'Lều' }]), operation);
    const values = callsOf(first.query).find(([sql]) =>
      sql.startsWith('INSERT INTO trip_operations'),
    )![1];
    const replay = harness(
      { plan_version: 9 },
      {
        operation_type: values[2],
        actor_user_id: actor,
        trip_id: trip,
        request_hash: values[4],
        state: 'SUCCEEDED',
        outcome: values[6],
      },
    );
    expect(await replay.service.createPackingItems(batch([{ name: 'Lều' }]), operation)).toEqual(
      original,
    );
    expect(writes(replay.query)).toEqual([]);
    await expect(
      replay.service.createPackingItems(batch([{ name: 'Đèn' }]), operation),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
});
