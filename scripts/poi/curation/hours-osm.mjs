#!/usr/bin/env node
// POI-HOURS: opening hours that OpenStreetMap records for places of the catalogue. Offline: reads a
// pinned .osm.pbf and the active snapshot, and writes the "openstreetmap" rows of hours.csv.
// Usage: node scripts/poi/curation/hours-osm.mjs --pbf <file> [--env <travel .env>] [--dry]
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { DuckDBInstance } from '@duckdb/node-api';
import { root } from '../../config.mjs';
import { parseCsv, serializeCsv } from '../csv.mjs';
import { DEFAULT_ENV, connectTravel, travelUrl } from '../poi-db.mjs';
import { HOURS_HEADER, implausible, matchScore, osmGroup, simplifyHours } from './hours.mjs';

const { values: args } = parseArgs({ options: {
  env: { type: 'string', default: DEFAULT_ENV }, pbf: { type: 'string' }, date: { type: 'string', default: '2026-11-21' }, dry: { type: 'boolean' },
} });
if (!args.pbf) throw new Error('Thiếu --pbf <tệp .osm.pbf>.');
const FILE = resolve(root, 'data/poi/curation/hours.csv');
const db = await (await DuckDBInstance.create(':memory:', { threads: '4', memory_limit: '3GB' })).connect();
await db.run('LOAD spatial; SET preserve_insertion_order=false');
const source = `ST_ReadOSM('${resolve(args.pbf).replaceAll('\\', '/').replaceAll("'", "''")}')`;
await db.run(`CREATE TABLE tagged AS SELECT kind::VARCHAR AS kind, id, tags, lat, lon, refs FROM ${source}
  WHERE tags IS NOT NULL AND tags['opening_hours'] IS NOT NULL AND coalesce(tags['name'], tags['brand']) IS NOT NULL`);
// An area is placed at the mean of its outline, close enough to match a name within 250 m.
await db.run(`CREATE TABLE line AS SELECT kind, id, unnest(refs) AS node FROM tagged WHERE kind = 'way'
  UNION ALL SELECT 'relation', m.id, unnest(w.refs) FROM (SELECT id, unnest(refs) AS way FROM tagged WHERE kind = 'relation') m
  JOIN (SELECT id, refs FROM ${source} WHERE kind = 'way') w ON w.id = m.way`);
await db.run(`CREATE TABLE centre AS SELECT l.kind, l.id, avg(n.lat) AS lat, avg(n.lon) AS lon FROM line l
  JOIN (SELECT id, lat, lon FROM ${source} WHERE kind = 'node') n ON n.id = l.node GROUP BY 1, 2`);
const places = (await db.runAndReadAll(`SELECT t.kind || '/' || t.id AS ref, coalesce(t.lat, c.lat)::DOUBLE AS lat, coalesce(t.lon, c.lon)::DOUBLE AS lon,
    t.tags['opening_hours'] AS raw, list_distinct(list_filter([t.tags['name'], t.tags['name:vi'], t.tags['name:en'], t.tags['alt_name'], t.tags['brand']], x -> x IS NOT NULL)) AS names,
    t.tags['amenity'] AS amenity, t.tags['tourism'] AS tourism, t.tags['historic'] AS historic, t.tags['leisure'] AS leisure, t.tags['shop'] AS shop
  FROM tagged t LEFT JOIN centre c ON c.kind = t.kind AND c.id = t.id WHERE coalesce(t.lat, c.lat) IS NOT NULL ORDER BY 1`)).getRowObjectsJson();
db.closeSync();

const usable = [];
let unread = 0;
for (const place of places) {
  const hours = simplifyHours(place.raw);
  if (hours) usable.push({ ...place, hours, group: osmGroup(place) });
  else unread++;
}
const client = await connectTravel(await travelUrl(args.env), { statementTimeout: '120s' });
const found = [];
for (let i = 0; i < usable.length; i += 500) {
  const batch = usable.slice(i, i + 500);
  const { rows } = await client.query(
    `SELECT o.i, p.wolfari_key AS key, p.name_vi, p.name_en, p.aliases, p.category, p.latitude::float8 AS latitude, p.longitude::float8 AS longitude
     FROM unnest($1::int[], $2::float8[], $3::float8[]) AS o(i, lat, lon)
     CROSS JOIN LATERAL (SELECT * FROM pois WHERE snapshot_id = (SELECT id FROM poi_snapshots WHERE is_active) AND discoverable
       AND latitude BETWEEN (o.lat - 0.0024)::numeric AND (o.lat + 0.0024)::numeric AND longitude BETWEEN (o.lon - 0.0025)::numeric AND (o.lon + 0.0025)::numeric) p`,
    [batch.map((_, n) => n), batch.map((p) => Number(p.lat)), batch.map((p) => Number(p.lon))]);
  for (const row of rows) {
    const place = batch[row.i];
    const match = matchScore(place, row);
    if (match) found.push({ place, row, ...match });
  }
}
await client.end();
// One record takes the hours of its best match. Several copies of one place may share an OSM object.
const best = new Map();
const rejected = [];
for (const item of found.sort((a, b) => b.score - a.score || a.meters - b.meters || (a.place.ref < b.place.ref ? -1 : 1))) {
  if (best.has(item.row.key)) continue;
  const why = implausible(item.place.hours, item.row.category);
  if (why) { rejected.push([why, item.row.category, item.row.name_vi, item.place.raw]); continue; }
  best.set(item.row.key, item);
}
const rows = [...best.values()].map(({ place, row, meters }) => ({
  wolfari_key: row.key, catalogue_name: row.name_vi, hours: place.hours, source: 'openstreetmap',
  reference: `${place.ref} (${Math.round(meters)} m)`, collected_on: args.date,
}));
console.log(JSON.stringify({ osm: places.length, unread, matched_records: rows.length, osm_used: new Set([...best.values()].map((x) => x.place.ref)).size, rejected: rejected.length }));
if (args.dry) {
  for (const item of rejected.slice(0, 40)) console.log(item.join(' | '));
  const weak = [...best.values()].sort((a, b) => a.score - b.score);
  for (const { place, row, score, meters } of [...weak.slice(0, 60), ...weak.filter((_, i) => i % 200 === 0)]) console.log(score.toFixed(2), Math.round(meters), row.category, row.name_vi, '<=', place.names.join(' / '), place.hours);
} else {
  const others = parseCsv(await readFile(FILE, 'utf8').catch(() => `${HOURS_HEADER.join(',')}\n`)).records.filter((row) => row.source !== 'openstreetmap');
  const taken = new Set(others.map((row) => row.wolfari_key));
  await writeFile(FILE, serializeCsv(HOURS_HEADER, [...others, ...rows.filter((row) => !taken.has(row.wolfari_key))].sort((a, b) => (a.wolfari_key < b.wolfari_key ? -1 : 1))));
}
