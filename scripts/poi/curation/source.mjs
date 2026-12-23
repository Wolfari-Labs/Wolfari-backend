// POI-CURATION: read-only inputs. Tourism rows of the active snapshot with their accepted photos and
// external links, plus the Overture fields the loader did not keep (category path, contacts).
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { root } from '../../config.mjs';
import { isMisfiledWorship } from './rules.mjs';

export function tourismCodes() {
  try {
    return createRequire(import.meta.url)(resolve(root, 'packages/common/dist/poi-taxonomy.js'))
      .POI_SEARCH_CATEGORIES.tourism;
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    throw new Error('Thiếu packages/common/dist; chạy corepack pnpm --filter @wolfari/common build rồi chạy lại.');
  }
}

export async function activeInputs(client) {
  const snapshot = (await client.query('SELECT id, version FROM poi_snapshots WHERE is_active')).rows[0];
  if (!snapshot) throw new Error('Không có snapshot POI active.');
  const batch = (await client.query('SELECT id FROM poi_media_batches WHERE is_active')).rows[0];
  if (!batch) throw new Error('Không có batch ảnh active.');
  return { snapshot, batch: batch.id };
}

/** Rows for the given keys, or every tourism row when `keys` is omitted. Sorted by key. */
export async function readRows(client, { snapshot, batch }, { keys } = {}) {
  const { rows } = await client.query(
    `SELECT p.wolfari_key AS key, p.tier, p.name_vi, p.name_en, p.aliases, p.category,
       p.latitude::float8 AS latitude, p.longitude::float8 AS longitude, p.province_code AS province,
       p.address, p.confidence::float8 AS confidence, p.coord_pileup, p.coord_verified,
       p.typical_duration_min, p.opening_hours, p.hours_verified,
       lower(unaccent(p.name_vi)) AS sql_folded,
       ARRAY(SELECT s.source_id FROM poi_sources s
             WHERE s.poi_id = p.id AND s.source = 'overture' ORDER BY 1) AS gers
     FROM pois p WHERE p.snapshot_id = $1 AND p.discoverable
       AND ${keys ? 'p.wolfari_key = ANY($2::text[])' : 'p.category = ANY($2::text[])'}`,
    [snapshot.id, keys ?? [...tourismCodes()]],
  );
  const byKey = new Map(rows.map((row) => [row.key, { ...row, photos: [], links: {} }]));
  // Photos and links are keyed by golden key or by any Overture id merged into the record.
  const owned = (table, columns) => `SELECT p.wolfari_key AS key, ${columns}
     FROM ${table} t JOIN poi_sources s ON s.source = 'overture' AND s.source_id = t.gers_id
     JOIN pois p ON p.id = s.poi_id AND p.snapshot_id = $1 WHERE t.batch_id = $2
     UNION ALL SELECT p.wolfari_key, ${columns}
     FROM ${table} t JOIN pois p ON p.snapshot_id = $1 AND p.wolfari_key = t.golden_key WHERE t.batch_id = $2`;
  const photos = await client.query(
    `SELECT key, role, sha256, match_method, source_url FROM (${owned('poi_media', 't.role, t.rank, t.status, t.sha256, t.match_method, t.source_url')}) m
     WHERE status = 'accepted' ORDER BY key, role DESC, rank, sha256`, [snapshot.id, batch]);
  for (const { key, ...photo } of photos.rows) byKey.get(key)?.photos.push(photo);
  const links = await client.query(
    `SELECT * FROM (${owned('poi_entity_links', 't.scheme, t.value')}) l ORDER BY 1, 2, 3`, [snapshot.id, batch]);
  for (const { key, scheme, value } of links.rows) {
    const target = byKey.get(key)?.links;
    if (target && !(target[scheme] ??= []).includes(value)) target[scheme].push(value);
  }
  return [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
}

/** Worship places filed outside the tourism group, marked `misfiled_worship`. */
export async function readMisfiledWorship(client, inputs, compiled) {
  const { rows } = await client.query(
    `SELECT wolfari_key AS key, name_vi FROM pois
     WHERE snapshot_id = $1 AND discoverable AND category <> ALL($2::text[])`, [inputs.snapshot.id, [...tourismCodes()]]);
  const keys = rows.filter((row) => isMisfiledWorship(row.name_vi, compiled)).map((row) => row.key);
  return (await readRows(client, inputs, { keys })).map((row) => ({ ...row, misfiled_worship: true }));
}

/** Adds `source` = { path, basic, website, phone, social, brand } from the raw Overture extract. */
export async function attachOverture(rows, parquet) {
  if (!existsSync(parquet)) throw new Error(`Không có Parquet nguồn ${parquet}; truyền --parquet <tệp>.`);
  const db = await (await DuckDBInstance.create(':memory:', { threads: '4', memory_limit: '1GB' })).connect();
  try {
    await db.run('CREATE TABLE wanted(id VARCHAR)');
    const appender = await db.createAppender('wanted');
    const owner = new Map();
    for (const row of rows)
      for (const id of row.gers.length ? [row.key.startsWith('ov-') ? row.key.slice(3) : row.gers[0]] : []) {
        owner.set(id, row);
        appender.appendVarchar(id);
        appender.endRow();
      }
    appender.closeSync();
    const reader = await db.runAndReadAll(
      `SELECT r.id, array_to_string(r.taxonomy.hierarchy, '>') AS path, r.basic_category AS basic,
         r.websites[1] AS website, r.phones[1] AS phone, r.socials[1] AS social, r.brand.names."primary" AS brand
       FROM read_parquet(${`'${resolve(parquet).replaceAll('\\', '/').replaceAll("'", "''")}'`}) r
       SEMI JOIN wanted USING (id)`,
    );
    for (const { id, ...source } of reader.getRowObjects()) owner.get(id).source = source;
    for (const row of rows) row.source ??= {};
  } finally {
    db.closeSync();
  }
  return rows;
}

export function sha256File(path) {
  return new Promise((done, fail) => {
    const hash = createHash('sha256');
    createReadStream(path).on('data', (chunk) => hash.update(chunk)).on('error', fail)
      .on('end', () => done(hash.digest('hex')));
  });
}
