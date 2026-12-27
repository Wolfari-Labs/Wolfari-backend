import assert from 'node:assert/strict';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { DssRouteAdapter, type CachedTable, type Profile, type RouteNode } from './dss-route';
import { dssRouteProfiles } from './dss-route-config';

const day = 86400000;
const policy = {
  freshMs: 7 * day,
  maxStaleMs: 30 * day,
  routeBudgetMs: 4000,
  snapLimitMeters: 250,
  maxMatrixNodes: 100,
  maxInspectedOccurrences: 500,
};
const driving = { url: 'http://localhost:5111/', graphRevision: 'graph1', profileRevision: 'car1' };
const a: RouteNode = { latitude: 21, longitude: 105, quality: 'PROVIDER_REPORTED' };
const b: RouteNode = { latitude: 21.01, longitude: 105, quality: 'ENTRANCE', entranceId: 'door-2' };
const request = () => ({ mode: 'DRIVING' as const, deadlineMs: Date.now() + 5000 });
function payload() {
  const waypoints = [
    { location: [105, 21], distance: 250 },
    { location: [105, 21.01], distance: 11 },
  ];
  return {
    code: 'Ok',
    durations: [
      [0, 69],
      [null, 0],
    ] as (number | null)[][],
    distances: [
      [0, 730],
      [null, 0],
    ],
    sources: waypoints,
    destinations: waypoints,
  };
}
function harness(isMock = true) {
  const entries = new Map<string, CachedTable>();
  const send = vi.fn<typeof fetch>(async () => Response.json(payload()));
  const store = {
    get: async (key: string) => entries.get(key),
    put: async (key: string, v: CachedTable) => {
      entries.set(key, v);
    },
  };
  const make = (profile: Profile = driving) =>
    new DssRouteAdapter({ DRIVING: profile }, policy, store, { fetch: send, isMock });
  return { entries, send, adapter: make(), make };
}
afterEach(() => vi.useRealTimers());

describe('DSS OSRM adapter (TEST_FIXTURE)', () => {
  it('preserves reachable legs if OSRM identifies an unsnappable input node', async () => {
    const { adapter, send } = harness();
    send.mockResolvedValueOnce(
      Response.json(
        { code: 'NoSegment', message: 'Could not find a matching segment for coordinate 1' },
        { status: 400 },
      ),
    );
    const result = await adapter.matrix([a, { ...a, longitude: 106 }, b], request());
    expect(result.cells[0][1].reason).toBe('ROUTE_UNAVAILABLE');
    expect(result.cells[0][2].durationSeconds).toBe(69);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('refetches corrupt cached payloads without treating them as stale evidence', async () => {
    const { adapter, send, entries } = harness();
    await adapter.matrix([a, b], request());
    for (const v of entries.values()) v.table.sources = [];
    const result = await adapter.matrix([a, b], request());
    expect(result.cells[0][1].durationSeconds).toBe(69);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('keeps directed and null cells, zero diagonal, and shares compact snap evidence', async () => {
    const { adapter, send } = harness();
    const { cells, evidence } = await adapter.matrix([a, b], request());
    expect(cells.map((row) => row.map((cell) => cell.durationSeconds))).toEqual([
      [0, 69],
      [null, 0],
    ]);
    expect(cells[1][0].reason).toBe('ROUTE_UNAVAILABLE');
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({
      graphRevision: 'graph1',
      mode: 'DRIVING',
      isMock: true,
      stale: false,
    });
    const url = new URL(String(send.mock.calls[0][0]));
    expect(url.searchParams.has('fallback_speed')).toBe(false);
    expect(url.searchParams.get('approaches')).toBe('unrestricted;unrestricted');
    expect(url.pathname).toContain('/table/v1/driving/');
  });
  it('keeps nodes and occurrences with bad quality accountable and refuses distant snaps', async () => {
    const { adapter, send } = harness();
    const bad = payload();
    bad.sources[0] = { location: [105, 21], distance: 250.1 };
    send.mockResolvedValueOnce(Response.json(bad));
    const { cells, evidence } = await adapter.matrix(
      [a, { ...a, quality: 'SUSPECT' }, b, { ...a, latitude: null }],
      request(),
    );
    expect(cells[0][2]).toMatchObject({
      reason: 'SNAP_TOO_FAR',
      durationSeconds: null,
      distanceM: null,
    });
    expect(cells[1][2].reason).toBe('SUSPECT_COORDINATE');
    expect(cells[2][3].reason).toBe('MISSING_COORDINATE');
    expect(evidence[0].sourceSnaps[0].distanceM).toBe(250.1);
  });
  it('preserves duplicate occurrences and exact input/options in cache keys', async () => {
    const { adapter, send } = harness();
    const r = await adapter.matrix([a, b, a], request());
    expect(r.cells.map((row) => row.map((c) => c.durationSeconds))).toEqual([
      [0, 69, 0],
      [null, 0, null],
      [0, 69, 0],
    ]);
    await adapter.matrix([a, b], request());
    expect(send).toHaveBeenCalledTimes(1);
    await adapter.matrix([{ ...a, latitude: 21.00000001 }, b], request());
    await adapter.matrix([{ ...a, approach: 'curb' }, b], request());
    await adapter.matrix([a, { ...b, entranceId: 'door-3' }], request());
    expect(send).toHaveBeenCalledTimes(4);
  });
  it('does not call the driving backend for unsupported modes or silently truncate', async () => {
    const { adapter, send } = harness();
    const { cells } = await adapter.legs([{ from: a, to: b }], { ...request(), mode: 'WALKING' });
    expect(cells[0].reason).toBe('PROVIDER_NOT_CONFIGURED');
    const distinct = Array.from({ length: 101 }, (_, i) => ({ ...a, entranceId: String(i) }));
    await expect(adapter.matrix(distinct, request())).rejects.toThrow('DSS_SCOPE_TOO_LARGE');
    await expect(adapter.matrix(Array(501).fill(a), request())).rejects.toThrow(
      'DSS_SCOPE_TOO_LARGE',
    );
    expect(send).not.toHaveBeenCalled();
  });
  it('checks distinct routing nodes independently of inspected occurrences', async () => {
    const { adapter, send } = harness();
    const occurrences = Array.from({ length: 500 }, (_, i): RouteNode =>
      i < 200 ? a : i < 400 ? b : { ...a, longitude: i / 10, quality: 'SUSPECT' },
    );
    const { cells, evidence } = await adapter.matrix(occurrences, request());
    expect(cells.length).toBe(500);
    expect(cells.every((row) => row.length === 500)).toBe(true);
    expect(cells[199][200].durationSeconds).toBe(69);
    expect(cells[399][0].reason).toBe('ROUTE_UNAVAILABLE');
    expect(cells[499][200].reason).toBe('SUSPECT_COORDINATE');
    expect(evidence[0].sourceSnaps).toHaveLength(2);
    expect(send).toHaveBeenCalledTimes(1);
    const url = new URL(String(send.mock.calls[0][0]));
    expect(url.searchParams.get('sources')).toBe('0;1');
    expect(url.searchParams.get('destinations')).toBe('0;1');
  });
  it('requires distinct configured graph namespaces per mode', () => {
    const entries: Record<string, string> = {
      OSRM_URL: 'http://car:5000',
      OSRM_DRIVING_GRAPH_REVISION: 'c1',
      OSRM_DRIVING_PROFILE_REVISION: 'car-v1',
      OSRM_WALKING_URL: 'http://car:5000/',
      OSRM_WALKING_GRAPH_REVISION: 'f1',
      OSRM_WALKING_PROFILE_REVISION: 'foot-v1',
    };
    const config = { get: <T>(key: string) => entries[key] as T };
    expect(() => dssRouteProfiles(config)).toThrow();
    entries.OSRM_WALKING_URL = 'http://foot:5000';
    expect(dssRouteProfiles(config).WALKING?.url).toBe('http://foot:5000/');
    entries.OSRM_WALKING_GRAPH_REVISION = 'c1';
    expect(() => dssRouteProfiles(config)).toThrow();
    delete entries.OSRM_WALKING_GRAPH_REVISION;
    expect(dssRouteProfiles(config).WALKING).toBeUndefined();
  });
  it('routes with an explicit unpinned revision outside production only', () => {
    const entries: Record<string, string> = { OSRM_URL: 'http://car:5000' };
    const config = { get: <T>(key: string) => entries[key] as T };
    expect(dssRouteProfiles(config)).toEqual({
      DRIVING: {
        url: 'http://car:5000/',
        graphRevision: 'unpinned-driving',
        profileRevision: 'unpinned-driving',
      },
    });
    entries.NODE_ENV = 'production';
    expect(dssRouteProfiles(config)).toEqual({});
  });
  it('uses same-namespace stale evidence through day 30 after outage, preserving original time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { adapter, send, make } = harness(false); // Synthetic test of a production cache entry.
    const start = Date.now();
    const fresh = await adapter.matrix([a, b], request());
    send.mockRejectedValue(Error('offline'));
    vi.setSystemTime(start + 6 * day);
    expect((await adapter.matrix([a, b], request())).evidence[0].stale).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    vi.setSystemTime(start + 30 * day);
    const stale = await adapter.matrix([a, b], request());
    expect(stale.evidence[0]).toMatchObject({
      stale: true,
      fetchedAt: fresh.evidence[0].fetchedAt,
      cacheAgeMs: 30 * day,
    });
    for (const p of [
      { ...driving, graphRevision: 'graph2' },
      { ...driving, profileRevision: 'profile2' },
    ]) {
      expect((await make(p).matrix([a, b], request())).evidence).toEqual([]);
    }
    vi.setSystemTime(start + 30 * day + 1);
    expect((await adapter.matrix([a, b], request())).cells[0][1].reason).toBe(
      'PROVIDER_UNAVAILABLE',
    );
  });
  it('never serves stale mock tables or accepts provider fallback values', async () => {
    const { adapter, send, entries } = harness();
    await adapter.matrix([a, b], request());
    for (const v of entries.values()) v.fetchedAt -= 8 * day;
    send.mockResolvedValue(Response.json({ ...payload(), fallback_speed_cells: [[0, 1]] }));
    expect((await adapter.matrix([a, b], request())).cells[0][1].reason).toBe(
      'PROVIDER_RESPONSE_INVALID',
    );
  });
  it('reports partial legs on cancellation and uses one parent deadline across batches', async () => {
    const { adapter, send } = harness();
    const controller = new AbortController();
    const legs = Array.from({ length: 17 }, (_, i) => ({
      from: a,
      to: { ...b, latitude: 21.1 + i / 100 },
    }));
    const response = () =>
      Response.json({
        code: 'Ok',
        durations: [Array(8).fill(7)],
        distances: [Array(8).fill(10)],
        sources: [{ location: [105, 21], distance: 2 }],
        destinations: Array(8).fill({ location: [105, 21], distance: 1 }),
      });
    send.mockResolvedValueOnce(response()).mockImplementationOnce(async () => {
      controller.abort();
      throw Error('abort');
    });
    const { cells } = await adapter.legs(legs, { ...request(), signal: controller.signal });
    expect(cells.slice(0, 8).every((c) => c.durationSeconds === 7)).toBe(true);
    expect(cells.slice(8).every((c) => c.reason === 'CANCELLED')).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    send.mockImplementation(() => new Promise(() => {}));
    const start = Date.now();
    const expired = await adapter.legs(legs, { mode: 'DRIVING', deadlineMs: start + 40 });
    expect(expired.cells.slice(8).every((c) => c.reason === 'DEADLINE_EXCEEDED')).toBe(true);
    assert(Date.now() - start < 1000, 'parent deadline must bound total acquisition');
    expect(send).toHaveBeenCalledTimes(3);
  });
});
