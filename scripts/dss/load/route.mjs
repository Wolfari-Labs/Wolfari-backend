import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

const require = createRequire(import.meta.url);
const { DSS_ROUTE_POLICY } = require('../../../packages/dss-core/dist');
const { DssRouteAdapter } = require('../../../apps/travel-intelligence-service/dist/dss-route');
const {
  PostgresRouteCache,
} = require('../../../apps/travel-intelligence-service/dist/dss-route-config');

/** A PostgreSQL temporary table shadows only this connection's provider_cache.
 * Its schema and unique indexes match the normal repository's ON CONFLICT path. */
export async function routeTimings(client, endpoint, record) {
  const url = new URL(endpoint);
  assert.ok(
    url.protocol === 'http:' &&
      ['127.0.0.1', '[::1]'].includes(url.hostname) &&
      url.port &&
      url.pathname === '/' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
    'Expected isolated loopback OSRM',
  );
  const baseline = JSON.parse(
    await readFile('docs/implementation/travel-dss/evidence/P1-07-smoke.json', 'utf8'),
  );
  const timings = [];
  const adapter = new DssRouteAdapter(
    {
      DRIVING: {
        url: url.href,
        graphRevision: baseline.graphRevision,
        profileRevision: baseline.profileRevision,
      },
    },
    DSS_ROUTE_POLICY,
    new PostgresRouteCache(client),
    {
      isMock: false,
      fetch: async (input, init) => {
        const start = performance.now();
        const response = await fetch(input, init);
        timings.push(performance.now() - start);
        return response;
      },
    },
  );
  await client.query('BEGIN');
  try {
    await client.query(
      'CREATE TEMP TABLE provider_cache (LIKE public.provider_cache INCLUDING ALL) ON COMMIT DROP',
    );
    assert.equal(
      (
        await client.query(
          "SELECT 'provider_cache'::regclass = 'pg_temp.provider_cache'::regclass AS isolated",
        )
      ).rows[0].isolated,
      true,
    );
    for (const ref of baseline.results) {
      const nodes = ref.visits.map((v) => ({
        latitude: v.latitude,
        longitude: v.longitude,
        quality: 'PROVIDER_REPORTED',
      }));
      for (let i = 0; i < 3; i++) {
        const calls = timings.length,
          start = performance.now();
        const result = await adapter.matrix(nodes, {
          mode: 'DRIVING',
          deadlineMs: Date.now() + DSS_ROUTE_POLICY.routeBudgetMs,
        });
        const elapsed = performance.now() - start;
        assert.deepEqual(
          result.cells.map((row) => row.map((c) => c.durationSeconds)),
          ref.seconds,
        );
        assert.equal(timings.length - calls, i === 0 ? 1 : 0);
        assert.equal(result.evidence.length, 1);
        const [proof] = result.evidence;
        assert.ok(!proof.isMock && !proof.stale && proof.graphRevision === baseline.graphRevision);
        record({
          group: i === 0 ? 'osrm-cold-cache' : 'osrm-warm-cache',
          region: ref.code,
          status: 'success',
          latency_ms: elapsed,
          provider_calls: timings.length - calls,
          provider_headers_ms: i === 0 ? timings.at(-1) : null,
          cache_age_ms: proof.cacheAgeMs,
          result_bytes: Buffer.byteLength(JSON.stringify(result)),
        });
      }
    }
    assert.equal(
      (await client.query('SELECT count(*)::int AS n FROM pg_temp.provider_cache')).rows[0].n,
      baseline.results.length,
    );
  } finally {
    await client.query('ROLLBACK');
  }
  return {
    endpoint: url.href,
    profile: baseline.profileRevision,
    graph: baseline.graphRevision,
    cache: 'Isolated temporary PostgreSQL table on the benchmark connection',
    calls: timings.length,
  };
}
