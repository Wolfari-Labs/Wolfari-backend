import { createHash } from 'node:crypto';
import { DSS_SCOPE } from '@wolfari/dss-core';
import { verifyScopedCatalog } from './scoped-catalog-gate.mjs';

const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const requireGate = (condition, code) => { if (!condition) throw new Error('Snapshot gate: ' + code); };

/** Bucket row digests on the server to keep the network and each aggregate bounded. */
export async function snapshotSemantics(client, snapshotId, scopeCodes = DSS_SCOPE) {
  const hash = createHash('sha256');
  const counts = { pois: 0, sources: 0 };
  if (snapshotId) {
    const { rows } = await client.query(`
      WITH kept AS MATERIALIZED (
        SELECT p.* FROM pois p WHERE snapshot_id=$1 AND
          (province_code IS NULL OR province_code <> ALL($2::text[]))
      ), payload AS (
        SELECT 'pois' AS kind, wolfari_key AS key, (to_jsonb(k)-'id'-'snapshot_id') || jsonb_build_object('fetched_at',
          (to_jsonb(k.fetched_at AT TIME ZONE 'UTC') #>> '{}') || '+00:00') AS value FROM kept k
        UNION ALL
        SELECT 'sources', p.wolfari_key, jsonb_build_array(p.wolfari_key,(to_jsonb(s)-'poi_id') || jsonb_build_object('fetched_at',
          (to_jsonb(s.fetched_at AT TIME ZONE 'UTC') #>> '{}') || '+00:00'))
        FROM kept p JOIN poi_sources s ON s.poi_id=p.id
      ), digests AS (
        SELECT kind, left(md5(key),3) AS bucket, encode(sha256(convert_to(value::text,'UTF8')),'hex') AS h
        FROM payload
      )
      SELECT kind,bucket,count(*)::int AS n,
        encode(sha256(convert_to(string_agg(h,'' ORDER BY h COLLATE "C"),'UTF8')),'hex') AS digest
      FROM digests GROUP BY kind,bucket ORDER BY kind COLLATE "C",bucket COLLATE "C"`,[snapshotId,scopeCodes]);
    for (const row of rows) {
      hash.update(JSON.stringify([row.kind,row.bucket,row.n,row.digest])+'\n');
      counts[row.kind] += row.n;
    }
  }
  return {sha256:hash.digest('hex'),...counts};
}

/** Call in a stable transaction. Activation also locks the data relations against writers. */
export async function strictCompositeGate(client, id, intakeDir = process.env.DSS_INTAKE_DIR) {
  // Parallel hash joins can exhaust Docker's 64 MiB shared-memory mount on the nationwide snapshot.
  // All verification queries below share the caller's transaction and retain the same result set.
  await client.query('SET LOCAL max_parallel_workers_per_gather = 0');
  const {rows:[target]}=await client.query('SELECT manifest FROM poi_snapshots WHERE id=$1',[id]);
  const m=target?.manifest;
  requireGate(m?.kind==='dss-composite-v1' && m.status==='complete','INCOMPLETE');
  requireGate(Object.hasOwn(m,'base_active_snapshot_id'),'BASE_UNPINNED');
  requireGate(JSON.stringify([...m.scope_codes ?? []].sort())===JSON.stringify(DSS_SCOPE),'SCOPE');
  for (const key of ['catalog','dispositions','manifest']) requireGate(isDigest(m.inputs?.[key]?.sha256),'INPUT_'+key);
  if (m.base_active_snapshot_id) {
    const base=await client.query('SELECT id FROM poi_snapshots WHERE id=$1',[m.base_active_snapshot_id]);
    requireGate(base.rowCount===1,'BASE_MISSING');
  }
  const base = await snapshotSemantics(client,m.base_active_snapshot_id);
  const candidate = await snapshotSemantics(client,id);
  requireGate(isDigest(m.preservation_sha256) && m.preservation_sha256===base.sha256 &&
    candidate.sha256===base.sha256,'PRESERVATION');
  const {rows:regions}=await client.query(`SELECT province_code,count(*)::int AS n,
    count(*) FILTER (WHERE (latitude=0 AND longitude=0) OR nullif(license,'') IS NULL OR
      nullif(attribution,'') IS NULL OR planning_facts IS NULL OR
      planning_facts->>'canonical_key' IS DISTINCT FROM wolfari_key OR
      NOT EXISTS (SELECT 1 FROM poi_sources s WHERE s.poi_id=p.id))::int AS invalid
    FROM pois p WHERE snapshot_id=$1 AND province_code=ANY($2) GROUP BY province_code`,[id,DSS_SCOPE]);
  requireGate(regions.length===6 && regions.every(r=>r.n>0 && !r.invalid && r.n===m.region_counts?.[r.province_code]),'REGION_OR_PROVENANCE');
  requireGate(regions.reduce((sum,r)=>sum+r.n,0)===m.inputs.catalog.rows,'CATALOG_TOTAL');
  const {rows:sources}=await client.query(`SELECT d.source,count(*)::int AS n,count(*) FILTER (
    WHERE d.disposition IN ('accepted','merged') AND
      (p.id IS NULL OR p.province_code IS DISTINCT FROM d.province_code OR nullif(d.license,'') IS NULL)
    )::int AS invalid
    FROM dss_source_dispositions d LEFT JOIN pois p ON p.snapshot_id=d.snapshot_id AND p.wolfari_key=d.wolfari_key
    WHERE d.snapshot_id=$1 GROUP BY d.source`,[id]);
  requireGate(sources.length>0 && sources.length===Object.keys(m.source_counts??{}).length &&
    sources.every(s=>!s.invalid && s.n===m.source_counts[s.source]) &&
    sources.reduce((sum,s)=>sum+s.n,0)===m.inputs.dispositions.rows,'DISPOSITIONS');
  const {rows:[orphans]}=await client.query(`SELECT EXISTS (SELECT 1 FROM pois p WHERE snapshot_id=$1 AND
    province_code=ANY($2) AND NOT EXISTS (SELECT 1 FROM dss_source_dispositions d
    WHERE d.snapshot_id=p.snapshot_id AND d.wolfari_key=p.wolfari_key AND disposition IN ('merged','accepted'))) AS found`,[id,DSS_SCOPE]);
  requireGate(!orphans.found,'UNMAPPED_CATALOG');
  const scoped_catalog = await verifyScopedCatalog(client,id,m,intakeDir);
  return {base_active_snapshot_id:m.base_active_snapshot_id,preservation:candidate,scoped_catalog,regions,sources};
}
