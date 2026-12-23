import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { mkdir, readFile } from 'node:fs/promises';
import { readEnv, root } from '../../config.mjs';
import { connectTravel, DEFAULT_ENV } from '../poi-db.mjs';
import { readJson, saveJson, sha } from './discover.mjs';

export const scope = Object.freeze({
  '01': 8348,
  22: 849,
  31: 1787,
  46: 1114,
  48: 2441,
  79: 11553,
});
export const version = 'golden-overture-vn-2026-10-21.0-20261218';
export const regions = Object.keys(scope).sort();
export const total = Object.values(scope).reduce((n, v) => n + v, 0);
const require = createRequire(import.meta.url);

export function assertDevelopment(env) {
  const u = new URL(env.DATABASE_URL);
  if (
    !['postgres:', 'postgresql:'].includes(u.protocol) ||
    u.host !== '127.0.0.1:5432' ||
    u.pathname !== '/travel_db' ||
    u.search ||
    u.hash ||
    env.NODE_ENV !== 'development' ||
    env.MINIO_ENDPOINT !== '127.0.0.1:9000'
  )
    throw new Error('Only the loopback development travel_db and MinIO are supported');
}

export async function localServices() {
  const env = await readEnv(DEFAULT_ENV);
  assertDevelopment(env);
  const { Client } = require('minio');
  const minio = new Client({
    endPoint: '127.0.0.1',
    port: 9000,
    useSSL: false,
    accessKey: env.MINIO_ACCESS_KEY,
    secretKey: env.MINIO_SECRET_KEY,
  });
  const db = await connectTravel(env.DATABASE_URL, { statementTimeout: '5min' });
  return { db, minio };
}

export async function snapshot(db) {
  const active = await db.query('SELECT id,version FROM poi_snapshots WHERE is_active');
  if (active.rowCount !== 1 || active.rows[0].version !== version)
    throw new Error('Active snapshot differs from the six-region report');
  return active.rows[0];
}

export function assertScope(pois) {
  const taxonomy = require(resolve(root, 'packages/common/dist/poi-taxonomy.js'))
    .POI_SEARCH_CATEGORIES.tourism;
  const counts = Object.fromEntries(regions.map((r) => [r, 0]));
  const keys = new Set();
  for (const p of pois) {
    if (
      !Object.hasOwn(scope, p.province_code) ||
      !taxonomy.includes(p.category) ||
      !p.key ||
      keys.has(p.key) ||
      !Number.isFinite(p.latitude) ||
      !Number.isFinite(p.longitude) ||
      (p.kind === 'golden'
        ? p.tier > 3 || p.key !== p.wolfari_key
        : p.tier <= 3 || p.kind !== 'overture' || p.gers?.[0] !== p.key)
    )
      throw new Error('Missing, repeated or out-of-scope POI');
    keys.add(p.key);
    counts[p.province_code]++;
  }
  if (regions.some((r) => counts[r] !== scope[r]))
    throw new Error('Per-region counts differ from the pinned report');
  return counts;
}

export async function verifyInput(dir) {
  const run = await readJson(dir, 'run.json');
  const raw = await readFile(resolve(dir, 'pois.json'));
  if (sha(raw) !== run.input_sha256 || run.snapshot !== version || run.groups !== 'tourism')
    throw new Error('Input changed, use a new batch');
  const pois = JSON.parse(raw);
  assertScope(pois);
  return { pois, run };
}

export async function prepare(dir) {
  await mkdir(dir, { recursive: true });
  const { db } = await localServices();
  try {
    const active = await snapshot(db);
    const categories = require(resolve(root, 'packages/common/dist/poi-taxonomy.js'))
      .POI_SEARCH_CATEGORIES.tourism;
    const { rows: pois } = await db.query(
      'SELECT p.wolfari_key,p.id,p.tier,p.name_vi,p.name_en,p.aliases,p.category,' +
        'p.latitude::float8 AS latitude,p.longitude::float8 AS longitude,p.coord_pileup,p.province_code,p.popularity,' +
        's.gers,s.osm_ref,CASE WHEN p.tier<=3 THEN p.wolfari_key ELSE s.gers[1] END AS key,' +
        "CASE WHEN p.tier<=3 THEN 'golden' ELSE 'overture' END AS kind " +
        "FROM pois p CROSS JOIN LATERAL (SELECT array_agg(source_id ORDER BY source_id) FILTER (WHERE source='overture') AS gers," +
        "max(source_id) FILTER (WHERE source='osm') AS osm_ref FROM poi_sources WHERE poi_id=p.id) s " +
        'WHERE p.snapshot_id=$1 AND p.province_code=ANY($2) AND p.category=ANY($3) ORDER BY p.tier,p.province_code,p.wolfari_key',
      [active.id, regions, categories],
    );
    const counts = assertScope(pois);
    const input_sha256 = sha(JSON.stringify(pois));
    const previous = await readJson(dir, 'run.json', null);
    if (previous && (previous.input_sha256 !== input_sha256 || previous.snapshot_id !== active.id))
      throw new Error('Run already pinned to different POIs');
    const prior = (await db.query('SELECT id,is_active FROM poi_media_batches ORDER BY id')).rows;
    const manifest = previous ?? {
      pipeline: 'dss6-local-v1',
      snapshot: active.version,
      snapshot_id: active.id,
      input_sha256,
      counts,
      groups: 'tourism',
      tiers: 'all',
      pulled_at: new Date().toISOString(),
      prior,
    };
    await saveJson(dir, 'pois.json', pois);
    await saveJson(dir, 'run.json', manifest);
    console.log('Scope', counts, input_sha256);
  } finally {
    await db.end();
  }
}

// A local optional source. No PBF re-import and no writes to the DSS catalog.
export async function osmTags(dir) {
  const path = resolve(root, '.local/dss/artifacts/data/run-04/stage.duckdb');
  const { stat } = await import('node:fs/promises');
  if (
    !(await stat(path).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
      return null;
    }))
  )
    return console.log('Optional OSM stage absent');
  const { DuckDBInstance } = await import('@duckdb/node-api');
  const db = await DuckDBInstance.create(path, { access_mode: 'READ_ONLY' });
  const client = await db.connect();
  try {
    const rows = (
      await client.runAndReadAll(
        "SELECT i.source_id,i.name_vi,i.name_en,i.aliases,i.latitude,i.longitude,i.category,s.tags['wikidata'] AS wikidata," +
          "s.tags['wikipedia'] AS wiki,s.tags['wikimedia_commons'] AS commons,s.tags['image'] AS image " +
          'FROM osm_inputs i JOIN osm_selected s USING(source_id) WHERE i.latitude IS NOT NULL AND i.longitude IS NOT NULL AND ' +
          "(s.previous_key IS NOT NULL OR s.tags['wikidata'] IS NOT NULL OR s.tags['wikipedia'] IS NOT NULL OR s.tags['wikimedia_commons'] IS NOT NULL OR s.tags['image'] LIKE '%wikimedia.org%')",
      )
    ).getRowObjectsJS();
    await saveJson(dir, 'osm-raw.json', rows);
    console.log('OSM records', rows.length);
  } finally {
    client.closeSync();
    db.closeSync();
  }
}
