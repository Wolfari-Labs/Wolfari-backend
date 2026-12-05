// Uses connection-local temp tables; the active pointer in public is never read/written.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DuckDBInstance } from '@duckdb/node-api';
import { DSS_SCOPE } from '@wolfari/dss-core';
import { connectTravel, activateSnapshot } from '../../poi/poi-db.mjs';
import { buildComposite } from '../../poi/composite-build.mjs';
import { snapshotSemantics, strictCompositeGate } from '../../poi/composite-gate.mjs';

const sha = async (path) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
async function intake(dir) {
  const db = await DuckDBInstance.create(':memory:');
  const conn = await db.connect();
  const file = (n) => "'" + join(dir, n).replaceAll('\\', '/').replaceAll("'", "''") + "'";
  try {
    const codes = DSS_SCOPE.map((c) => "('" + c + "')").join(',');
    const fields =
      "json_object('value',NULL,'status','NOT_FETCHED','origin','PROVIDER','stale',NULL,'evidence',NULL)";
    await conn.run(`CREATE TABLE catalog AS SELECT 'test-'||code wolfari_key,'Test' name_vi,NULL::VARCHAR name_en,[]::VARCHAR[] aliases,NULL::VARCHAR address,NULL::DOUBLE confidence,'cafe' category,16.1 latitude,108.2 longitude,code province_code,'osm' source_dataset,'TEST_FIXTURE' source_release,NULL::VARCHAR fetched_at,'ODbL-1.0' license,'TEST_FIXTURE attribution' attribution,NULL::VARCHAR operating_status,true discoverable,false coord_pileup,
   json_object('version','dss-facts-v1','canonical_key','test-'||code,'catalog_revision','TEST_FIXTURE','coordinates',${fields},'region',${fields},'hours',${fields},'duration_minutes',${fields}) planning_facts FROM (VALUES ${codes}) r(code)`);
    await conn.run(
      "CREATE TABLE dispositions AS SELECT 'osm' AS source,'node/'||province_code AS source_id,wolfari_key,province_code,category,'accepted' AS disposition,'SOURCE_ID' AS reason,license,fetched_at FROM catalog",
    );
    const outputs = {};
    for (const n of ['catalog', 'dispositions', 'field_evidence', 'possible_duplicates']) {
      const table = n === 'catalog' || n === 'dispositions' ? n : '(SELECT 1 WHERE false)';
      await conn.run(
        'COPY (SELECT * FROM ' + table + ') TO ' + file(n + '.parquet') + ' (FORMAT PARQUET)',
      );
      outputs[n] = { file: n + '.parquet', sha256: await sha(join(dir, n + '.parquet')) };
    }
    await writeFile(join(dir, 'coverage.json'), '{}');
    await writeFile(
      join(dir, 'manifest.json'),
      JSON.stringify({
        schema: 'dss-intake-v1',
        status: 'COMPLETE_FILE_STAGE',
        scope: DSS_SCOPE,
        source_releases: { osm: 'TEST_FIXTURE' },
        revision: 'TEST_FIXTURE',
        outputs,
        coverage_sha256: await sha(join(dir, 'coverage.json')),
        catalog_rows: DSS_SCOPE.map((c) => ({ province_code: c, n: 1 })),
        source_dispositions: [{ source: 'osm', disposition: 'accepted', n: 6 }],
      }),
    );
  } finally {
    conn.closeSync();
    db.closeSync();
  }
}

test('atomic resume, preserved null and outside sources, gate tamper, CAS competing siblings and rollback', async () => {
  const url = new URL(process.env.TRAVEL_DATABASE_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.port, '35432');
  const c = await connectTravel(url.href),
    dir = await mkdtemp(join(tmpdir(), 'wolfari-composite-'));
  try {
    await c.query('SET search_path=pg_temp,public');
    for (const name of [
      'poi_snapshots',
      'pois',
      'poi_sources',
      'dss_source_dispositions',
      'dss_snapshot_transitions',
    ])
      await c.query('CREATE TEMP TABLE ' + name + ' (LIKE public.' + name + ' INCLUDING ALL)');
    for (const name of [
      'poi_snapshots',
      'pois',
      'poi_sources',
      'dss_source_dispositions',
      'dss_snapshot_transitions',
    ]) {
      const r = await c.query('SELECT relpersistence FROM pg_class WHERE oid=$1::regclass', [name]);
      assert.equal(r.rows[0].relpersistence, 't');
    }
    const base = (
      await c.query(
        "INSERT INTO poi_snapshots(version,manifest,is_active) VALUES('base-A','{}',true) RETURNING id",
      )
    ).rows[0].id;
    await c.query(
      `INSERT INTO pois(snapshot_id,wolfari_key,tier,name_vi,search_text,category,latitude,longitude,province_code,confidence,license,attribution,source_release,fetched_at)
    SELECT $1,'kept-'||n,9,'Outside','outside','market',19,105,code,0.7,'TEST_FIXTURE','TEST_FIXTURE','legacy','2020-01-01'::timestamptz FROM (VALUES(1,'38'),(2,NULL)) AS x(n,code)`,
      [base],
    );
    await c.query(
      "INSERT INTO poi_sources SELECT id,'overture',wolfari_key,'TEST_FIXTURE','2020-01-01' FROM pois",
    );
    await c.query('CREATE TEMP TABLE fixture_media_reference(gers_id text, storage_key text)');
    await c.query("INSERT INTO fixture_media_reference VALUES('kept-2','fixture-picture')");
    await c.query(
      `INSERT INTO pois(snapshot_id,wolfari_key,tier,name_vi,search_text,category,latitude,longitude,province_code,confidence,license,planning_facts)
      VALUES ($1,'test-01',9,'Legacy','legacy','cafe',21,105,'01',0.7,'TEST_FIXTURE',
      '{"version":"dss-facts-v1","hours":{"value":{"raw":"09:00-10:00"},"status":"SOURCE_SUPPORTED","evidence":{"fetched_at":"2024-01-01"}},"duration_minutes":null,"coordinates":null,"region":null}')`,
      [base],
    );
    await intake(dir);
    await c.query(
      "ALTER TABLE dss_source_dispositions ADD CONSTRAINT injected_failure CHECK (source<>'osm')",
    );
    await assert.rejects(buildComposite(c, dir, 'B'), (e) => e.code === '23514');
    const pending = (await c.query("SELECT * FROM poi_snapshots WHERE version='B'")).rows[0];
    assert.equal(pending.manifest.status, 'loading');
    assert.equal(pending.manifest.progress.catalog, 6);
    assert.equal(pending.manifest.progress.dispositions, 0);
    assert.equal(pending.is_active, false);
    await assert.rejects(activateSnapshot(c, 'B'), /loading/);
    await c.query('ALTER TABLE dss_source_dispositions DROP CONSTRAINT injected_failure');
    const b = await buildComposite(c, dir, 'B'),
      sibling = await buildComposite(c, dir, 'C');
    assert.equal(b.id, pending.id);
    assert.equal((await buildComposite(c, dir, 'B')).status, 'already_complete');
    const semantics = await snapshotSemantics(c, base);
    assert.equal(semantics.pois, 2);
    assert.equal(semantics.sources, 2);
    // Original SHA from this pinned fixture and V008 under UTC.
    assert.equal(
      semantics.sha256,
      '21203dd0352df3f030420219392a030fb8f30f4b0aaff39a1bcd305d001eb386',
    );
    const originalTimezone = (await c.query('SHOW TimeZone')).rows[0].TimeZone;
    try {
      for (const timezone of ['UTC', 'Asia/Ho_Chi_Minh']) {
        await c.query("SELECT set_config('TimeZone',$1,false)", [timezone]);
        assert.deepEqual(
          await snapshotSemantics(c, base),
          semantics,
          'preservation must be independent of session timezone',
        );
      }
    } finally {
      await c.query("SELECT set_config('TimeZone',$1,false)", [originalTimezone]);
    }
    assert.deepEqual(await snapshotSemantics(c, b.id), semantics);
    const count = await c.query('SELECT count(*)::int AS n FROM pois WHERE snapshot_id=$1', [b.id]);
    assert.equal(count.rows[0].n, 8);
    const hours = await c.query(
      "SELECT planning_facts->'hours' AS h FROM pois WHERE snapshot_id=$1 AND wolfari_key='test-01'",
      [b.id],
    );
    assert.equal(hours.rows[0].h.evidence.fetched_at, '2024-01-01');
    assert.equal(hours.rows[0].h.stale, true);
    assert.equal(hours.rows[0].h.refresh_status, 'NOT_FETCHED');
    for (const id of [base, b.id]) {
      const links = await c.query(
        `SELECT m.storage_key,p.wolfari_key FROM pois p JOIN poi_sources s ON s.poi_id=p.id
        JOIN fixture_media_reference m ON m.gers_id=s.source_id WHERE p.snapshot_id=$1 AND s.source='overture'`,
        [id],
      );
      assert.deepEqual(links.rows, [{ storage_key: 'fixture-picture', wolfari_key: 'kept-2' }]);
    }
    await c.query(
      "UPDATE pois SET fetched_at=fetched_at+interval '1 hour' WHERE snapshot_id=$1 AND province_code IS NULL",
      [sibling.id],
    );
    await assert.rejects(strictCompositeGate(c, sibling.id), /PRESERVATION/);
    await assert.rejects(activateSnapshot(c, 'C'), /PRESERVATION/);
    assert.equal((await c.query('SELECT id FROM poi_snapshots WHERE is_active')).rows[0].id, base);
    await c.query(
      "UPDATE pois SET fetched_at=fetched_at-interval '1 hour' WHERE snapshot_id=$1 AND province_code IS NULL",
      [sibling.id],
    );
    const clean = await strictCompositeGate(c, sibling.id, dir);
    assert.equal(clean.regions.length, 6);
    assert.equal(clean.scoped_catalog.rows, 6);
    assert.match(clean.scoped_catalog.sha256, /^[a-f0-9]{64}$/);
    await assert.rejects(strictCompositeGate(c, sibling.id, ''), /INTAKE_REQUIRED/);
    const manifestPath = join(dir, 'manifest.json');
    const manifestBytes = await readFile(manifestPath);
    await writeFile(manifestPath, Buffer.concat([manifestBytes, Buffer.from('\n')]));
    await assert.rejects(strictCompositeGate(c, sibling.id, dir), /INTAKE_MANIFEST_MISMATCH/);
    await writeFile(manifestPath, manifestBytes);
    const catalogPath = join(dir, 'catalog.parquet');
    const catalogBytes = await readFile(catalogPath);
    await writeFile(catalogPath, Buffer.concat([catalogBytes, Buffer.from('x')]));
    await assert.rejects(strictCompositeGate(c, sibling.id, dir), /INTAKE_ARTIFACT_MISMATCH/);
    await writeFile(catalogPath, catalogBytes);
    assert.equal(clean.scoped_catalog.sources.mapped, 6);
    await c.query(
      "UPDATE dss_source_dispositions SET source_id='node/unknown' WHERE snapshot_id=$1 AND source_id='node/01'",
      [sibling.id],
    );
    await assert.rejects(strictCompositeGate(c, sibling.id, dir), /SOURCE_MAPPING_MISMATCH/);
    await c.query(
      "UPDATE dss_source_dispositions SET source_id='node/01' WHERE snapshot_id=$1 AND source_id='node/unknown'",
      [sibling.id],
    );
    await c.query(
      "UPDATE poi_sources SET fetched_at='2025-01-01' WHERE source_id='node/01' AND poi_id IN (SELECT id FROM pois WHERE snapshot_id=$1)",
      [sibling.id],
    );
    await assert.rejects(activateSnapshot(c, 'C', { intakeDir: dir }), /SOURCE_MAPPING_MISMATCH/);
    await c.query(
      "UPDATE poi_sources SET fetched_at=NULL WHERE source_id='node/01' AND poi_id IN (SELECT id FROM pois WHERE snapshot_id=$1)",
      [sibling.id],
    );
    const original = (
      await c.query("SELECT * FROM pois WHERE snapshot_id=$1 AND wolfari_key='test-01'", [
        sibling.id,
      ])
    ).rows[0];
    for (const mutation of [
      "planning_facts=jsonb_set(planning_facts,'{hours,value,raw}',to_jsonb('10:00-11:00'::text))",
      "planning_facts=jsonb_set(planning_facts,'{hours,evidence,fetched_at}',to_jsonb('2024-02-01'::text))",
      "operating_status='closed'",
      'latitude=latitude+0.01',
      "attribution='Another licensed provider'",
      'hours_verified=true',
    ]) {
      await c.query('UPDATE pois SET ' + mutation + ' WHERE id=$1', [original.id]);
      await assert.rejects(strictCompositeGate(c, sibling.id, dir), /SCOPED_CATALOG_MISMATCH/);
      await assert.rejects(activateSnapshot(c, 'C', { intakeDir: dir }), /SCOPED_CATALOG_MISMATCH/);
      assert.equal(
        (await c.query('SELECT id FROM poi_snapshots WHERE is_active')).rows[0].id,
        base,
      );
      await c.query(
        'UPDATE pois SET planning_facts=$2,operating_status=$3,latitude=$4,attribution=$5,hours_verified=$6 WHERE id=$1',
        [
          original.id,
          original.planning_facts,
          original.operating_status,
          original.latitude,
          original.attribution,
          original.hours_verified,
        ],
      );
    }
    assert.deepEqual(
      (await strictCompositeGate(c, sibling.id, dir)).scoped_catalog,
      clean.scoped_catalog,
    );
    await activateSnapshot(c, 'B', { intakeDir: dir });
    await assert.rejects(activateSnapshot(c, 'C'), /stale base/);
    await assert.rejects(activateSnapshot(c, 'C', { rollbackFrom: b.id }), /rollback target/);
    await activateSnapshot(c, 'base-A', { rollbackFrom: b.id });
    assert.deepEqual((await c.query('SELECT version FROM poi_snapshots WHERE is_active')).rows, [
      { version: 'base-A' },
    ]);
    assert.deepEqual(
      (await c.query('SELECT action FROM dss_snapshot_transitions ORDER BY id')).rows,
      [{ action: 'activate' }, { action: 'rollback' }],
    );
  } finally {
    await c.end();
    await rm(dir, { recursive: true, force: true });
  }
});
