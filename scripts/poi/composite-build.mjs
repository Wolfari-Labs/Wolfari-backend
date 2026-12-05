// Assemble an inactive snapshot from one immutable file release and a pinned active base.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DuckDBInstance } from '@duckdb/node-api';
import { DSS_SCOPE } from '@wolfari/dss-core';
import { connectTravel, travelUrl } from './poi-db.mjs';
import { snapshotSemantics, strictCompositeGate } from './composite-gate.mjs';
import { safeError } from '../migrations.mjs';

const kind = 'dss-composite-v1';
const columns = [
  'wolfari_key',
  'tier',
  'name_vi',
  'name_en',
  'aliases',
  'search_text',
  'category',
  'tags',
  'latitude',
  'longitude',
  'coord_verified',
  'province_code',
  'address',
  'opening_hours',
  'hours_verified',
  'typical_duration_min',
  'indoor',
  'dress_code_hint',
  'activity_type',
  'ticket_vnd_min',
  'ticket_vnd_max',
  'confidence',
  'popularity',
  'license',
  'attribution',
  'source_dataset',
  'source_release',
  'fetched_at',
  'coord_pileup',
  'planning_facts',
  'operating_status',
  'discoverable',
];
const sqlLiteral = (s) => "'" + s.replaceAll("'", "''") + "'";
async function sha(file) {
  const h = createHash('sha256');
  for await (const bytes of createReadStream(file)) h.update(bytes);
  return h.digest('hex');
}
const total = (obj) => Object.values(obj).reduce((a, b) => a + b, 0);
function counts(rows, key) {
  const counts = {};
  for (const row of rows) {
    const n = Number(row.n);
    if (!Number.isSafeInteger(n) || n <= 0) throw Error('INVALID_INTAKE_COUNT');
    counts[row[key]] = (counts[row[key]] ?? 0) + n;
  }
  return counts;
}

export async function readRelease(dir) {
  const file = resolve(dir, 'manifest.json');
  const bytes = await readFile(file);
  const m = JSON.parse(bytes);
  if (
    m.schema !== 'dss-intake-v1' ||
    m.status !== 'COMPLETE_FILE_STAGE' ||
    JSON.stringify([...m.scope].sort()) !== JSON.stringify(DSS_SCOPE)
  )
    throw Error('INTAKE_NOT_READY');
  const inputs = { manifest: { sha256: createHash('sha256').update(bytes).digest('hex') } };
  const paths = {};
  for (const [key, v] of Object.entries(m.outputs)) {
    if (v.file !== key + '.parquet' || basename(v.file) !== v.file)
      throw Error('INVALID_ARTIFACT_NAME');
    const path = resolve(dir, v.file);
    if ((await sha(path)) !== v.sha256) throw Error('ARTIFACT_HASH_MISMATCH');
    inputs[key] = { sha256: v.sha256 };
    paths[key] = path;
  }
  for (const name of ['catalog', 'dispositions', 'field_evidence', 'possible_duplicates'])
    if (!paths[name]) throw Error('MISSING_FILE');
  if ((await sha(resolve(dir, 'coverage.json'))) !== m.coverage_sha256)
    throw Error('COVERAGE_HASH_MISMATCH');
  const region_counts = counts(m.catalog_rows, 'province_code'),
    source_counts = counts(m.source_dispositions, 'source');
  if (DSS_SCOPE.some((c) => !region_counts[c]) || Object.keys(region_counts).length !== 6)
    throw Error('INCOMPLETE_INTAKE_SCOPE');
  inputs.catalog.rows = total(region_counts);
  inputs.dispositions.rows = total(source_counts);
  return {
    paths,
    manifest: {
      kind,
      scope_codes: DSS_SCOPE,
      inputs,
      region_counts,
      source_counts,
      source_releases: m.source_releases,
      intake_revision: m.revision,
      coverage_sha256: m.coverage_sha256,
      source_dispositions: m.source_dispositions,
      confidence_policy:
        'For OSM with no supplied score, legacy search uses 0 for ranking. Field verification uses planning_facts evidence.',
    },
  };
}
async function transaction(c, run) {
  await c.query('BEGIN');
  try {
    const value = await run();
    await c.query('COMMIT');
    return value;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  }
}

const catalogRecord = `wolfari_key text,name_vi text,name_en text,aliases text[],address text,confidence numeric,
 category text,latitude numeric,longitude numeric,province_code text,source_dataset text,source_release text,
 fetched_at timestamptz,license text,attribution text,operating_status text,discoverable boolean,coord_pileup boolean,planning_facts jsonb`;
const sourceRecord =
  'source text,source_id text,wolfari_key text,province_code text,category text,disposition text,reason text,license text,fetched_at timestamptz';
async function writeCatalog(c, id, base, rows) {
  await c.query(
    `INSERT INTO pois(snapshot_id,${columns.join(',')})
 SELECT $1,v.wolfari_key,coalesce(b.tier,9),v.name_vi,coalesce(v.name_en,b.name_en),coalesce(v.aliases,b.aliases,'{}'),
 lower(unaccent(concat_ws(' ',v.name_vi,coalesce(v.name_en,b.name_en),array_to_string(coalesce(v.aliases,b.aliases),' '),coalesce(v.address,b.address)))),
 v.category,coalesce(b.tags,'{}'),v.latitude,v.longitude,
 coalesce(b.coord_verified AND b.latitude=round(v.latitude,6) AND b.longitude=round(v.longitude,6),false),v.province_code,coalesce(v.address,b.address),
 b.opening_hours,coalesce(b.hours_verified,false),b.typical_duration_min,b.indoor,b.dress_code_hint,b.activity_type,b.ticket_vnd_min,b.ticket_vnd_max,
 coalesce(v.confidence,b.confidence,0),coalesce(b.popularity,0),v.license,v.attribution,v.source_dataset,v.source_release,v.fetched_at,v.coord_pileup,
 v.planning_facts,v.operating_status,v.discoverable
 FROM jsonb_to_recordset($2) AS v(${catalogRecord})
 LEFT JOIN pois b ON b.snapshot_id=$3 AND b.wolfari_key=v.wolfari_key`,
    [id, JSON.stringify(rows), base],
  );
}
async function writeDispositions(c, id, base, rows) {
  const json = JSON.stringify(rows);
  await c.query(
    `INSERT INTO dss_source_dispositions(snapshot_id,source,source_id,wolfari_key,province_code,category,disposition,reason,license)
 SELECT $1,source,source_id,wolfari_key,province_code,category,disposition,reason,license FROM jsonb_to_recordset($2) AS v(${sourceRecord})`,
    [id, json],
  );
  const mapped = rows.filter((r) => r.disposition === 'accepted' || r.disposition === 'merged');
  if (!mapped.length) return;
  const result = await c.query(
    `INSERT INTO poi_sources(poi_id,source,source_id,license,fetched_at)
 SELECT p.id,v.source,v.source_id,v.license,coalesce(v.fetched_at,s.fetched_at)
 FROM jsonb_to_recordset($2) AS v(${sourceRecord})
 JOIN pois p ON p.snapshot_id=$1 AND p.wolfari_key=v.wolfari_key AND p.province_code=v.province_code
 LEFT JOIN pois b ON b.snapshot_id=$3 AND b.wolfari_key=p.wolfari_key
 LEFT JOIN poi_sources s ON s.poi_id=b.id AND s.source=v.source AND s.source_id=v.source_id`,
    [id, JSON.stringify(mapped), base],
  );
  if (result.rowCount !== mapped.length) throw Error('UNMAPPED_SOURCE');
}
async function copyPreserved(c, id, base) {
  if (base === null) return;
  const keep = '(p.province_code IS NULL OR p.province_code <> ALL($3::text[]))';
  await c.query(
    `INSERT INTO pois(snapshot_id,${columns.join(',')}) SELECT $1,${columns.map((k) => 'p.' + k).join(',')}
 FROM pois p WHERE p.snapshot_id=$2 AND ${keep}`,
    [id, base, DSS_SCOPE],
  );
  await c.query(
    `INSERT INTO poi_sources(poi_id,source,source_id,license,fetched_at)
 SELECT n.id,s.source,s.source_id,s.license,s.fetched_at
 FROM pois p JOIN poi_sources s ON s.poi_id=p.id JOIN pois n ON n.wolfari_key=p.wolfari_key AND n.snapshot_id=$1
 WHERE p.snapshot_id=$2 AND ${keep}`,
    [id, base, DSS_SCOPE],
  );
}

export async function buildComposite(c, dir, version) {
  if (!/^[a-zA-Z0-9_.-]{1,40}$/.test(version)) throw Error('INVALID_VERSION');
  const release = await readRelease(dir);
  const lock = await c.query(
    "SELECT pg_try_advisory_lock(hashtext('wolfari.dss.composite.v1'),hashtext($1)) AS held",
    [version],
  );
  if (!lock.rows[0].held) throw Error('BUILD_ALREADY_RUNNING');
  let db, duck;
  try {
    const active =
      (await c.query('SELECT id FROM poi_snapshots WHERE is_active')).rows[0]?.id ?? null;
    let snapshot = (
      await c.query('SELECT id,is_active,manifest FROM poi_snapshots WHERE version=$1', [version])
    ).rows[0];
    if (snapshot) {
      if (
        snapshot.manifest.kind !== kind ||
        snapshot.manifest.inputs?.manifest?.sha256 !== release.manifest.inputs.manifest.sha256
      )
        throw Error('BUILD_INPUT_CHANGED');
      if (snapshot.manifest.base_active_snapshot_id !== active) throw Error('STALE_BASE');
      if (snapshot.is_active) throw Error('ACTIVE_TARGET');
      if (snapshot.manifest.status === 'complete')
        return {
          id: snapshot.id,
          status: 'already_complete',
          gate: await strictCompositeGate(c, snapshot.id),
        };
    } else {
      const keep = await snapshotSemantics(c, active);
      const manifest = {
        ...release.manifest,
        status: 'loading',
        base_active_snapshot_id: active,
        preservation_sha256: keep.sha256,
        progress: { preserved: false, catalog: 0, dispositions: 0 },
      };
      snapshot = (
        await c.query(
          'INSERT INTO poi_snapshots(version,manifest,is_active) VALUES($1,$2,false) RETURNING id,manifest',
          [version, manifest],
        )
      ).rows[0];
    }
    const { id, manifest: m } = snapshot;
    async function record(key, value) {
      const updated = await c.query(
        "UPDATE poi_snapshots SET manifest=jsonb_set(manifest,ARRAY['progress',$2],$3::jsonb) WHERE id=$1 AND NOT is_active AND manifest->>'status'='loading'",
        [id, key, JSON.stringify(value)],
      );
      if (!updated.rowCount) throw Error('TARGET_CHANGED');
    }
    if (!m.progress.preserved) {
      await transaction(c, async () => {
        await copyPreserved(c, id, active);
        await record('preserved', true);
      });
      console.log(id, 'outside/null preserved');
    }
    db = await DuckDBInstance.create(':memory:', {
      threads: '1',
      memory_limit: '512MB',
      preserve_insertion_order: 'true',
    });
    duck = await db.connect();
    for (const [key, write] of [
      ['catalog', writeCatalog],
      ['dispositions', writeDispositions],
    ]) {
      let done = m.progress[key],
        limit = m.inputs[key].rows;
      if (done === limit) continue;
      // One pinned Parquet file provides immutable ordinals. Verify every ordinal before commit;
      // sorting the full catalog by a key would also materialize all planning JSON in memory.
      const result =
        await duck.stream(`SELECT * ${key === 'catalog' ? 'REPLACE (planning_facts::VARCHAR AS planning_facts)' : ''}
    FROM read_parquet(${sqlLiteral(release.paths[key])},file_row_number=true) WHERE file_row_number >= ${Number(done)}`);
      try {
        for await (const rows of result.yieldRowObjectJson()) {
          if (rows.some((r, i) => Number(r.file_row_number) !== done + i))
            throw Error('PARQUET_ORDER_CHANGED');
          if (key === 'catalog')
            for (const row of rows) row.planning_facts = JSON.parse(row.planning_facts);
          await transaction(c, async () => {
            await write(c, id, active, rows);
            await record(key, done + rows.length);
          });
          done += rows.length;
          if (done % 65536 < rows.length) console.log(id, key, done, '/', limit);
        }
      } finally {
        result.closeSync();
      }
      if (done !== limit) throw Error('INTAKE_COUNT_MISMATCH');
    }
    const after = await readRelease(dir);
    if (after.manifest.inputs.manifest.sha256 !== release.manifest.inputs.manifest.sha256)
      throw Error('BUILD_INPUT_CHANGED');

    // Preserve additional manual/media bridge identifiers on retained keys. An explicitly
    // dispositioned source follows its new mapping, including exclusion or quarantine.
    await transaction(c, async () => {
      await c.query(
        `INSERT INTO poi_sources(poi_id,source,source_id,license,fetched_at)
    SELECT n.id,s.source,s.source_id,s.license,s.fetched_at
    FROM pois b JOIN poi_sources s ON s.poi_id=b.id JOIN pois n ON n.snapshot_id=$1 AND n.wolfari_key=b.wolfari_key
    WHERE b.snapshot_id=$2 AND b.province_code=ANY($3) AND NOT EXISTS (
     SELECT 1 FROM dss_source_dispositions d WHERE d.snapshot_id=$1 AND d.source=s.source AND d.source_id=s.source_id)
    ON CONFLICT DO NOTHING`,
        [id, active, DSS_SCOPE],
      );
      const missing = await c.query(
        `SELECT b.wolfari_key FROM pois b
          WHERE b.snapshot_id=$2 AND b.province_code=ANY($3)
          AND NOT EXISTS (SELECT 1 FROM pois n WHERE n.snapshot_id=$1 AND n.wolfari_key=b.wolfari_key)
          AND NOT EXISTS (SELECT 1 FROM poi_sources s JOIN dss_source_dispositions d
            ON d.snapshot_id=$1 AND d.source=s.source AND d.source_id=s.source_id
            WHERE s.poi_id=b.id) LIMIT 1`,
        [id, active, DSS_SCOPE],
      );
      if (missing.rowCount) throw Error('UNEXPLAINED_BASELINE_KEY');
      // A failed or unavailable refresh must preserve the old value, its source time and
      // uncertainty. Save the new attempt status separately from the retained evidence.
      for (const field of ['hours', 'duration_minutes']) {
        await c.query(
          `UPDATE pois n SET planning_facts=jsonb_set(n.planning_facts,ARRAY[$3]::text[],
            (b.planning_facts->$3::text) || jsonb_build_object('stale',true,'refresh_status',n.planning_facts->$3::text->>'status'))
          FROM pois b WHERE n.snapshot_id=$1 AND b.snapshot_id=$2 AND n.wolfari_key=b.wolfari_key
            AND n.province_code=ANY($4)
            AND n.planning_facts->$3::text->>'status' IN ('NOT_FETCHED','NOT_AVAILABLE','PARSE_FAILED','UNKNOWN')
            AND n.planning_facts->$3::text->'value'='null'::jsonb
            AND b.planning_facts->$3::text->>'status'='SOURCE_SUPPORTED'
            AND b.planning_facts->$3::text->'value' <> 'null'::jsonb`,
          [id, active, field, DSS_SCOPE],
        );
      }
      await c.query(
        "UPDATE poi_snapshots SET manifest=jsonb_set(manifest,'{status}','\"complete\"') WHERE id=$1 AND NOT is_active",
        [id],
      );
      await strictCompositeGate(c, id);
    });
    return { id, base_active_snapshot_id: active, status: 'complete', is_active: false };
  } finally {
    duck?.closeSync();
    db?.closeSync();
    await c.query("SELECT pg_advisory_unlock(hashtext('wolfari.dss.composite.v1'),hashtext($1))", [
      version,
    ]);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({
    options: { intake: { type: 'string' }, env: { type: 'string' }, version: { type: 'string' } },
  });
  if (!values.intake || !values.env || !values.version)
    throw Error('Use --intake <directory> --version <new version> --env <travel env>');
  let client;
  try {
    client = await connectTravel(await travelUrl(values.env), { statementTimeout: '30min' });
    console.log(
      JSON.stringify(await buildComposite(client, resolve(values.intake), values.version)),
    );
  } catch (error) {
    console.error(safeError(error));
    process.exitCode = 1;
  } finally {
    await client?.end();
  }
}
