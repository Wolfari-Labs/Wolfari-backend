import { createHash } from 'node:crypto';

export type RouteMode = 'DRIVING' | 'WALKING' | 'CYCLING';
export type RouteNode = {
  latitude: number | null;
  longitude: number | null;
  quality: 'PROVIDER_REPORTED' | 'ENTRANCE' | 'SUSPECT' | 'INVALID';
  entranceId?: string;
  approach?: 'curb' | 'unrestricted';
};
export type RoutePolicy = {
  routeBudgetMs: number;
  snapLimitMeters: number;
  freshMs: number;
  maxStaleMs: number;
  maxMatrixNodes: number;
  maxInspectedOccurrences: number;
};
export type Profile = { url: string; profileRevision: string; graphRevision: string };
export type RouteRequest = { mode: RouteMode; deadlineMs: number; signal?: AbortSignal };
export type Leg = { from: RouteNode; to: RouteNode };
type Snap = { coordinate: [number, number]; distanceM: number };
type Table = {
  durations: (number | null)[][];
  distances: (number | null)[][];
  sources: Snap[];
  destinations: Snap[];
};
export type CachedTable = { table: Table; fetchedAt: number; isMock: boolean };
export interface RouteCache {
  get(key: string): Promise<CachedTable | undefined>;
  put(key: string, value: CachedTable, expiresAt: number): Promise<void>;
}
type Reason =
  | 'ROUTE_UNAVAILABLE'
  | 'SNAP_TOO_FAR'
  | 'MISSING_COORDINATE'
  | 'SUSPECT_COORDINATE'
  | 'PROVIDER_NOT_CONFIGURED'
  | 'PROVIDER_RESPONSE_INVALID'
  | 'PROVIDER_UNAVAILABLE'
  | 'DEADLINE_EXCEEDED'
  | 'CANCELLED';
export type Cell = {
  durationSeconds: number | null;
  distanceM: number | null;
  reason?: Reason;
  evidenceIndex: number | null;
  sourceIndex?: number;
  destinationIndex?: number;
};
export type TableEvidence = {
  provider: 'OSRM';
  model: 'PROFILE_ESTIMATE';
  mode: RouteMode;
  graphRevision: string;
  profileRevision: string;
  fetchedAt: number;
  cacheAgeMs: number;
  stale: boolean;
  isMock: boolean;
  attribution: string;
  sourceSnaps: Snap[];
  destinationSnaps: Snap[];
  key: string;
};

const profilePath: Record<RouteMode, string> = {
  DRIVING: 'driving',
  WALKING: 'foot',
  CYCLING: 'bike',
};
const unavailable = (reason: Reason): Cell => ({
  durationSeconds: null,
  distanceM: null,
  reason,
  evidenceIndex: null,
});
const nodeKey = (n: RouteNode) =>
  JSON.stringify([
    n.longitude,
    n.latitude,
    n.quality,
    n.entranceId ?? null,
    n.approach ?? 'unrestricted',
  ]);
function nodeIssue(n: RouteNode): Reason | undefined {
  if (n.quality === 'SUSPECT') return 'SUSPECT_COORDINATE';
  if (
    n.quality === 'INVALID' ||
    n.latitude === null ||
    n.longitude === null ||
    !Number.isFinite(n.latitude) ||
    Math.abs(n.latitude) > 90 ||
    !Number.isFinite(n.longitude) ||
    Math.abs(n.longitude) > 180
  )
    return 'MISSING_COORDINATE';
}
function numeric(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
function numbers(raw: unknown, height: number, width: number): (number | null)[][] {
  if (
    !Array.isArray(raw) ||
    raw.length !== height ||
    !raw.every(
      (row) =>
        Array.isArray(row) && row.length === width && row.every((v) => v === null || numeric(v)),
    )
  ) {
    throw Error('PROVIDER_RESPONSE_INVALID');
  }
  return raw;
}
function snaps(raw: unknown, count: number): Snap[] {
  if (!Array.isArray(raw) || raw.length !== count) throw Error('PROVIDER_RESPONSE_INVALID');
  return raw.map((s) => {
    if (
      !s ||
      !numeric(s.distance) ||
      !Array.isArray(s.location) ||
      s.location.length !== 2 ||
      !s.location.every(Number.isFinite) ||
      Math.abs(s.location[0]) > 180 ||
      Math.abs(s.location[1]) > 90
    ) {
      throw Error('PROVIDER_RESPONSE_INVALID');
    }
    return { coordinate: [s.location[0], s.location[1]], distanceM: s.distance };
  });
}
function usableCache(entry: CachedTable, rows: number, cols: number) {
  try {
    numbers(entry.table.durations, rows, cols);
    numbers(entry.table.distances, rows, cols);
    for (const [points, count] of [
      [entry.table.sources, rows],
      [entry.table.destinations, cols],
    ] as const) {
      if (
        !Array.isArray(points) ||
        points.length !== count ||
        !points.every(
          (s) =>
            s &&
            numeric(s.distanceM) &&
            Array.isArray(s.coordinate) &&
            s.coordinate.length === 2 &&
            s.coordinate.every(Number.isFinite) &&
            Math.abs(s.coordinate[0]) <= 180 &&
            Math.abs(s.coordinate[1]) <= 90,
        )
      )
        return false;
    }
    return numeric(entry.fetchedAt);
  } catch {
    return false;
  }
}

// The deadline also bounds cache IO. A slow cache promise must not hold the request open.
function bounded<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    task.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

export class DssRouteAdapter {
  constructor(
    private readonly profiles: Partial<Record<RouteMode, Profile>>,
    private readonly policy: RoutePolicy,
    private readonly cache: RouteCache,
    private readonly transport: { fetch: typeof fetch; isMock: boolean } = { fetch, isMock: false },
  ) {}

  private async table(
    legs: Leg[],
    request: RouteRequest,
    signal: AbortSignal,
    evidence: TableEvidence[],
  ): Promise<Cell[]> {
    const profile = this.profiles[request.mode];
    const outcome = legs.map((leg) =>
      unavailable(nodeIssue(leg.from) ?? nodeIssue(leg.to) ?? 'ROUTE_UNAVAILABLE'),
    );
    if (!profile) return legs.map(() => unavailable('PROVIDER_NOT_CONFIGURED'));
    const nodes = new Map<string, RouteNode>();
    const sources = new Map<string, number>();
    const destinations = new Map<string, number>();
    for (const { from, to } of legs) {
      if (nodeIssue(from) || nodeIssue(to)) continue;
      const a = nodeKey(from),
        b = nodeKey(to);
      nodes.set(a, from).set(b, to);
      if (!sources.has(a)) sources.set(a, sources.size);
      if (!destinations.has(b)) destinations.set(b, destinations.size);
    }
    if (!nodes.size) return outcome;
    const keys = [...nodes.keys()];
    const sourceIndices = [...sources.keys()].map((k) => keys.indexOf(k));
    const destinationIndices = [...destinations.keys()].map((k) => keys.indexOf(k));
    const key = createHash('sha256')
      .update(
        JSON.stringify([
          'dss-table-v1',
          request.mode,
          profile.url,
          profile.graphRevision,
          profile.profileRevision,
          this.transport.isMock,
          keys,
          sourceIndices,
          destinationIndices,
        ]),
      )
      .digest('hex');
    let cached: CachedTable | undefined;
    let stale = false;
    let reason: Reason = 'PROVIDER_UNAVAILABLE';
    try {
      signal.throwIfAborted();
      cached = await bounded(
        this.cache.get(key).catch(() => undefined),
        signal,
      );
      const now = Date.now();
      if (
        cached &&
        (!usableCache(cached, sources.size, destinations.size) ||
          cached.isMock !== this.transport.isMock ||
          cached.fetchedAt > now ||
          now - cached.fetchedAt > this.policy.maxStaleMs)
      )
        cached = undefined;
      if (!cached || now - cached.fetchedAt >= this.policy.freshMs) {
        const points = [...nodes.values()];
        // OSRM requires at least two coordinates even for a repeated routing node.
        if (points.length === 1) points.push(points[0]);
        const url = new URL(
          'table/v1/' +
            profilePath[request.mode] +
            '/' +
            points.map((n) => n.longitude + ',' + n.latitude).join(';'),
          profile.url.replace(/\/?$/, '/'),
        );
        url.searchParams.set('sources', sourceIndices.join(';'));
        url.searchParams.set('destinations', destinationIndices.join(';'));
        url.searchParams.set('annotations', 'duration,distance');
        url.searchParams.set(
          'approaches',
          points.map((n) => n.approach ?? 'unrestricted').join(';'),
        );
        url.searchParams.set('generate_hints', 'false');
        const response = await bounded(
          this.transport.fetch(url, { signal, redirect: 'error' }),
          signal,
        );
        if (!response.ok && response.status !== 400) throw Error('PROVIDER_UNAVAILABLE');
        const raw = (await bounded(response.json(), signal)) as Record<string, unknown>;
        if (raw?.code === 'NoSegment' && typeof raw.message === 'string') {
          // The OSRM diagnostic uses a zero-based index into the original coordinate list.
          const match = /^Could not find a matching segment for coordinate (\d+)\b/.exec(
            raw.message,
          );
          const failedNode = match && keys[Number(match[1])];
          if (failedNode) {
            const kept: number[] = [];
            legs.forEach(({ from, to }, i) => {
              if (nodeKey(from) !== failedNode && nodeKey(to) !== failedNode) kept.push(i);
            });
            if (kept.length > 0 && kept.length < legs.length) {
              const remaining = await this.table(
                kept.map((i) => legs[i]),
                request,
                signal,
                evidence,
              );
              kept.forEach((original, i) => {
                outcome[original] = remaining[i];
              });
              return outcome;
            }
          }
        }
        if (raw?.code === 'NoTable' || raw?.code === 'NoSegment') {
          cached = undefined;
          throw Error('ROUTE_UNAVAILABLE');
        }
        if (raw?.code !== 'Ok' || !response.ok || raw.fallback_speed_cells !== undefined) {
          throw Error('PROVIDER_RESPONSE_INVALID');
        }
        const table: Table = {
          durations: numbers(raw.durations, sources.size, destinations.size),
          distances: numbers(raw.distances, sources.size, destinations.size),
          sources: snaps(raw.sources, sources.size),
          destinations: snaps(raw.destinations, destinations.size),
        };
        signal.throwIfAborted();
        const fetchedAt = Date.now();
        cached = { table, fetchedAt, isMock: this.transport.isMock };
        await bounded(
          this.cache.put(key, cached, fetchedAt + this.policy.freshMs).catch(() => {}),
          signal,
        );
      }
    } catch (err) {
      reason = signal.aborted
        ? request.signal?.aborted
          ? 'CANCELLED'
          : 'DEADLINE_EXCEEDED'
        : err instanceof Error && err.message === 'ROUTE_UNAVAILABLE'
          ? 'ROUTE_UNAVAILABLE'
          : err instanceof Error && err.message === 'PROVIDER_RESPONSE_INVALID'
            ? 'PROVIDER_RESPONSE_INVALID'
            : 'PROVIDER_UNAVAILABLE';
      // Cancellation is final. An outage may use only a real result from this exact namespace.
      if (
        !cached ||
        cached.isMock ||
        signal.aborted ||
        Date.now() - cached.fetchedAt > this.policy.maxStaleMs
      ) {
        cached = undefined;
      } else stale = true;
    }
    let evidenceIndex: number | null = null;
    if (cached) {
      evidenceIndex = evidence.length;
      evidence.push({
        provider: 'OSRM',
        model: 'PROFILE_ESTIMATE',
        mode: request.mode,
        graphRevision: profile.graphRevision,
        profileRevision: profile.profileRevision,
        fetchedAt: cached.fetchedAt,
        cacheAgeMs: Date.now() - cached.fetchedAt,
        stale,
        isMock: cached.isMock,
        attribution: '© OpenStreetMap contributors (ODbL)',
        sourceSnaps: cached.table.sources,
        destinationSnaps: cached.table.destinations,
        key,
      });
    }
    return legs.map(({ from, to }, i) => {
      if (nodeIssue(from) || nodeIssue(to)) return outcome[i];
      if (!cached) return unavailable(reason);
      const a = sources.get(nodeKey(from))!,
        b = destinations.get(nodeKey(to))!;
      const { table } = cached;
      const refs = { evidenceIndex, sourceIndex: a, destinationIndex: b };
      if (
        Math.max(table.sources[a].distanceM, table.destinations[b].distanceM) >
        this.policy.snapLimitMeters
      )
        return { ...unavailable('SNAP_TOO_FAR'), ...refs };
      if (table.durations[a][b] === null) return { ...unavailable('ROUTE_UNAVAILABLE'), ...refs };
      return { durationSeconds: table.durations[a][b], distanceM: table.distances[a][b], ...refs };
    });
  }

  private signal(request: RouteRequest) {
    if (!Number.isFinite(request.deadlineMs)) throw Error('Invalid parent deadline');
    const remaining = Math.min(
      this.policy.routeBudgetMs,
      Math.floor(request.deadlineMs - Date.now()),
    );
    const budget =
      remaining <= 0
        ? AbortSignal.abort(Error('DEADLINE_EXCEEDED'))
        : AbortSignal.timeout(remaining);
    return request.signal ? AbortSignal.any([request.signal, budget]) : budget;
  }

  async matrix(nodes: RouteNode[], request: RouteRequest) {
    if (nodes.length > this.policy.maxInspectedOccurrences) throw Error('DSS_SCOPE_TOO_LARGE');
    const unique: RouteNode[] = [];
    const indexes = new Map<string, number>();
    let routingNodeCount = 0;
    const occurrenceIndexes = nodes.map((node) => {
      // Unroutable occurrences share their failure reason and consume no provider node.
      const issue = nodeIssue(node);
      const key = issue ?? nodeKey(node);
      const known = indexes.get(key);
      if (known !== undefined) return known;
      if (!issue && ++routingNodeCount > this.policy.maxMatrixNodes)
        throw Error('DSS_SCOPE_TOO_LARGE');
      const index = unique.length;
      indexes.set(key, index);
      unique.push(node);
      return index;
    });
    const signal = this.signal(request);
    const evidence: TableEvidence[] = [];
    const flat = await this.table(
      unique.flatMap((from) => unique.map((to) => ({ from, to }))),
      request,
      signal,
      evidence,
    );
    return {
      cells: occurrenceIndexes.map((from) =>
        occurrenceIndexes.map((to) => flat[from * unique.length + to]),
      ),
      evidence,
    };
  }

  async legs(legs: Leg[], request: RouteRequest) {
    const signal = this.signal(request);
    const cells: Cell[] = [];
    const evidence: TableEvidence[] = [];
    // Small rectangular tables bound overfetch for disjoint edges in a 500-activity validation.
    for (let i = 0; i < legs.length; i += 8) {
      cells.push(...(await this.table(legs.slice(i, i + 8), request, signal, evidence)));
    }
    return { cells, evidence };
  }
}
