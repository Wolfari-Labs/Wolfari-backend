import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { DSS_SCOPE } from '@wolfari/dss-core';

const sha = async (path) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
export async function intake(dir) {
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
