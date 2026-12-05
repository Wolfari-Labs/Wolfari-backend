import pg from 'pg';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {
  searchCatalog,
} = require('../../../../apps/travel-intelligence-service/dist/poi-catalog.js');
const url = new URL(process.env.TRAVEL_DATABASE_URL);
assert.equal(url.host, '127.0.0.1:35432');
assert.equal(url.pathname, '/travel_db');
const c = new pg.Client({ connectionString: url.href });
await c.connect();
try {
  const candidateId = process.argv[2];
  assert.match(candidateId, /^[a-f\d-]{36}$/);
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
  const {
    rows: [snap],
  } = await c.query(
    "SELECT id,is_active,manifest->>'status' status FROM public.poi_snapshots WHERE id=$1",
    [candidateId],
  );
  assert.deepEqual(snap, { id: candidateId, is_active: false, status: 'complete' });
  await c.query(
    'CREATE TEMP TABLE poi_snapshots AS SELECT * FROM public.poi_snapshots WHERE id=$1',
    [candidateId],
  );
  await c.query('UPDATE pg_temp.poi_snapshots SET is_active=true');
  const db = { query: (s, v) => c.query(s, v), withTransaction: (cb) => cb(c) };
  const checks = [];
  for (const code of ['01', '22', '31', '46', '48', '79']) {
    const {
      rows: [hit],
    } = await c.query(
      'SELECT name_vi,latitude::float8 lat, longitude::float8 lon,category,wolfari_key FROM pois WHERE snapshot_id=$1 AND province_code=$2 AND discoverable AND NOT coord_pileup AND name_vi IS NOT NULL AND length(name_vi)>5 LIMIT 1',
      [candidateId, code],
    );
    assert.ok(hit);
    const common = {
      latitude: hit.lat,
      longitude: hit.lon,
      codes: [hit.category],
      limit: 3,
      radius: 5000,
      dssRegions: [code],
    };
    for (const [kind, search] of Object.entries({
      bbox: {
        query: '',
        bbox: [hit.lon - 0.006, hit.lat - 0.006, hit.lon + 0.006, hit.lat + 0.006],
      },
      nearby: { query: '' },
      text: { query: hit.name_vi },
    })) {
      const r = await searchCatalog(db, { ...common, ...search });
      assert.equal(r.snapshot.id, candidateId);
      assert.ok(r.rows.length > 0);
      assert.ok(r.rows.every((p) => p.province_code === code));
      checks.push({ region: code, kind, count: r.rows.length });
    }
  }
  await c.query('ROLLBACK');
  assert.equal(
    (await c.query('SELECT is_active FROM public.poi_snapshots WHERE id=$1', [candidateId])).rows[0]
      .is_active,
    false,
  );
  console.log(JSON.stringify({ candidateId, checks, status: 'PASS', activated: false }));
} finally {
  await c.query('ROLLBACK');
  await c.end();
}
