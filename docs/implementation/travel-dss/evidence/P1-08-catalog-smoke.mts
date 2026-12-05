import assert from 'node:assert/strict';
import { parseEnv } from 'node:util';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import pg from 'pg';
import { DuckDBInstance } from '@duckdb/node-api';
import { loadConfiguredDssBoundary } from '../../../../apps/travel-intelligence-service/src/dss-catalog-boundary';
import { pinDssCatalog } from '../../../../apps/travel-intelligence-service/src/dss-catalog';
import type { PlanningFacts } from '@wolfari/dss-core';

const [envFile, geoDirectory, parquet] = process.argv.slice(2);
const env = parseEnv(await readFile(envFile, 'utf8'));
const target = new URL(env.TRAVEL_DATABASE_URL);
assert(target.hostname === '127.0.0.1' && target.pathname === '/travel_db');
const [index, second] = await Promise.all([
  loadConfiguredDssBoundary(geoDirectory),
  loadConfiguredDssBoundary(geoDirectory),
]);
assert(index && index === second, 'Concurrent requests should share the pinned boundary index');
const db = await DuckDBInstance.create(':memory:');
const duck = await db.connect();
const path = resolve(parquet).replaceAll('\\', '/').replaceAll("'", "''");
const rows = (
  await duck.runAndReadAll(`select wolfari_key, province_code, planning_facts from '${path}'
where not coord_pileup and source_dataset='overture'
qualify row_number() over (partition by province_code order by wolfari_key)=1 order by province_code`)
).getRowObjects();
assert.deepEqual(
  rows.map((r) => r.province_code),
  ['01', '22', '31', '46', '48', '79'],
);
const client = new pg.Client({ connectionString: target.href, statement_timeout: 3000 });
const summary = [];
try {
  await client.connect();
  await client.query('BEGIN');
  await client.query(
    'CREATE TEMP TABLE poi_snapshots AS SELECT * FROM public.poi_snapshots WITH NO DATA',
  );
  await client.query('CREATE TEMP TABLE pois AS SELECT * FROM public.pois WITH NO DATA');
  const {
    rows: [{ id }],
  } = await client.query(
    'INSERT INTO pg_temp.poi_snapshots(id,manifest,is_active) VALUES(gen_random_uuid(),\'{"status":"complete"}\',true) RETURNING id',
  );
  const testInputs = [];
  for (const r of rows) {
    const facts: PlanningFacts = JSON.parse(String(r.planning_facts));
    assert.equal(
      index.byPoint(facts.coordinates.value!.latitude, facts.coordinates.value!.longitude)?.code,
      r.province_code,
    );
    await client.query(
      'INSERT INTO pg_temp.pois(snapshot_id,wolfari_key,province_code,planning_facts) VALUES($1,$2,$3,$4)',
      [id, r.wolfari_key, r.province_code, r.planning_facts],
    );
    testInputs.push({
      occurrenceId: String(r.wolfari_key),
      facts: {
        ...facts,
        region: { ...facts.region, value: null, evidence: null, status: 'UNKNOWN' as const },
      },
    });
  }
  const pinned = await pinDssCatalog(client, index);
  assert.equal(pinned.snapshotId, id);
  const observed = await pinned.resolve(testInputs);
  for (const [i, o] of observed.entries()) {
    assert.equal(o.regionSource, 'CATALOG_IDENTITY');
    assert.equal(o.resolvedRegion?.code, rows[i].province_code);
    summary.push({
      code: o.resolvedRegion!.code,
      source_id: o.occurrenceId,
      source: o.regionSource,
      catalogRevision: o.facts.catalog_revision,
    });
  }
  const moved = structuredClone(testInputs[0]);
  moved.facts.coordinates = { ...testInputs[5].facts.coordinates, origin: 'USER_OVERRIDE' };
  const [m] = await pinned.resolve([moved]);
  assert.equal(m.regionSource, 'POLYGON');
  assert.equal(m.resolvedRegion?.code, '79');
  assert.equal(m.facts.coordinates.origin, 'USER_OVERRIDE');
  console.log(
    JSON.stringify({
      revision: index.revision,
      identityAndPolygon: summary,
      moved: { from: '01', to: '79', resolved: m.resolvedRegion?.code },
    }),
  );
} finally {
  await client.query('ROLLBACK').finally(() => client.end());
  duck.closeSync();
  db.closeSync();
}
