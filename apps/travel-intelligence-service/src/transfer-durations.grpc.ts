import { Controller } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GrpcMethod, RpcException } from '@nestjs/microservices';
import { status, type Metadata, type ServerUnaryCall } from '@grpc/grpc-js';
import { DatabaseProvider } from '@wolfari/database';
import { DSS_ROUTE_POLICY } from '@wolfari/dss-core';
import type { TravelV1 } from '@wolfari/contracts/grpc';
import { DssRouteAdapter, type Leg, type RouteCache, type RouteNode } from './dss-route';
import { PostgresRouteCache } from './dss-route-config';
import { assertCaller } from './gateway-caller';
import { PUBLIC_OSRM, VIETNAM_BBOX } from './route.service';

const MAX_LEGS = 40;
const TABLE_SIZE = 8;
const MAX_PARALLEL = 2;
// Without a pinned graph/profile a cache hit could refer to a different extract.
const noCache: RouteCache = { get: async () => undefined, put: async () => {} };

function point(value: TravelV1.TransferLeg['from']): RouteNode | undefined {
  const lat = value?.latitude,
    lon = value?.longitude;
  if (
    typeof lat !== 'number' ||
    typeof lon !== 'number' ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < VIETNAM_BBOX.minLat ||
    lat > VIETNAM_BBOX.maxLat ||
    lon < VIETNAM_BBOX.minLon ||
    lon > VIETNAM_BBOX.maxLon
  )
    return;
  return { latitude: lat, longitude: lon, quality: 'PROVIDER_REPORTED' };
}

function driving(config: ConfigService, db: DatabaseProvider) {
  const base = config.get<string>('OSRM_URL')?.trim();
  // Background checks never send a trip to a public demo router.
  if (!base || !URL.canParse(base) || config.get<string>('DSS_ROUTE_FIXTURE') === 'true') return;
  const url = new URL(base);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    Object.values(PUBLIC_OSRM).some((p) => new URL(p).hostname === url.hostname.replace(/\.+$/, ''))
  )
    return;
  url.pathname = url.pathname.replace(/\/+$/, '') + '/';
  const graphRevision = config.get<string>('OSRM_DRIVING_GRAPH_REVISION')?.trim() ?? '';
  const profileRevision = config.get<string>('OSRM_DRIVING_PROFILE_REVISION')?.trim() ?? '';
  return new DssRouteAdapter(
    { DRIVING: { url: url.href, graphRevision, profileRevision } },
    { ...DSS_ROUTE_POLICY, maxStaleMs: DSS_ROUTE_POLICY.freshMs },
    graphRevision && profileRevision ? new PostgresRouteCache(db) : noCache,
    { fetch, isMock: false },
  );
}

@Controller()
export class TransferDurationsController {
  constructor(
    private readonly config: ConfigService,
    private readonly database: DatabaseProvider,
  ) {}

  @GrpcMethod('TravelService', 'GetTransferDurations')
  async getTransferDurations(
    input: TravelV1.GetTransferDurationsRequest,
    metadata: Metadata,
    call: ServerUnaryCall<unknown, unknown>,
  ): Promise<TravelV1.GetTransferDurationsResponse> {
    assertCaller(this.config, metadata, ['Trip']);
    const legs = input.legs;
    if (!Array.isArray(legs) || !legs.length || legs.length > MAX_LEGS) {
      throw new RpcException({
        code: status.INVALID_ARGUMENT,
        message: 'Expected 1 to 40 transfers',
      });
    }
    const durations: TravelV1.TransferDuration[] = legs.map(() => ({}));
    const router = driving(this.config, this.database);
    if (!router || call.cancelled) return { durations };
    const unique = new Map<string, { leg: Leg; indices: number[] }>();
    legs.forEach((leg, i) => {
      const from = point(leg?.from),
        to = point(leg?.to);
      if (!from || !to) return;
      const key = JSON.stringify([from.latitude, from.longitude, to.latitude, to.longitude]);
      const entry = unique.get(key);
      if (entry) entry.indices.push(i);
      else unique.set(key, { leg: { from, to }, indices: [i] });
    });
    const pairs = [...unique.values()];
    const abort = new AbortController();
    const cancel = () => abort.abort();
    call.once('cancelled', cancel);
    // The Trip caller has a 1200 ms deadline. Leave room for the gRPC reply.
    const deadlineMs = Math.min(Number(call.getDeadline()), Date.now() + 1200) - 50;
    let next = 0;
    async function consume(adapter: DssRouteAdapter) {
      while (next < pairs.length && !abort.signal.aborted && Date.now() < deadlineMs) {
        const batch = pairs.slice(next, next + TABLE_SIZE);
        next += TABLE_SIZE;
        const { cells, evidence } = await adapter.legs(
          batch.map((p) => p.leg),
          {
            mode: 'DRIVING',
            deadlineMs,
            signal: abort.signal,
          },
        );
        cells.forEach((cell, i) => {
          const seconds = cell.durationSeconds;
          const source = cell.evidenceIndex === null ? undefined : evidence[cell.evidenceIndex];
          if (
            seconds === null ||
            !Number.isFinite(seconds) ||
            seconds < 0 ||
            seconds > 2147483647 ||
            !source ||
            source.stale ||
            source.isMock
          )
            return;
          for (const index of batch[i].indices)
            durations[index] = { duration_seconds: Math.round(seconds) };
        });
      }
    }
    try {
      await Promise.all(Array.from({ length: MAX_PARALLEL }, () => consume(router)));
      return { durations };
    } finally {
      call.off('cancelled', cancel);
    }
  }
}
