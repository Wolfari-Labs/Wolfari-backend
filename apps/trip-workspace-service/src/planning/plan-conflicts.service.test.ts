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
    expect(await read()).toEqual({
      plan_version: 12,
      travel_checked: true,
      items: [],
      travel_coverage: {
        travel_mode: 'DRIVING',
        total_legs: 0,
        checked_legs: 0,
        unchecked_legs: 0,
        unchecked: [],
      },
    });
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
      'DRIVING',
    );
    expect(result.travel_coverage).toMatchObject({ total_legs: 3, checked_legs: 3 });
    expect(result.travel_checked).toBe(true);
    expect(result.items.map((item) => item.gap_seconds)).toEqual([0, 60, 0]);
    expect(result.items.map((item) => item.travel_seconds)).toEqual([120, 120, 120]);
  });
  it('needs no transfer at one place or inside an overlap', async () => {
    const { read, transferDurations } = fixture([
      visit(0, 10, 1),
      visit(10, 20, 1),
      visit(19, 30, 2),
    ]);
    const result = await read();
    expect(result.items.map((item) => item.kind)).toEqual(['OVERLAP']);
    expect(result.travel_coverage.total_legs).toBe(0);
    expect(transferDurations).not.toHaveBeenCalled();
  });
  it('leaves from the visit that ends last, not from a short stop inside it', async () => {
    const long = visit(0, 480, 1),
      inside = visit(60, 120, 2),
      next = visit(481, 540, 3);
    const { items, travel_coverage } = await fixture([long, inside, next]).read();
    expect(travel_coverage.total_legs).toBe(1);
    expect(items.find((item) => item.kind === 'TIGHT_TRANSFER')).toMatchObject({
      activity_ids: [long.id, next.id],
      gap_seconds: 60,
    });
  });
  it.each([179, 180, 195, 240])(
    'flags a five-hour drive between stops %i minutes apart',
    async (gap) => {
      const rows = [visit(0, 30, 1), visit(30 + gap, 60 + gap, 5)];
      const { read, transferDurations } = fixture(rows);
      transferDurations.mockResolvedValue([{ duration_seconds: 5 * 3600 }]);
      const result = await read();
      expect(result.items).toEqual([
        {
          kind: 'TIGHT_TRANSFER',
          plan_date: '2032-05-01',
          activity_ids: rows.map((row) => row.id),
          gap_seconds: gap * 60,
          travel_seconds: 18_000,
        },
      ]);
      expect(result.travel_checked).toBe(true);
    },
  );
  it('detects Hà Nội to TP.HCM with four free hours, even past the leg limit', async () => {
    const hanoi = { latitude: 21.0285, longitude: 105.8542 };
    const saigon = { latitude: 10.7769, longitude: 106.7009 };
    // 60 short hops of about 1 km with a minute between them, then the long leg.
    const rows = Array.from({ length: 61 }, (_, i) => ({
      ...visit(i * 2, i * 2 + 1, i),
      latitude: 21.0285,
      longitude: 105.8542 - (60 - i) / 100,
    }));
    const last = { ...visit(121 + 240, 400, 99), ...saigon };
    const { read, transferDurations } = fixture([...rows, last]);
    transferDurations.mockImplementation(async (legs) =>
      legs.map((leg) => ({ duration_seconds: leg.to!.latitude === saigon.latitude ? 80_000 : 30 })),
    );
    const result = await read();
    const legs = transferDurations.mock.calls[0][0];
    expect(legs).toHaveLength(40);
    expect(legs[0]).toEqual({ from: hanoi, to: saigon });
    expect(result.items).toEqual([
      expect.objectContaining({
        kind: 'TIGHT_TRANSFER',
        activity_ids: [rows[60].id, last.id],
        gap_seconds: 4 * 3600,
        travel_seconds: 80_000,
      }),
    ]);
    expect(result.travel_checked).toBe(false);
    expect(result.travel_coverage).toMatchObject({
      total_legs: 61,
      checked_legs: 40,
      unchecked_legs: 21,
    });
    expect(new Set(result.travel_coverage.unchecked!.map((leg) => leg.reason))).toEqual(
      new Set(['LEG_LIMIT']),
    );
  });
  it('explains every unchecked leg and never reports it as checked', async () => {
    const a = visit(0, 10, 1),
      b = visit(25, 30),
      c = visit(40, 50, 2),
      d = { ...visit(60, 70, 3), latitude: null },
      e = visit(80, 90, 4),
      f = visit(100, 110, 5);
    const { read, transferDurations } = fixture([a, b, c, d, e, f]);
    transferDurations.mockResolvedValue([{}]);
    const result = await read();
    expect(result.items).toEqual([]);
    expect(result.travel_checked).toBe(false);
    expect(result.travel_coverage).toMatchObject({
      total_legs: 5,
      checked_legs: 0,
      unchecked_legs: 5,
    });
    expect(
      result.travel_coverage.unchecked!.map((leg) => [leg.from_activity_id, leg.reason]),
    ).toEqual([
      [a.id, 'MISSING_LOCATION'],
      [b.id, 'MISSING_LOCATION'],
      [c.id, 'MISSING_COORDINATES'],
      [d.id, 'MISSING_COORDINATES'],
      [e.id, 'ROUTE_UNAVAILABLE'],
    ]);
    expect(result.travel_coverage.unchecked![0]).toEqual({
      from_activity_id: a.id,
      to_activity_id: b.id,
      plan_date: '2032-05-01',
      gap_seconds: 900,
      reason: 'MISSING_LOCATION',
    });
  });
  it('separates long gaps from tight ones over the limit and caps the list', async () => {
    // One hop a day at the same distance: the last ones have the lowest required speed.
    const rows = Array.from({ length: 101 }, (_, i) => visit(i * (300 + i), i * (300 + i) + 1, i));
    const result = await fixture(rows).read();
    expect(result.travel_coverage).toMatchObject({ checked_legs: 40, unchecked_legs: 60 });
    expect(result.travel_coverage.unchecked).toHaveLength(50);
    expect(result.travel_coverage.unchecked!.every((leg) => leg.reason === 'LONG_GAP')).toBe(true);
  });
  it('checks with the requested mode and rejects one no provider supports', async () => {
    const { service, transferDurations, deadline, controller, query } = fixture([
      visit(0, 10, 1),
      visit(20, 30, 2),
    ]);
    const read = (travel_mode: string) =>
      service.read({ ...request, travel_mode }, correlation, deadline, controller.signal);
    expect((await read('WALKING')).travel_coverage.travel_mode).toBe('WALKING');
    expect(transferDurations.mock.calls[0][4]).toBe('WALKING');
    query.mockClear();
    for (const mode of ['MOTORBIKE', 'driving', 'toString'])
      await expect(read(mode)).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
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
