// Verify an existing full-scope intake, without modifying its database or Parquet files.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { DuckDBInstance } from '@duckdb/node-api';

const { values } = parseArgs({
  options: {
    intake: { type: 'string' },
    raw: { type: 'string' },
    manifest: { type: 'string' },
    help: { type: 'boolean' },
  },
});
if (values.help) {
  console.log(
    'node scripts/dss/release/accounting.mjs --intake <existing run directory> --raw <Overture parquet> --manifest <pinned manifest>',
  );
  process.exit(0);
}
for (const key of ['intake', 'raw', 'manifest']) assert.ok(values[key], 'Missing --' + key);
const start = new Date().toISOString();
const manifest = JSON.parse(await readFile(values.manifest, 'utf8'));
const regions = ['01', '22', '31', '46', '48', '79'];
assert.deepEqual(manifest.scope, regions);
const quote = (v) => "'" + v.replaceAll("'", "''") + "'";
const file = (name) => join(resolve(values.intake), name);
async function hash(path) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest('hex');
}
const inputs = [
  values.manifest,
  values.raw,
  file('stage.duckdb'),
  ...Object.values(manifest.outputs).map((o) => file(o.file)),
];
async function pins() {
  const result = {};
  for (const path of inputs) result[basename(path)] = await hash(path);
  return result;
}
const before = await pins();
assert.equal(before[basename(values.raw)], manifest.hashes[basename(values.raw)]);
assert.equal(before[basename(values.manifest)], await hash(file('manifest.json')));
for (const output of Object.values(manifest.outputs))
  assert.equal(before[output.file], output.sha256);
const db = await DuckDBInstance.create(':memory:', { threads: '2', memory_limit: '1GB' });
const con = await db.connect();
const rows = async (sql) => (await con.runAndReadAll(sql)).getRowObjectsJson();
try {
  await con.run('ATTACH ' + quote(file('stage.duckdb')) + ' AS intake (READ_ONLY)');
  for (const name of ['catalog', 'dispositions']) {
    await con.run(
      'CREATE VIEW ' +
        name +
        ' AS SELECT * FROM read_parquet(' +
        quote(file(name + '.parquet')) +
        ')',
    );
  }
  await con.run(`CREATE VIEW source_ids AS
    SELECT 'overture' AS source, id::VARCHAR AS source_id FROM read_parquet(${quote(resolve(values.raw))})
    UNION ALL SELECT 'osm',source_id FROM intake.osm_inputs
    UNION ALL SELECT 'golden',wolfari_key FROM intake.golden`);
  const problems = await rows(`WITH expected AS (SELECT source,source_id FROM source_ids),
    actual AS (SELECT source,source_id FROM dispositions),
    missing AS (SELECT * FROM expected EXCEPT ALL SELECT * FROM actual),
    extra AS (SELECT * FROM actual EXCEPT ALL SELECT * FROM expected)
    SELECT 'source_missing' issue, count(*)::INT n FROM missing
    UNION ALL SELECT 'source_extra',count(*)::INT FROM extra
    UNION ALL SELECT 'duplicate_source',count(*)::INT FROM (SELECT 1 FROM actual GROUP BY source,source_id HAVING count(*)<>1)
    UNION ALL SELECT 'duplicate_canonical',count(*)::INT FROM (SELECT 1 FROM catalog GROUP BY wolfari_key HAVING count(*)<>1)
    UNION ALL SELECT 'without_one_owner',count(*)::INT FROM
      (SELECT c.wolfari_key FROM catalog c LEFT JOIN dispositions d ON c.wolfari_key=d.wolfari_key
       GROUP BY c.wolfari_key HAVING count(*) FILTER(WHERE d.disposition='accepted')<>1)
    UNION ALL SELECT 'invalid_mapping',count(*)::INT FROM dispositions d LEFT JOIN catalog c USING(wolfari_key)
      WHERE d.disposition IS NULL OR d.disposition NOT IN ('accepted','merged','out-of-scope','excluded-by-rule','quarantined')
        OR (d.disposition IN ('accepted','merged')) IS DISTINCT FROM (c.wolfari_key IS NOT NULL)
        OR (d.disposition NOT IN ('accepted','merged') AND d.wolfari_key IS NOT NULL)
    UNION ALL SELECT 'invalid_fact_identity',count(*)::INT FROM catalog WHERE nullif(license,'') IS NULL OR nullif(attribution,'') IS NULL
      OR nullif(source_release,'') IS NULL OR (planning_facts->>'canonical_key') IS DISTINCT FROM wolfari_key
      OR (planning_facts->'coordinates'->'evidence'->>'record_id') IS NULL
      OR (planning_facts->'hours'->>'status') IS NULL OR (planning_facts->'duration_minutes'->>'status') IS NULL
      OR (planning_facts->>'catalog_revision') IS DISTINCT FROM ${quote(manifest.revision)}`);
  assert.deepEqual(
    problems.filter((row) => row.n !== 0),
    [],
    'Full-scope defects: ' + JSON.stringify(problems),
  );
  const checkpoints = await rows('SELECT stage,revision FROM intake.checkpoints ORDER BY stage');
  assert.ok(checkpoints.length && checkpoints.every((r) => r.revision === manifest.revision));
  const groups = await rows(
    'SELECT source,province_code,category,disposition,reason,count(*)::INT AS n FROM dispositions GROUP BY ALL ORDER BY ALL',
  );
  const counts = await rows(
    'SELECT province_code,count(*)::INT AS n FROM catalog GROUP BY province_code ORDER BY province_code',
  );
  assert.deepEqual(
    counts.map((r) => r.province_code),
    regions,
  );
  assert.deepEqual(
    counts,
    manifest.catalog_rows.map((r) => ({ ...r, n: Number(r.n) })),
  );
  const quality =
    await rows(`SELECT province_code,source_dataset,category,planning_facts->'hours'->>'status' AS hours_status,
    planning_facts->'duration_minutes'->>'status' AS duration_status, fetched_at IS NULL AS fetched_at_missing,
    planning_facts->'hours'->>'stale' AS hours_stale,count(*)::INT AS n FROM catalog GROUP BY ALL ORDER BY ALL`);
  const after = await pins();
  assert.deepEqual(before, after);
  console.log(
    JSON.stringify({
      start,
      end: new Date().toISOString(),
      revision: manifest.revision,
      inputs: before,
      problems,
      counts,
      disposition_count: groups.reduce((sum, r) => sum + r.n, 0),
      groups,
      quality,
      checkpoints,
    }),
  );
} finally {
  con.closeSync();
  db.closeSync();
}
