import { describe, expect, it, vi } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import { DestinationDraftService, draftNames } from './destination-draft.service';

const actor = '10000000-0000-4000-8000-000000000001',
  trip = '20000000-0000-4000-8000-000000000001',
  membership = '30000000-0000-4000-8000-000000000001';
type Draft = { names: string[]; version: number; updated_at: string };

function harness(access: Record<string, unknown> | null, stored?: Draft) {
  let draft = stored;
  const query = vi.fn(async (sql: string, args: unknown[]) => {
    if (sql.includes('FROM trips t JOIN')) {
      const row = {
        membership_id: membership,
        role: 'OWNER',
        plan_edit_policy: 'OWNER_ONLY',
        selected_editor: false,
        archived_at: null,
        ...access,
      };
      return { rows: access ? [row] : [] };
    }
    expect(args[0]).toBe(membership); // Never keyed by anything but the caller's own membership.
    const updated_at = '2026-12-22T00:00:00.000Z';
    if (sql.startsWith('INSERT')) draft = { names: args[2] as string[], version: 1, updated_at };
    if (sql.startsWith('UPDATE'))
      draft = { names: args[1] as string[], version: draft!.version + 1, updated_at };
    return { rows: draft ? [draft] : [] };
  });
  const database = {
    withTransaction: (work: (client: unknown) => unknown) => work({ query }),
  } as unknown as DatabaseProvider;
  return { service: new DestinationDraftService(database), query };
}
const save = (names: unknown, expected_version: unknown) => ({
  actor_user_id: actor,
  trip_id: trip,
  names,
  expected_version,
});

describe('T2: destination draft', () => {
  it('starts empty at version 0 and counts up from the first save', async () => {
    const { service } = harness({});
    expect(await service.get({ actor_user_id: actor, trip_id: trip })).toEqual({
      names: [],
      version: 0,
      updated_at: null,
    });
    expect(await service.save(save([' Hội An ', 'Huế'], 0))).toMatchObject({
      names: ['Hội An', 'Huế'],
      version: 1,
    });
    expect(await service.save(save(['Huế'], 1))).toMatchObject({ names: ['Huế'], version: 2 });
    expect(await service.save(save([], 2))).toMatchObject({ names: [], version: 3 });
  });
  it('does not overwrite what another device saved, but accepts a retry of the same list', async () => {
    const stored = { names: ['Huế'], version: 4, updated_at: '2026-12-22T00:00:00.000Z' };
    const { service, query } = harness({}, stored);
    await expect(service.save(save(['Đà Nẵng'], 3))).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current_version: 4 },
    });
    expect(await service.save(save(['Huế'], 3))).toMatchObject({ version: 4 });
    expect(query.mock.calls.some(([sql]) => /^(INSERT|UPDATE)/.test(sql))).toBe(false);
  });
  it('is hidden from people outside the Trip and needs plan editing to add', async () => {
    const outsider = harness(null).service;
    await expect(outsider.get({ actor_user_id: actor, trip_id: trip })).rejects.toMatchObject({
      status: 404,
    });
    await expect(outsider.save(save(['Huế'], 0))).rejects.toMatchObject({ status: 404 });
    await expect(harness({ role: 'MEMBER' }).service.save(save(['Huế'], 0))).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      harness({ archived_at: '2026-12-01T00:00:00Z' }).service.save(save(['Huế'], 0)),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('lets a member who can no longer edit clear their own draft', async () => {
    const stored = { names: ['Huế'], version: 1, updated_at: '2026-12-22T00:00:00.000Z' };
    expect(await harness({ role: 'MEMBER' }, stored).service.save(save([], 1))).toMatchObject({
      names: [],
      version: 2,
    });
  });
  it('bounds the list and every name', () => {
    expect(draftNames(Array.from({ length: 20 }, (_, i) => `Nơi ${i}`))).toHaveLength(20);
    for (const bad of [
      'Huế',
      [''],
      [7],
      ['a\0b'],
      ['ế'.repeat(201)],
      Array.from({ length: 21 }, () => 'Huế'),
    ])
      expect(() => draftNames(bad)).toThrow();
  });
});
