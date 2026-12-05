// Run using tsx. This diagnostic binds only to an explicitly provided loopback OSRM.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import pg from 'pg';
import { DuckDBInstance } from '@duckdb/node-api';
import {
  DssRouteAdapter,
  type CachedTable,
  type RouteNode,
} from '../../../../apps/travel-intelligence-service/src/dss-route';
import {
  dssRouteProfiles,
  PostgresRouteCache,
} from '../../../../apps/travel-intelligence-service/src/dss-route-config';

const [raw, base, graphRevision, profileRevision, policyPath, isolatedEnv] = process.argv.slice(2);
assert(
  raw && base && graphRevision && profileRevision,
  'Pass parquet, loopback URL, graph hash and profile revision',
);
assert.equal(new URL(base).hostname, '127.0.0.1');
const manifest = JSON.parse(await readFile(raw.replace(/\.parquet$/, '.manifest.json'), 'utf8'));
const digest = createHash('sha256');
for await (const chunk of createReadStream(raw)) digest.update(chunk);
assert.equal(digest.digest('hex'), manifest.sha256);
const db = await DuckDBInstance.create(':memory:');
const conn = await db.connect();
const env: Record<string, string> = {
  OSRM_URL: base,
  OSRM_DRIVING_GRAPH_REVISION: graphRevision,
  OSRM_DRIVING_PROFILE_REVISION: profileRevision,
};
const profiles = dssRouteProfiles({ get: <T,>(key: string) => env[key] as T });
const cache = new Map<string, CachedTable>();
let pool: pg.Pool | undefined;
if (isolatedEnv) {
  const dbUrl = parseEnv(await readFile(isolatedEnv, 'utf8')).TRAVEL_DATABASE_URL;
  const target = new URL(dbUrl);
  assert(target.hostname === '127.0.0.1' && target.pathname === '/travel_db');
  pool = new pg.Pool({
    connectionString: dbUrl,
    max: 1,
    statement_timeout: 1000,
    connectionTimeoutMillis: 1000,
  });
}
let tableCalls = 0;
const core = policyPath
  ? pathToFileURL(resolve(policyPath))
  : new URL('../../../../packages/dss-core/src/index.ts', import.meta.url);
const { DSS_ROUTE_POLICY } = await import(core.href);
assert(DSS_ROUTE_POLICY, 'Missing frozen route policy');
const adapter = new DssRouteAdapter(
  profiles,
  DSS_ROUTE_POLICY,
  pool
    ? new PostgresRouteCache(pool)
    : {
        get: async (k) => cache.get(k),
        put: async (k, v) => {
          cache.set(k, v);
        },
      },
  {
    isMock: false,
    fetch: async (...args) => {
      tableCalls++;
      return fetch(...args);
    },
  },
);
const data = resolve(raw).replaceAll('\\', '/').replaceAll("'", "''");
const cityCentres = [
  ['01', 21.0288, 105.851],
  ['22', 20.951, 107.076],
  ['31', 20.857, 106.683],
  ['46', 16.464, 107.589],
  ['48', 16.068, 108.218],
  ['79', 10.775, 106.7],
] as const;
const results = [];
try {
  for (const [code, lat, lon] of cityCentres) {
    const visits: { id: string; latitude: number; longitude: number }[] = [];
    for (const offset of [0, 0.008]) {
      // Tiny deterministic offset picks a second actual place within the same urban centre.
      const apart = visits.length
        ? `AND pow(bbox.ymin-${Number(visits[0].latitude)},2)+pow(bbox.xmin-${Number(visits[0].longitude)},2)>0.000016`
        : '';
      const candidates = (
        await conn.runAndReadAll(`SELECT id, hex(st_aswkb(geometry)) AS wkb FROM '${data}'
        WHERE names."primary" IS NOT NULL
        AND abs(bbox.ymin-${lat})<0.015 AND abs(bbox.xmin-${lon + offset})<0.015
        ${apart} ORDER BY pow(bbox.ymin-${lat},2)+pow(bbox.xmin-${lon + offset},2), id LIMIT 1`)
      ).getRowObjects();
      assert.equal(candidates.length, 1, code);
      const point = Buffer.from(String(candidates[0].wkb), 'hex');
      assert.equal(point.length, 21);
      assert.equal(point[0], 1);
      assert.equal(point.readUInt32LE(1), 1);
      visits.push({
        id: String(candidates[0].id),
        longitude: point.readDoubleLE(5),
        latitude: point.readDoubleLE(13),
      });
    }
    assert.notEqual(visits[0].id, visits[1].id);
    const nodes: RouteNode[] = visits.map((v) => ({
      latitude: Number(v.latitude),
      longitude: Number(v.longitude),
      quality: 'PROVIDER_REPORTED',
    }));
    const request = () => ({ mode: 'DRIVING' as const, deadlineMs: Date.now() + 8000 });
    const matrix = await adapter.matrix(nodes, request());
    const legs = await adapter.legs([{ from: nodes[0], to: nodes[1] }], request());
    const beforeRepeat = tableCalls;
    const repeat = await adapter.matrix(nodes, request());
    assert.equal(tableCalls, beforeRepeat, 'immediate repeat must hit the cache');
    assert.deepEqual(repeat.cells, matrix.cells);
    assert.equal(matrix.evidence.length, 1);
    assert.equal(matrix.evidence[0].isMock, false);
    assert.equal(matrix.evidence[0].stale, false);
    assert.equal(matrix.cells[0][0].durationSeconds, 0);
    assert.equal(matrix.cells[1][1].durationSeconds, 0);
    assert.ok((matrix.cells[0][1].durationSeconds ?? 0) > 0);
    assert.ok((matrix.cells[1][0].durationSeconds ?? 0) > 0);
    assert.equal(legs.cells[0].durationSeconds, matrix.cells[0][1].durationSeconds);
    assert.equal(legs.cells[0].distanceM, matrix.cells[0][1].distanceM);
    // The path profile selector alone cannot verify a car build. The graph itself supplies step modes.
    const u = new URL(
      'route/v1/driving/' + nodes.map((n) => n.longitude + ',' + n.latitude).join(';'),
      base,
    );
    u.searchParams.set('steps', 'true');
    u.searchParams.set('overview', 'false');
    const route = await (await fetch(u, { signal: AbortSignal.timeout(4000) })).json();
    assert.equal(route.code, 'Ok');
    const modes = [
      ...new Set(route.routes[0].legs[0].steps.map((step: { mode: string }) => step.mode)),
    ];
    assert.deepEqual(modes, ['driving']);
    results.push({
      code,
      visits,
      modes,
      seconds: matrix.cells.map((row) => row.map((c) => c.durationSeconds)),
      metres: matrix.cells.map((row) => row.map((c) => c.distanceM)),
      sourceSnaps: matrix.evidence[0].sourceSnaps,
      destinationSnaps: matrix.evidence[0].destinationSnaps,
      fetchedAt: matrix.evidence[0].fetchedAt,
    });
  }
} finally {
  conn.closeSync();
  db.closeSync();
  await pool?.end();
}
console.log(
  JSON.stringify(
    {
      sourceRelease: manifest.release,
      rawSha256: manifest.sha256,
      graphRevision,
      profileRevision,
      cache: pool ? 'isolated PostgreSQL provider_cache' : 'ephemeral process map',
      tableCalls,
      source: 'OSRM_SELF_HOST',
      sampleUse: 'Six-city live provider smoke only',
      results,
    },
    null,
    2,
  ),
);
