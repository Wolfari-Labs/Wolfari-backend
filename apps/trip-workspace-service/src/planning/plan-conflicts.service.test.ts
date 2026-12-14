import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import type { TravelV1 } from '@wolfari/contracts/grpc';
import { PlanConflictsService } from './plan-conflicts.service';
import type { TravelClient } from './travel.client';

const request = { actor_user_id: randomUUID(), trip_id: randomUUID() };
const correlation = randomUUID();
const base = Date.parse('2032-05-01T00:00:00Z');
function visit(start: number, end: number, place?: number) {
  const starts_at = new Date(base + start * 60_000);
  const ends_at = new Date(base + end * 60_000);
  const plan_date = starts_at.toISOString().slice(0, 10);
  return {
    id: randomUUID(),
    plan_version: 5,
    starts_at,
    ends_at,
    plan_date,
    past_midnight: new Date(ends_at.getTime() - 1).toISOString().slice(0, 10) > plan_date,
    selected_location_id: place == null ? null : 'place-' + place,
    latitude: place ?? null,
    longitude: place == null ? null : 108,
  };
}

function fixture(rows: object[]) {
  const query = vi.fn(async () => ({ rows }));
  const transferDurations = vi.fn<TravelClient['transferDurations']>(
    async (legs: TravelV1.TransferLeg[]) => legs.map(() => ({ duration_seconds: 120 })),
  );
  const service = new PlanConflictsService(
    { query } as unknown as DatabaseProvider,
    { transferDurations } as unknown as TravelClient,
  );
  const controller = new AbortController();
  const deadline = Date.now() + 5000;
  const read = () => service.read(request, correlation, deadline, controller.signal);
  return { read, service, query, transferDurations, deadline, controller };
}

describe('Plan conflict snapshot', () => {
  it('distinguishes a hidden trip from an authorized plan without timed activities', async () => {
    await expect(fixture([]).read()).rejects.toMatchObject({ status: 404 });
    const { read, query, transferDurations } = fixture([{ id: null, plan_version: 12 }]);
    expect(await read()).toEqual({ plan_version: 12, travel_checked: true, items: [] });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('m.left_at IS NULL'), [
      request.trip_id,
      request.actor_user_id,
      20_001,
    ]);
    expect(transferDurations).not.toHaveBeenCalled();
  });
  it('detects collisions across local midnight and excludes touching half-open boundaries', async () => {
    const a = visit(1410, 1470),
      b = visit(1455, 1500);
    const { items } = await fixture([a, b, visit(1500, 1560), visit(2800, 2880)]).read();
    expect(items).toEqual([
      { kind: 'PAST_MIDNIGHT', plan_date: '2032-05-01', activity_ids: [a.id] },
      {
        kind: 'OVERLAP',
        plan_date: '2032-05-02',
        activity_ids: [a.id, b.id],
        overlap_seconds: 900,
      },
    ]);
  });
  it('reports all nested overlaps, uses the union for LONG_DAY and keeps 12 hours inclusive', async () => {
    const rows = [visit(0, 720), visit(20, 60), visit(30, 40)];
    const result = await fixture(rows).read();
    expect(result.items.map((item) => item.overlap_seconds)).toEqual([2400, 600, 600]);
    const extra = visit(720, 721);
    const extended = await fixture([...rows, extra]).read();
    expect(extended.items.at(-1)).toMatchObject({
      kind: 'LONG_DAY',
      planned_seconds: 721 * 60,
      activity_ids: [...rows, extra].map((row) => row.id),
    });
  });
  it('deduplicates directed legs in one batch, fans results back out and keeps zero gaps', async () => {
    const rows = [visit(0, 10, 1), visit(10, 20, 2), visit(21, 30, 1), visit(30, 40, 2)];
    const { read, query, transferDurations, deadline, controller } = fixture(rows);
    const result = await read();
    expect(query).toHaveBeenCalledTimes(1);
    expect(transferDurations).toHaveBeenCalledTimes(1);
    expect(transferDurations).toHaveBeenCalledWith(
      [
        { from: { latitude: 1, longitude: 108 }, to: { latitude: 2, longitude: 108 } },
        { from: { latitude: 2, longitude: 108 }, to: { latitude: 1, longitude: 108 } },
      ],
      correlation,
      deadline,
      controller.signal,
    );
    expect(result.travel_checked).toBe(true);
    expect(result.items.map((item) => item.gap_seconds)).toEqual([0, 60, 0]);
    expect(result.items.map((item) => item.travel_seconds)).toEqual([120, 120, 120]);
  });
  it('skips identical locations, overlaps and gaps at least 3 hours', async () => {
    const { read, transferDurations } = fixture([
      visit(0, 10, 1),
      visit(10, 20, 1),
      visit(19, 30, 2),
      visit(210, 220, 1),
    ]);
    const result = await read();
    expect(result.items.map((item) => item.kind)).toEqual(['OVERLAP']);
    expect(transferDurations).not.toHaveBeenCalled();
  });
  it('caps work at 40 unique legs and explicitly marks incomplete checks', async () => {
    const { read, transferDurations } = fixture(
      Array.from({ length: 45 }, (_, i) => visit(i, i + 1, i)),
    );
    const result = await read();
    expect(transferDurations.mock.calls[0][0]).toHaveLength(40);
    expect(result.items).toHaveLength(40);
    expect(result.travel_checked).toBe(false);
  });
  it('retains local warnings on missing routes, missing coordinates and Travel failure', async () => {
    const rows = [visit(0, 10), visit(5, 12, 1), visit(12, 20, 2)];
    const { read, transferDurations } = fixture(rows);
    transferDurations.mockResolvedValueOnce([{}]).mockRejectedValueOnce(new Error('Unavailable'));
    for (let i = 0; i < 2; i++) {
      const result = await read();
      expect(result.travel_checked).toBe(false);
      expect(result.items.map((item) => item.kind)).toEqual(['OVERLAP']);
    }
    const missing = fixture([...rows.slice(0, 2), { ...rows[2], latitude: null }]);
    expect((await missing.read()).travel_checked).toBe(false);
    expect(missing.transferDurations).not.toHaveBeenCalled();
  });
  it('rejects oversized snapshots or dense overlap output before any Travel request', async () => {
    for (const count of [20_001, 142]) {
      const { read, transferDurations } = fixture(Array(count).fill(visit(1, 60)));
      await expect(read()).rejects.toMatchObject({ status: 429, code: 'RESOURCE_EXHAUSTED' });
      expect(transferDurations).not.toHaveBeenCalled();
    }
  });
  it('does not start new work after cancellation or an elapsed parent deadline', async () => {
    const { service, controller, query, read, transferDurations } = fixture([
      visit(0, 1, 1),
      visit(1, 2, 2),
    ]);
    await expect(
      service.read(request, correlation, Date.now() - 1, controller.signal),
    ).rejects.toMatchObject({ status: 503 });
    expect(query).not.toHaveBeenCalled();
    const pending = read();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ status: 503 });
    await expect(read()).rejects.toMatchObject({ status: 503 });
    expect(query).toHaveBeenCalledTimes(1);
    expect(transferDurations).not.toHaveBeenCalled();
  });
});
