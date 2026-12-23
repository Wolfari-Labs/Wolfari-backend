#!/usr/bin/env node
// POI-HOURS: merges collected rows into data/poi/curation/hours.csv, one row per place. A row from a
// better source replaces a weaker one; rows of an equal source are replaced by the newer file.
// Usage: node scripts/poi/curation/hours-merge.mjs [--force <wolfari_key>]... <rows.csv>...
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { root } from '../../config.mjs';
import { parseCsv, serializeCsv } from '../csv.mjs';
import { HOURS_HEADER, HOURS_SOURCES, hoursRows, saneWebsiteRow } from './hours.mjs';

const { values: { force }, positionals } = parseArgs({ allowPositionals: true, options: { force: { type: 'string', multiple: true, default: [] } } });
const FILE = resolve(root, 'data/poi/curation/hours.csv');
const read = async (file) => parseCsv(await readFile(file, 'utf8')).records;
const rows = new Map((await read(FILE).catch(() => [])).map((row) => [row.wolfari_key, row]));
let dropped = 0;
for (const file of positionals) for (const row of await read(file)) {
  if (row.source === 'website' && !saneWebsiteRow(row)) { dropped++; continue; }
  const old = rows.get(row.wolfari_key);
  if (!old || force.includes(row.wolfari_key) || HOURS_SOURCES.indexOf(row.source) <= HOURS_SOURCES.indexOf(old.source)) rows.set(row.wolfari_key, row);
}
const list = [...rows.values()].sort((a, b) => (a.wolfari_key < b.wolfari_key ? -1 : 1));
hoursRows(list, []); // every row must be readable
await writeFile(FILE, serializeCsv(HOURS_HEADER, list));
console.log(JSON.stringify({ rows: list.length, dropped, ...Object.fromEntries(HOURS_SOURCES.map((s) => [s, list.filter((r) => r.source === s).length])) }));
