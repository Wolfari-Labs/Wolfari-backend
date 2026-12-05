import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const factFields = ['hours', 'duration_minutes'];

// The finalization refresh keeps a previously supported field together with its provenance.
export function retainPreviousFact(incoming, previous) {
  return `${incoming}->>'status' IN ('NOT_FETCHED','NOT_AVAILABLE','PARSE_FAILED','UNKNOWN')
    AND ${incoming}->'value'='null'::jsonb
    AND ${previous}->>'status'='SOURCE_SUPPORTED' AND ${previous}->'value'<>'null'::jsonb`;
}
export function retainedFact(incoming, previous) {
  return `(${previous}) || jsonb_build_object('stale',true,'refresh_status',${incoming}->>'status')`;
}
const overlay = factFields
  .map((field) => {
    const incoming = `v.planning_facts->'${field}'`;
    const previous = `b.planning_facts->'${field}'`;
    return `CASE WHEN ${retainPreviousFact(incoming, previous)}
    THEN jsonb_build_object('${field}',${retainedFact(incoming, previous)}) ELSE '{}'::jsonb END`;
  })
  .join(' || ');

const fields = [
  'wolfari_key',
  'province_code',
  'category',
  'latitude',
  'longitude',
  'coord_verified',
  'hours_verified',
  'opening_hours',
  'typical_duration_min',
  'coord_pileup',
  'operating_status',
  'discoverable',
  'license',
  'attribution',
  'source_dataset',
  'source_release',
  'fetched_at',
  'planning_facts',
];
const actual = fields.map((field) => 'p.' + field).join(',');
const expected = fields.map((field) => 'e.' + field).join(',');

const compareBatch = `WITH expected AS MATERIALIZED (
  SELECT v.file_row_number, v.wolfari_key, v.province_code, v.category,
    v.latitude::numeric(9,6) AS latitude, v.longitude::numeric(9,6) AS longitude,
    coalesce(b.coord_verified AND b.latitude=round(v.latitude,6) AND b.longitude=round(v.longitude,6),false) AS coord_verified,
    coalesce(b.hours_verified,false) AS hours_verified, b.opening_hours, b.typical_duration_min,
    v.coord_pileup, v.operating_status, v.discoverable, v.license, v.attribution,
    v.source_dataset, v.source_release, v.fetched_at, v.planning_facts || ${overlay} AS planning_facts
  FROM jsonb_to_recordset($1) AS v(file_row_number int, wolfari_key text, province_code text, category text,
    latitude numeric, longitude numeric, coord_pileup boolean, operating_status text, discoverable boolean,
    license text, attribution text, source_dataset text, source_release text, fetched_at timestamptz, planning_facts jsonb)
  LEFT JOIN pois b ON b.snapshot_id=$2 AND b.wolfari_key=v.wolfari_key
)
SELECT min(e.file_row_number) FILTER (WHERE ROW(${actual}) IS DISTINCT FROM ROW(${expected})) AS mismatch,
  string_agg(encode(sha256(convert_to(((to_jsonb(e)-'file_row_number') ||
    jsonb_build_object('fetched_at',e.fetched_at AT TIME ZONE 'UTC'))::text,'UTF8')),'hex'),''
    ORDER BY e.file_row_number) AS hashes
FROM expected e LEFT JOIN pois p ON p.snapshot_id=$3 AND p.wolfari_key=e.wolfari_key`;

async function digestFile(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

const compareDispositions = `WITH input AS (
  SELECT * FROM jsonb_to_recordset($1) AS v(file_row_number int,source text,source_id text,
    wolfari_key text,province_code text,category text,disposition text,reason text,license text,fetched_at timestamptz)
)
SELECT min(v.file_row_number) FILTER (WHERE d.source IS NULL OR
  ROW(d.wolfari_key,d.province_code,d.category,d.disposition,d.reason,d.license) IS DISTINCT FROM
  ROW(v.wolfari_key,v.province_code,v.category,v.disposition,v.reason,v.license) OR
  (v.disposition IN ('accepted','merged') AND (s.poi_id IS NULL OR s.license IS DISTINCT FROM v.license
    OR s.fetched_at IS DISTINCT FROM coalesce(v.fetched_at,bs.fetched_at)))) AS mismatch,
  count(*) FILTER (WHERE v.disposition IN ('accepted','merged'))::int AS mapped
FROM input v LEFT JOIN dss_source_dispositions d ON d.snapshot_id=$3 AND d.source=v.source AND d.source_id=v.source_id
LEFT JOIN pois p ON v.disposition IN ('accepted','merged') AND p.snapshot_id=$3 AND p.wolfari_key=v.wolfari_key
LEFT JOIN poi_sources s ON s.poi_id=p.id AND s.source=v.source AND s.source_id=v.source_id
LEFT JOIN pois b ON p.id IS NOT NULL AND v.fetched_at IS NULL AND b.snapshot_id=$2 AND b.wolfari_key=v.wolfari_key
LEFT JOIN poi_sources bs ON bs.poi_id=b.id AND bs.source=v.source AND bs.source_id=v.source_id`;

async function retainedSources(client, id, m, mapped) {
  const {
    rows: [counts],
  } = await client.query(
    `SELECT count(*)::int AS n, count(*) FILTER
      (WHERE t.poi_id IS NULL OR t.license IS DISTINCT FROM s.license OR t.fetched_at IS DISTINCT FROM s.fetched_at)::int AS missing
    FROM pois b JOIN poi_sources s ON s.poi_id=b.id
    JOIN pois p ON p.snapshot_id=$1 AND p.wolfari_key=b.wolfari_key
    LEFT JOIN poi_sources t ON t.poi_id=p.id AND t.source=s.source AND t.source_id=s.source_id
    WHERE b.snapshot_id=$2 AND b.province_code=ANY($3) AND p.province_code=ANY($3)
      AND NOT EXISTS (SELECT 1 FROM dss_source_dispositions d WHERE d.snapshot_id=$1 AND d.source=s.source AND d.source_id=s.source_id)`,
    [id, m.base_active_snapshot_id, m.scope_codes],
  );
  const {
    rows: [actual],
  } = await client.query(
    `SELECT count(*)::int AS n FROM pois p
    JOIN poi_sources s ON s.poi_id=p.id WHERE p.snapshot_id=$1 AND p.province_code=ANY($2)`,
    [id, m.scope_codes],
  );
  if (counts.missing || actual.n !== mapped + counts.n)
    throw Error('Snapshot gate: SCOPED_SOURCE_SET');
  return counts.n;
}

async function compareArtifact(duck, client, id, m, dir, name, artifact) {
  const file = resolve(dir, name + '.parquet');
  if (
    artifact?.file !== name + '.parquet' ||
    artifact.sha256 !== m.inputs[name].sha256 ||
    (await digestFile(file)) !== artifact.sha256
  )
    throw Error('Snapshot gate: INTAKE_ARTIFACT_MISMATCH ' + name);
  const parquet = "read_parquet('" + file.replaceAll("'", "''") + "',file_row_number=true)";
  const catalog = name === 'catalog';
  const key = catalog ? 'wolfari_key' : 'source,source_id';
  const keys = await duck.runAndReadAll(
    `SELECT count(*)::INTEGER AS n FROM (SELECT ${key} FROM ${parquet} GROUP BY ${key})`,
  );
  if (keys.getRowObjects()[0].n !== m.inputs[name].rows)
    throw Error('Snapshot gate: INTAKE_KEYS ' + name);
  const projection = catalog
    ? 'file_row_number,wolfari_key,province_code,category,latitude,longitude,coord_pileup,operating_status,discoverable,license,attribution,source_dataset,source_release,fetched_at,planning_facts::VARCHAR AS planning_facts'
    : '*';
  const result = await duck.stream(`SELECT ${projection} FROM ${parquet}`);
  const hash = createHash('sha256');
  let count = 0,
    mapped = 0;
  try {
    for await (const rows of result.yieldRowObjectJson()) {
      for (let i = 0; i < rows.length; i++) {
        if (Number(rows[i].file_row_number) !== count + i)
          throw Error('Snapshot gate: INTAKE_ORDER_CHANGED ' + name);
        if (catalog) rows[i].planning_facts = JSON.parse(rows[i].planning_facts);
      }
      const {
        rows: [check],
      } = await client.query(catalog ? compareBatch : compareDispositions, [
        JSON.stringify(rows),
        m.base_active_snapshot_id,
        id,
      ]);
      if (check.mismatch !== null)
        throw Error(
          `Snapshot gate: ${catalog ? 'SCOPED_CATALOG_MISMATCH' : 'SOURCE_MAPPING_MISMATCH'} at file row ${check.mismatch}`,
        );
      if (catalog) hash.update(Buffer.from(check.hashes, 'hex'));
      else mapped += check.mapped;
      count += rows.length;
    }
  } finally {
    result.closeSync();
  }
  if (count !== m.inputs[name].rows || (await digestFile(file)) !== artifact.sha256)
    throw Error('Snapshot gate: INTAKE_ARTIFACT_CHANGED ' + name);
  return catalog
    ? { rows: count, sha256: hash.digest('hex'), catalog_sha256: artifact.sha256 }
    : { rows: count, mapped, dispositions_sha256: artifact.sha256 };
}

/** Compare each planning fact and source link to the pinned intake and base. */
export async function verifyScopedCatalog(client, id, m, intakeDir) {
  if (!intakeDir) throw Error('Snapshot gate: INTAKE_REQUIRED (--intake or DSS_INTAKE_DIR)');
  const bytes = await readFile(resolve(intakeDir, 'manifest.json'));
  if (createHash('sha256').update(bytes).digest('hex') !== m.inputs.manifest.sha256)
    throw Error('Snapshot gate: INTAKE_MANIFEST_MISMATCH');
  const { outputs } = JSON.parse(bytes);
  const { DuckDBInstance } = await import('@duckdb/node-api');
  const db = await DuckDBInstance.create(':memory:', {
    threads: '1',
    memory_limit: '256MB',
    preserve_insertion_order: 'true',
  });
  let duck;
  try {
    duck = await db.connect();
    const verified = await compareArtifact(
      duck,
      client,
      id,
      m,
      intakeDir,
      'catalog',
      outputs?.catalog,
    );
    verified.sources = await compareArtifact(
      duck,
      client,
      id,
      m,
      intakeDir,
      'dispositions',
      outputs?.dispositions,
    );
    verified.sources.retained = await retainedSources(client, id, m, verified.sources.mapped);
    return verified;
  } finally {
    duck?.closeSync();
    db.closeSync();
  }
}
