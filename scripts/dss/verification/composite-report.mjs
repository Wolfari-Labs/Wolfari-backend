// Independent audit of the loaded inactive candidate, its real source links and media lineage.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { DSS_SCOPE } from '@wolfari/dss-core';
import { connectTravel, travelUrl } from '../../poi/poi-db.mjs';

const { values } = parseArgs({
  options: { env: { type: 'string' }, version: { type: 'string' }, output: { type: 'string' } },
});
if (!values.env || !values.version || !values.output)
  throw Error('Use --env <explicit travel env> --version <candidate> --output <new report>');
const c = await connectTravel(await travelUrl(values.env), { statementTimeout: '30min' });
try {
  await c.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const snap = (
    await c.query('SELECT id,version,manifest,is_active FROM poi_snapshots WHERE version=$1', [
      values.version,
    ])
  ).rows[0];
  assert.equal(snap.manifest.kind, 'dss-composite-v1');
  assert.equal(snap.manifest.status, 'complete');
  assert.equal(snap.is_active, false);
  const base = snap.manifest.base_active_snapshot_id;
  assert.equal(
    (await c.query('SELECT id FROM poi_snapshots WHERE is_active')).rows[0]?.id ?? null,
    base,
  );
  const params = [snap.id, base, DSS_SCOPE];
  const regions = (
    await c.query(
      `SELECT province_code,count(*)::int AS n,count(*) FILTER (WHERE NOT discoverable)::int AS hidden,
    count(*) FILTER (WHERE coord_pileup)::int AS pileup,
    count(*) FILTER (WHERE planning_facts->'hours'->>'status'='SOURCE_SUPPORTED')::int AS supported_hours
    FROM pois WHERE snapshot_id=$1 AND province_code=ANY($2) GROUP BY 1 ORDER BY 1`,
      [snap.id, DSS_SCOPE],
    )
  ).rows;
  assert.deepEqual(
    Object.fromEntries(regions.map((r) => [r.province_code, r.n])),
    snap.manifest.region_counts,
  );
  const links = (
    await c.query(
      `SELECT d.source,d.disposition,count(*)::int AS n,count(s.poi_id)::int AS matched_source_links,
    count(*) FILTER (WHERE p.id IS NOT NULL AND p.province_code IS DISTINCT FROM d.province_code)::int AS wrong_region
    FROM dss_source_dispositions d
    LEFT JOIN pois p ON d.snapshot_id=p.snapshot_id AND d.wolfari_key=p.wolfari_key
    LEFT JOIN poi_sources s ON s.poi_id=p.id AND s.source=d.source AND s.source_id=d.source_id
    WHERE d.snapshot_id=$1 GROUP BY 1,2 ORDER BY 1,2`,
      [snap.id],
    )
  ).rows;
  for (const row of links) {
    assert.equal(row.wrong_region, 0);
    if (['accepted', 'merged'].includes(row.disposition))
      assert.equal(row.n, row.matched_source_links);
  }
  assert.equal(
    links.reduce((sum, r) => sum + r.n, 0),
    snap.manifest.inputs.dispositions.rows,
  );
  const snapshots = (
    await c.query(
      `SELECT snapshot_id,count(*)::int AS total,
   count(*) FILTER (WHERE province_code IS NULL OR province_code <> ALL($3))::int AS preserved,
   count(*) FILTER (WHERE province_code IS NULL)::int AS null_region
   FROM pois WHERE snapshot_id IN ($1,$2) GROUP BY snapshot_id ORDER BY snapshot_id`,
      params,
    )
  ).rows;
  const target = snapshots.find((r) => r.snapshot_id === snap.id),
    previous = snapshots.find((r) => r.snapshot_id === base);
  assert.equal(target.preserved, previous?.preserved ?? 0);
  assert.equal(target.null_region, previous?.null_region ?? 0);
  assert.equal(target.total, target.preserved + regions.reduce((s, r) => s + r.n, 0));
  const delta = (
    await c.query(
      `WITH a AS (SELECT wolfari_key FROM pois WHERE snapshot_id=$2 AND province_code=ANY($3)),
   n AS (SELECT wolfari_key FROM pois WHERE snapshot_id=$1 AND province_code=ANY($3))
   SELECT count(*) FILTER(WHERE a.wolfari_key IS NULL)::int AS added,
   count(*) FILTER(WHERE n.wolfari_key IS NULL)::int AS retired,
   count(*) FILTER(WHERE a.wolfari_key IS NOT NULL AND n.wolfari_key IS NOT NULL)::int AS retained
   FROM a FULL JOIN n USING(wolfari_key)`,
      params,
    )
  ).rows[0];
  const media = (
    await c.query(
      `WITH x AS (SELECT p.snapshot_id,p.wolfari_key,m.id FROM poi_media m JOIN pois p
   ON p.wolfari_key=m.golden_key AND p.snapshot_id IN ($1,$2)
   UNION SELECT p.snapshot_id,p.wolfari_key,m.id FROM poi_media m JOIN poi_sources s
   ON s.source='overture' AND s.source_id=m.gers_id JOIN pois p ON p.id=s.poi_id AND p.snapshot_id IN ($1,$2))
   SELECT count(*) FILTER (WHERE snapshot_id=$2)::int AS base_links,
   count(*) FILTER (WHERE snapshot_id=$1)::int AS candidate_links FROM x`,
      [snap.id, base],
    )
  ).rows[0];
  await c.query('COMMIT');
  const report = {
    verified_at: new Date().toISOString(),
    candidate_id: snap.id,
    version: snap.version,
    base_active_snapshot_id: base,
    is_active: false,
    inputs: snap.manifest.inputs,
    preservation_sha256: snap.manifest.preservation_sha256,
    snapshots,
    regions,
    links,
    scope_identity_delta: delta,
    media,
  };
  await writeFile(values.output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(
    JSON.stringify({
      id: snap.id,
      status: 'complete',
      total: target.total,
      scope: target.total - target.preserved,
      dispositions: snap.manifest.inputs.dispositions.rows,
    }),
  );
} finally {
  await c.end();
}
