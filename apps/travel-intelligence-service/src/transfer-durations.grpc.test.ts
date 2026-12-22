import { EventEmitter } from 'node:events';
import { Metadata, status, type ServerUnaryCall } from '@grpc/grpc-js';
import { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import { TravelV1 } from '@wolfari/contracts/grpc';
import { afterEach, expect, it, vi } from 'vitest';
import { TransferDurationsController } from './transfer-durations.grpc';

const from = { latitude: 16.068352, longitude: 108.224283 };
const to = { latitude: 16.061168, longitude: 108.227897 };
const pair = { from, to };
const secret = 'test-only-trip-'.repeat(3);
function fixture(config: Record<string, string> = {}) {
  const metadata = new Metadata();
  metadata.set('x-caller-service', 'Trip');
  metadata.set('x-service-secret', secret);
  const call = Object.assign(new EventEmitter(), {
    cancelled: false,
    getDeadline: () => Date.now() + 1200,
  });
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  const service = new TransferDurationsController(
    new ConfigService({
      TRIP_TRAVEL_SECRET: secret,
      OSRM_URL: 'http://localhost:5001',
      OSRM_DRIVING_GRAPH_REVISION: '',
      OSRM_DRIVING_PROFILE_REVISION: '',
      ...config,
    }),
    db as unknown as DatabaseProvider,
  );
  return {
    metadata,
    call,
    db,
    run: (legs: TravelV1.TransferLeg[] = [pair], mode?: TravelV1.RouteMode) =>
      service.getTransferDurations(
        { legs, mode },
        metadata,
        call as unknown as ServerUnaryCall<unknown, unknown>,
      ),
  };
}
function respond(url: URL) {
  const snaps = (key: string) =>
    url.searchParams
      .get(key)!
      .split(';')
      .map(() => ({ location: [from.longitude, from.latitude], distance: 0 }));
  const sources = snaps('sources'),
    destinations = snaps('destinations');
  const durations = sources.map((_, i) => destinations.map(() => (i === 0 ? 110.7 : 167.8)));
  return Response.json({ code: 'Ok', durations, distances: durations, sources, destinations });
}
afterEach(() => {
  vi.unstubAllGlobals();
});

it('permits only Trip and checks the batch limit before routing', async () => {
  const { run, metadata } = fixture();
  const spy = vi.fn();
  vi.stubGlobal('fetch', spy);
  for (const legs of [[], Array(41).fill(pair)])
    await expect(run(legs)).rejects.toMatchObject({ error: { code: status.INVALID_ARGUMENT } });
  metadata.set('x-caller-service', 'ApiGateway');
  await expect(run()).rejects.toMatchObject({ error: { code: status.PERMISSION_DENIED } });
  expect(spy).not.toHaveBeenCalled();
});

it('deduplicates directed transfers, preserves indices and never caches unversioned routes', async () => {
  const { run, db, call } = fixture();
  const spy = vi.fn(async (url: URL) => respond(url));
  vi.stubGlobal('fetch', spy);
  expect(
    await run([pair, {}, pair, { from: to, to: from }, { from: { ...from, latitude: 0 }, to }]),
  ).toEqual({
    durations: [
      { duration_seconds: 111 },
      {},
      { duration_seconds: 111 },
      { duration_seconds: 168 },
      {},
    ],
    mode: TravelV1.RouteMode.ROUTE_MODE_DRIVING,
  });
  expect(spy).toHaveBeenCalledTimes(1);
  expect(db.query).not.toHaveBeenCalled();
  expect(call.listenerCount('cancelled')).toBe(0);
});

it('uses at most two concurrent tables for 40 distinct legs', async () => {
  let active = 0,
    peak = 0;
  const spy = vi.fn(async (url: URL) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    return respond(url);
  });
  vi.stubGlobal('fetch', spy);
  const { durations } = await fixture().run(
    Array.from({ length: 40 }, (_, i) => ({ from: { ...from, latitude: 16.05 + i / 1000 }, to })),
  );
  expect(durations?.filter((d) => d.duration_seconds)).toHaveLength(40);
  expect(peak).toBe(2);
  expect(spy).toHaveBeenCalledTimes(5);
});

it('uses the shared route cache when both revisions are pinned, ignores cache errors', async () => {
  const spy = vi.fn(async (url: URL) => respond(url));
  vi.stubGlobal('fetch', spy);
  const { db, run } = fixture({
    OSRM_DRIVING_GRAPH_REVISION: 'test-graph',
    OSRM_DRIVING_PROFILE_REVISION: 'test-profile',
  });
  expect((await run()).durations).toEqual([{ duration_seconds: 111 }]);
  expect(db.query).toHaveBeenCalledTimes(2);
  const payload = JSON.parse(db.query.mock.calls[1][1][1]);
  db.query.mockResolvedValueOnce({ rows: [{ payload }] });
  expect((await run()).durations).toEqual([{ duration_seconds: 111 }]);
  expect(spy).toHaveBeenCalledTimes(1);
  db.query.mockRejectedValue(new Error('offline'));
  expect((await run()).durations).toEqual([{ duration_seconds: 111 }]);
  expect(spy).toHaveBeenCalledTimes(2);
});

it('returns no duration on timeout, missing or public router, invalid response or outage', async () => {
  const spy = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ code: 'Ok' }))
    .mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', spy);
  for (const OSRM_URL of [
    '',
    'https://router.project-osrm.org',
    'https://routing.openstreetmap.de/routed-car',
    'bad url',
    'https://router.project-osrm.org./',
  ]) {
    expect((await fixture({ OSRM_URL }).run()).durations).toEqual([{}]);
  }
  const { call, run } = fixture();
  call.getDeadline = () => Date.now() + 20;
  expect((await run()).durations).toEqual([{}]);
  expect(spy).not.toHaveBeenCalled();
  for (let i = 0; i < 2; i++) expect((await fixture().run()).durations).toEqual([{}]);
  expect(spy).toHaveBeenCalledTimes(2);
});

it('does not count fixture routes as checked or split a shared cache by trailing slashes', async () => {
  const spy = vi.fn(async (url: URL) => respond(url));
  vi.stubGlobal('fetch', spy);
  expect((await fixture({ DSS_ROUTE_FIXTURE: 'true' }).run()).durations).toEqual([{}]);
  expect(spy).not.toHaveBeenCalled();
  const revisions = { OSRM_DRIVING_GRAPH_REVISION: 'graph', OSRM_DRIVING_PROFILE_REVISION: 'car' };
  const a = fixture({ ...revisions, OSRM_URL: 'http://localhost:5001/car' });
  const b = fixture({ ...revisions, OSRM_URL: 'http://localhost:5001/car///' });
  await a.run();
  await b.run();
  expect(a.db.query.mock.calls[0][1]).toEqual(b.db.query.mock.calls[0][1]);
});

it('cancels pending requests on gRPC cancellation', async () => {
  const { call, run } = fixture();
  let signal: AbortSignal | undefined;
  vi.stubGlobal('fetch', (_url: URL, options: RequestInit) => {
    signal = options.signal!;
    queueMicrotask(() => call.emit('cancelled'));
    return new Promise(() => {});
  });
  expect((await run()).durations).toEqual([{}]);
  expect(signal?.aborted).toBe(true);
  expect(call.listenerCount('cancelled')).toBe(0);
});

it('routes walking on its own server and never answers it with the car profile', async () => {
  const spy = vi.fn(async (url: URL) => respond(url));
  vi.stubGlobal('fetch', spy);
  const walking = TravelV1.RouteMode.ROUTE_MODE_WALKING;
  for (const OSRM_WALKING_URL of ['', 'http://localhost:5001/', 'http://localhost:5001'])
    expect(await fixture({ OSRM_WALKING_URL }).run([pair], walking)).toEqual({
      durations: [{}],
      mode: walking,
    });
  expect(spy).not.toHaveBeenCalled();
  const { run } = fixture({ OSRM_WALKING_URL: 'http://localhost:5002' });
  expect(await run([pair], walking)).toEqual({
    durations: [{ duration_seconds: 111 }],
    mode: walking,
  });
  expect(spy.mock.calls[0][0].href).toContain('http://localhost:5002/table/v1/foot/');
  await expect(run([pair], 99 as TravelV1.RouteMode)).rejects.toMatchObject({
    error: { code: status.INVALID_ARGUMENT },
  });
});
