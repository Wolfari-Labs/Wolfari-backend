import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { connectTravel, travelUrl } from '../../poi/poi-db.mjs';
import { routeTimings } from './route.mjs';

const require = createRequire(import.meta.url);
const { searchCatalog } = require('../../../apps/travel-intelligence-service/dist/poi-catalog');
const { DSS_SCOPE } = require('../../../packages/dss-core/dist');
const manifestPath = 'docs/implementation/travel-dss/evidence/P1-DATA-MANIFEST.json';

export async function catalogSuite(record, options) {
  if (!options.env || !options.snapshot) throw Error('Catalog requires --env and --snapshot');
  const target = new URL(await travelUrl(options.env));
  if (
    !['postgres:', 'postgresql:'].includes(target.protocol) ||
    !['127.0.0.1', '[::1]'].includes(target.hostname) ||
    !target.port ||
    !/^\/(?:travel_db|dss_p3_[a-z0-9_]+)$/.test(target.pathname) ||
    target.search ||
    target.hash
  )
    throw Error('Expected an explicit loopback DSS test PostgreSQL URL');
  const pinned = JSON.parse(await readFile(manifestPath, 'utf8'));
  const client = await connectTravel(target.href, { statementTimeout: '30s' });
  const active = async () =>
    (await client.query('SELECT id, version, manifest FROM poi_snapshots WHERE is_active')).rows;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const [snapshot, extra] = await active();
    assert.ok(snapshot && !extra);
    assert.equal(snapshot.id, options.snapshot);
    assert.equal(snapshot.manifest.kind, 'dss-composite-v1');
    assert.equal(snapshot.manifest.status, 'complete');
    assert.equal(snapshot.manifest.intake_revision, pinned.revision);
    const counts = (
      await client.query(
        'SELECT province_code, count(*)::int AS n FROM pois WHERE snapshot_id=$1 AND province_code = ANY($2) GROUP BY province_code ORDER BY province_code',
        [snapshot.id, DSS_SCOPE],
      )
    ).rows;
    assert.deepEqual(counts, pinned.catalog_rows);
    const db = { query: client.query.bind(client), withTransaction: (fn) => fn(client) };
    for (const code of DSS_SCOPE) {
      const sample = (
        await client.query(
          'SELECT name_vi,category,latitude::float8 AS latitude,longitude::float8 AS longitude FROM pois WHERE discoverable AND snapshot_id=$1 AND province_code=$2 AND length(trim(name_vi))>=3 ORDER BY wolfari_key LIMIT 1',
          [snapshot.id, code],
        )
      ).rows[0];
      assert.ok(sample);
      const query = {
        latitude: sample.latitude,
        longitude: sample.longitude,
        radius: 2000,
        query: sample.name_vi,
        codes: [sample.category],
        dssRegions: [code],
      };
      for (let i = 0; i < 3; i++) {
        const start = performance.now();
        const result = await searchCatalog(db, query);
        const ms = performance.now() - start;
        assert.equal(result.snapshot.id, snapshot.id);
        assert.ok(result.rows.length && result.rows.every((r) => r.province_code === code));
        record({
          group: i === 0 ? 'catalog-first-query' : 'catalog-repeat-query',
          status: 'success',
          region: code,
          latency_ms: ms,
          returned: result.rows.length,
          result_bytes: Buffer.byteLength(JSON.stringify(result)),
          term_length: query.query.length,
        });
      }
    }
    const dbBytes = (
      await client.query('SELECT pg_database_size(current_database())::text AS bytes')
    ).rows[0].bytes;
    await client.query('COMMIT');
    assert.equal((await active())[0]?.id, snapshot.id, 'catalog changed while measuring');
    return {
      target: target.hostname + ':' + target.port + target.pathname,
      snapshot: snapshot.id,
      revision: snapshot.manifest.intake_revision,
      rows_by_region: counts,
      database_bytes: dbBytes,
      routing: options.osrm ? await routeTimings(client, options.osrm, record) : 'NOT_RUN',
      postgres_cache:
        'First query and repeats in existing server buffer/OS cache; buffers were not flushed.',
    };
  } finally {
    await client.end();
  }
}
