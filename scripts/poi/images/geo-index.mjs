#!/usr/bin/env node
// Build a Commons file index near DSS POIs. No DB or photo writes.
// node scripts/poi/images/geo-index.mjs --input <run>/pois.json --out <run>/geo --date YYYYMMDD
// A dated compressed dump is verified before any candidate is published. The smaller Action API
// replies are cached separately. A rerun needs no new download for completed batches.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { createGunzip } from 'node:zlib';
import { distanceMeters, matchRadius } from './lib.mjs';
import { COMMONS_API, createHttp, mediawiki, USER_AGENT } from './http.mjs';

const REGIONS = ['01', '22', '31', '46', '48', '79'];
const MAX_BYTES = 1_500_000_000;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJSON = async (file) => JSON.parse(await readFile(file, 'utf8'));
async function save(file, value) {
  const tmp = file + '.' + process.pid + '.tmp';
  await writeFile(tmp, JSON.stringify(value));
  await rename(tmp, file);
}

// Only the existing matchRadius is used. Padding each point into all cells its radius can touch
// avoids missing a file across a tile boundary. 100 km/degree is conservative throughout Vietnam.
export function poiIndex(pois) {
  if (!Array.isArray(pois) || !pois.length) throw new Error('Expected a nonempty POI list');
  const bins = new Map();
  const cell = (v) => Math.floor(v * 100);
  for (const p of pois) {
    const { latitude: lat, longitude: lon } = p;
    if (
      !REGIONS.includes(p.province_code) ||
      !p.key ||
      !(
        Number.isFinite(lat) &&
        lat >= 8 &&
        lat <= 24 &&
        Number.isFinite(lon) &&
        lon >= 102 &&
        lon <= 111
      )
    )
      throw new Error('POI outside the six-region catalogue or missing key/coordinates');
    if (p.coord_pileup) continue;
    const radius = matchRadius(p.category);
    const pad = radius / 100_000;
    for (let y = cell(lat - pad); y <= cell(lat + pad); y++) {
      for (let x = cell(lon - pad); x <= cell(lon + pad); x++) {
        const id = y * 100_000 + x;
        if (!bins.has(id)) bins.set(id, []);
        bins.get(id).push({ p, radius });
      }
    }
  }
  return (lat, lon) => {
    let nearest;
    let distance = Infinity;
    for (const { p, radius } of bins.get(cell(lat) * 100_000 + cell(lon)) ?? []) {
      const d = distanceMeters(p.latitude, p.longitude, lat, lon);
      if (d <= radius && d < distance) {
        nearest = p;
        distance = d;
      }
    }
    return nearest; // Scheduling only. A camera location is never sufficient evidence of identity.
  };
}

function* interleave(groups) {
  let active = groups.filter((g) => g.length);
  for (let i = 0; active.length; i++) {
    for (const group of active) yield group[i];
    active = active.filter((g) => i + 1 < g.length);
  }
}

// Read only tuple prefixes. SQL is data and is never executed. Use primary Earth coordinates,
// matching the direct GeoSearch source. The location key only balances title lookup across POIs.
export async function nearbyPages(chunks, pois) {
  const nearest = poiIndex(pois);
  const groups = new Map(REGIONS.map((r) => [r, new Map()]));
  const seen = new Set();
  let rest = '',
    header = '',
    inserts = 0;
  const extract = (lines) => {
    if (!inserts) {
      header += lines.slice(0, 8192);
      if (header.includes('INSERT INTO ')) {
        if (
          !/CREATE TABLE .geo_tags. \(\s*.gt_id. [^,]+,\s*.gt_page_id. [^,]+,\s*.gt_globe. [^,]+,\s*.gt_primary. [^,]+,\s*.gt_lat. decimal\(11,8\) [^,]+,\s*.gt_lon. decimal\(11,8\)/.test(
            header,
          )
        )
          throw new Error('Unexpected geo_tags schema');
        inserts++;
        header = '';
      } else if (header.length > 16384) throw new Error('Missing geo_tags schema');
    }
    // Restrict the regex to latitudes/longitudes covering the six regions before allocating rows.
    const pattern = /\(\d+,(\d+),'earth',1,((?:[89]|1\d|2[0-4])\.\d+),(1(?:0[2-9]|1[01])\.\d+),/g;
    for (const [, id, y, x] of lines.matchAll(pattern)) {
      const lat = Number(y),
        lon = Number(x),
        pageid = Number(id);
      const poi = nearest(lat, lon);
      if (!poi || seen.has(pageid)) continue;
      seen.add(pageid);
      const region = groups.get(poi.province_code);
      if (!region.has(poi.key)) region.set(poi.key, []);
      region.get(poi.key).push({ pageid, lat, lon });
    }
  };
  for await (const chunk of chunks) {
    const text = rest + chunk.toString('latin1');
    const end = text.lastIndexOf('\n') + 1;
    extract(text.slice(0, end));
    rest = text.slice(end);
    if (rest.length > 8 * 1024 * 1024) throw new Error('Oversized GeoData record');
  }
  extract(rest);
  if (!inserts || !seen.size) throw new Error('No usable Commons geo_tags rows');
  const regions = [...groups.values()].map((region) => [
    ...interleave([...region.values()].map((rows) => rows.reverse())),
  ]);
  return [...interleave(regions)];
}

function locatedRows(pages, titles, include) {
  const byId = new Map(titles.map((r) => [r.pageid, r]));
  return pages.flatMap(({ pageid, lat, lon }) => {
    const row = byId.get(pageid);
    if (!row || row.redirect || row.missing || !include(row)) return [];
    return [{ title: row.title, lat, lon }];
  });
}

export function fileRows(pages, titles) {
  return locatedRows(
    pages,
    titles,
    (row) => row.ns === 6 && /^File:.+\.(jpe?g|png|tiff?|webp)$/i.test(row.title),
  );
}

// A nearby category is a discovery hint, never an image or a verified place identity.
function categoryRows(pages, titles) {
  return locatedRows(pages, titles, (row) => row.ns === 14 && /^Category:[^|]+$/u.test(row.title));
}

async function byteLength(path) {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
}

// Only a dated, completed release from Wikimedia. Resume a partial download if the server
// confirms the exact range. The provider digest binds the entire file, including resumed bytes.
async function download(out, date) {
  if (!/^\d{8}$/.test(date)) throw new Error('Expected --date YYYYMMDD');
  const base = 'https://dumps.wikimedia.org/commonswiki/' + date + '/';
  const filename = 'commonswiki-' + date + '-geo_tags.sql.gz';
  const meta = resolve(out, 'dumpstatus-' + date + '.json');
  const path = resolve(out, filename);
  const headers = { 'User-Agent': USER_AGENT };
  if (!(await byteLength(meta))) {
    const res = await fetch(base + 'dumpstatus.json', {
      headers,
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error('Wikimedia release status HTTP ' + res.status);
    const job = (await res.json()).jobs?.geotagstable;
    if (job?.status !== 'done') throw new Error('GeoData release not yet complete');
    await save(meta, job);
  }
  const job = await readJSON(meta);
  const entry = job.files?.[filename];
  if (
    job.status !== 'done' ||
    !Number.isSafeInteger(entry?.size) ||
    entry.size <= 0 ||
    entry.size > MAX_BYTES ||
    !/^[a-f0-9]{40}$/.test(entry.sha1)
  )
    throw new Error('Missing or unsupported Commons GeoData release');
  const size = await byteLength(path);
  if (size < entry.size) {
    if (size) headers.Range = 'bytes=' + size + '-';
    const response = await fetch(base + filename, {
      headers,
      signal: AbortSignal.timeout(1800_000),
    });
    const expected = 'bytes ' + size + '-' + (entry.size - 1) + '/' + entry.size;
    if (
      response.status !== (size ? 206 : 200) ||
      (size && response.headers.get('content-range') !== expected) ||
      Number(response.headers.get('content-length')) !== entry.size - size
    )
      throw new Error('Unexpected Wikimedia download response HTTP ' + response.status);
    await pipeline(response.body, createWriteStream(path, { flags: size ? 'a' : 'wx' }));
  }
  if ((await byteLength(path)) !== entry.size) throw new Error('GeoData size mismatch');
  return { path, sha1: entry.sha1, bytes: entry.size };
}

export async function scanDump(dump, pois) {
  const digest = createHash('sha1');
  let pages;
  await pipeline(
    createReadStream(dump.path),
    async function* (source) {
      for await (const chunk of source) {
        digest.update(chunk);
        yield chunk;
      }
    },
    createGunzip({ chunkSize: 512 * 1024 }),
    async (source) => {
      pages = await nearbyPages(source, pois);
    },
  );
  if (digest.digest('hex') !== dump.sha1) throw new Error('GeoData checksum mismatch');
  return pages;
}

export async function resolveTitles(http, pages, onProgress) {
  const rows = new Map();
  const categories = new Map();
  for (let i = 0; i < pages.length; i += 50) {
    const batch = pages.slice(i, i + 50);
    const [body] = await mediawiki(
      http,
      COMMONS_API,
      {
        action: 'query',
        pageids: batch.map((page) => page.pageid).join('|'),
        prop: 'info',
      },
      { max: 1, gapMs: 1500 },
    );
    const titles = body.query?.pages;
    if (
      !Array.isArray(titles) ||
      body.continue ||
      body.warnings ||
      !batch.every((p) => titles.some((t) => t.pageid === p.pageid))
    )
      throw new Error('Incomplete Commons title response at page offset ' + i);
    for (const row of fileRows(batch, titles)) rows.set(row.title, row);
    for (const row of categoryRows(batch, titles)) categories.set(row.title, row);
    if ((i / 50) % 5 === 0 || i + batch.length === pages.length)
      await onProgress([...rows.values()], i + batch.length, [...categories.values()]);
  }
  return [...rows.values()];
}

async function main() {
  const {
    values: { input, out, date },
  } = parseArgs({
    options: { input: { type: 'string' }, out: { type: 'string' }, date: { type: 'string' } },
  });
  if (!input || !out || !date || !process.env.POI_IMAGES_USER_AGENT?.trim())
    throw new Error(
      'Set POI_IMAGES_USER_AGENT with contact details and pass --input <pois.json> --out <geo> --date YYYYMMDD',
    );
  await mkdir(out, { recursive: true });
  const raw = await readFile(input);
  const pois = JSON.parse(raw);
  poiIndex(pois);
  const dump = await download(out, date);
  const fingerprint = sha(raw) + ':' + dump.sha1;
  const pageFile = resolve(out, 'pages.json');
  const scanFile = resolve(out, 'scan.json');
  const stamp = (await byteLength(scanFile)) ? await readJSON(scanFile) : null;
  let pages;
  if (
    stamp?.fingerprint === fingerprint &&
    (await byteLength(pageFile)) &&
    sha(await readFile(pageFile)) === stamp.pages_sha256
  ) {
    pages = await readJSON(pageFile);
  } else {
    pages = await scanDump(dump, pois);
    await save(pageFile, pages);
    await save(scanFile, {
      date,
      fingerprint,
      pages_sha256: sha(JSON.stringify(pages)),
      pages: pages.length,
    });
  }
  console.log('GeoData pages:', pages.length);
  const http = createHttp(resolve(out, 'titles-cache'), { log: console.log });
  const progress = resolve(out, 'progress.json');
  const prior = (await byteLength(progress)) ? await readJSON(progress) : null;
  await resolveTitles(http, pages, async (rows, processed, categories) => {
    // During replay leave the most recent durable index available to concurrent local readers.
    if (prior?.fingerprint === fingerprint && processed < prior.processed) return;
    await save(resolve(out, 'files.json'), rows);
    await save(resolve(out, 'categories.json'), categories);
    const state = {
      date,
      fingerprint,
      processed,
      total: pages.length,
      files: rows.length,
      categories: categories.length,
      complete: processed === pages.length,
      stats: http.stats,
      updated_at: new Date().toISOString(),
    };
    await save(progress, state);
    console.log(JSON.stringify(state));
  });
}

if (import.meta.main) await main();
