#!/usr/bin/env node
// node scripts/poi/images/entities.mjs .local/poi/images/<run>
// Collect candidates only. lib.mjs still decides identity, content suitability and licence.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHttp } from './http.mjs';
import { cellsFor, distanceMeters, exactNameRadius, sameName } from './lib.mjs';

const REGIONS = new Set(['01', '22', '31', '46', '48', '79']);

// A locality name inside a POI name is not evidence that the city's lead image shows
// that attraction. Based on the P31 labels returned by Wikidata wbgetentities.
const ADMINISTRATIVE_TYPES = new Set([
  // Vietnamese communes, wards, districts, towns, municipalities and provinces.
  'Q2389082',
  'Q687188',
  'Q2582669',
  'Q1070942',
  'Q6644510',
  'Q2112349',
  'Q3249005',
  'Q97166215',
  'Q1381899',
  'Q2824648',
  'Q12357832',
  // Former administrative divisions, capitals and cities, including port/border cities.
  'Q64515521',
  'Q142386757',
  'Q10831631',
  'Q10831626',
  'Q19953632',
  'Q129268952',
  'Q27554677',
  'Q108178728',
  'Q515',
  'Q1549591',
  'Q51929311',
  'Q174844',
  'Q2264924',
  'Q902814',
  // Other administrative units, toponyms, neighbourhoods and ecclesiastical jurisdictions.
  'Q56061',
  'Q15284',
  'Q3957',
  'Q7884789',
  'Q123705',
  'Q2983893',
  'Q3146899',
  'Q665487',
]);

export function isAdministrativeEntity(item) {
  // Retain mixed-use places (e.g. Tuần Châu = ward + island, Cố đô Huế = city + heritage).
  const types = item?.p31;
  return (
    Array.isArray(types) &&
    types.length > 0 &&
    types.every((type) => ADMINISTRATIVE_TYPES.has(type))
  );
}

// Keep the common P18 route separate from the optional Wikipedia/Commons-only expansion.
// 1° cells give a small number of serial, cacheable WDQS requests even for dense cities.
export function entityQuery({ minLon, minLat, maxLon, maxLat }, fallback) {
  return `SELECT ?item ?coord ?image ?label_vi ?label_en ?p31 ?alias ?cat ?wiki_vi ?wiki_en WHERE {
  SERVICE wikibase:box { ?item wdt:P625 ?coord .
    bd:serviceParam wikibase:cornerSouthWest "Point(${minLon} ${minLat})"^^geo:wktLiteral .
    bd:serviceParam wikibase:cornerNorthEast "Point(${maxLon} ${maxLat})"^^geo:wktLiteral . }
  ${fallback ? 'FILTER NOT EXISTS { ?item wdt:P18 [] }' : '?item wdt:P18 ?image .'}
  OPTIONAL { ?item rdfs:label ?label_vi FILTER(LANG(?label_vi) = "vi") }
  OPTIONAL { ?item rdfs:label ?label_en FILTER(LANG(?label_en) = "en") }
  OPTIONAL { ?item wdt:P31 ?p31 }
  OPTIONAL { ?item skos:altLabel ?alias FILTER(LANG(?alias) IN ("vi", "en")) }
  OPTIONAL { ?item wdt:P373 ?cat }
  OPTIONAL { ?wiki_vi schema:about ?item ; schema:isPartOf <https://vi.wikipedia.org/> }
  OPTIONAL { ?wiki_en schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }${fallback ? '\n  FILTER(BOUND(?cat) || BOUND(?wiki_vi) || BOUND(?wiki_en))' : ''}
}`;
}

function title(uri, prefix) {
  if (!uri?.startsWith(prefix)) return undefined;
  try {
    const text = decodeURIComponent(uri.slice(prefix.length)).replace(/_/g, ' ').trim();
    return text && !/[|\u0000-\u001f]/u.test(text) ? text : undefined;
  } catch {
    return undefined;
  }
}

function appendUnique(values, value) {
  if (value && !values.includes(value)) values.push(value);
}

// WDQS returns the Cartesian product of aliases, types and images. Keep each only once.
export function parseEntities(body) {
  const rows = body?.results?.bindings;
  if (!Array.isArray(rows)) throw new Error('Invalid Wikidata response');
  const items = new Map();
  for (const row of rows) {
    const qid = /\/entity\/(Q\d+)$/.exec(row.item?.value)?.[1];
    const point = /^Point\(([-\d.]+) ([-\d.]+)\)$/.exec(row.coord?.value);
    const longitude = Number(point?.[1]);
    const latitude = Number(point?.[2]);
    const label_vi = row.label_vi?.value;
    const label_en = row.label_en?.value;
    if (
      !qid ||
      !(Math.abs(longitude) <= 180 && Math.abs(latitude) <= 90) ||
      !(label_vi || label_en)
    )
      continue;
    const item = items.get(qid) ?? {
      qid,
      longitude,
      latitude,
      label_vi,
      label_en,
      aliases: [],
      p31: [],
      images: [],
      commons_category: row.cat?.value,
      wiki_vi: title(row.wiki_vi?.value, 'https://vi.wikipedia.org/wiki/'),
      wiki_en: title(row.wiki_en?.value, 'https://en.wikipedia.org/wiki/'),
    };
    appendUnique(item.aliases, row.alias?.value);
    appendUnique(item.p31, /\/entity\/(Q\d+)$/.exec(row.p31?.value)?.[1]);
    const image = title(
      row.image?.value?.replace(/^http:/, 'https:'),
      'https://commons.wikimedia.org/wiki/Special:FilePath/',
    );
    if (image) {
      item.p18 ??= 'File:' + image;
      appendUnique(item.images, 'File:' + image);
    }
    items.set(qid, item);
  }
  return [...items.values()].filter((i) => i.p18 || i.commons_category || i.wiki_vi || i.wiki_en);
}

function searchArea(pois) {
  if (!Array.isArray(pois) || !pois.length) throw new Error('Expected non-empty pois.json');
  const corners = [];
  const nearby = new Map();
  const centroids = [];
  for (const poi of pois) {
    const { longitude, latitude } = poi;
    if (
      !REGIONS.has(poi.province_code) ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < 8 ||
      latitude > 24 ||
      longitude < 102 ||
      longitude > 110
    ) {
      throw new Error('Unexpected DSS region or coordinates');
    }
    // In the six regions 0.05° spans at least 5 km on both axes. Include neighbours
    // across a degree boundary, then prune geographically unrelated entities below.
    const margin = exactNameRadius(poi.category) / 100_000;
    for (const dx of [-margin, margin]) {
      for (const dy of [-margin, margin])
        corners.push({ longitude: longitude + dx, latitude: latitude + dy });
    }
    const cell = Math.floor(longitude * 10) + ':' + Math.floor(latitude * 10);
    if (!nearby.has(cell)) nearby.set(cell, []);
    nearby.get(cell).push(poi);
    if (poi.coord_pileup) centroids.push(poi);
  }
  const contains = (item) => {
    const { longitude, latitude } = item;
    const close = (p, metres) =>
      distanceMeters(p.latitude, p.longitude, latitude, longitude) <= metres;
    const x = Math.floor(longitude * 10);
    const y = Math.floor(latitude * 10);
    for (let i = x - 1; i <= x + 1; ++i) {
      for (let j = y - 1; j <= y + 1; ++j) {
        if (nearby.get(i + ':' + j)?.some((poi) => close(poi, 5000))) return true;
      }
    }
    const labels = [item.label_vi, item.label_en, ...item.aliases];
    return centroids.some((poi) => close(poi, 50_000) && sameName(poi, labels));
  };
  return { cells: cellsFor(corners, 1), contains };
}

export async function collectEntities(pois, http, report = () => {}) {
  const { cells, contains } = searchArea(pois);
  const items = new Map();
  const progress = [];
  for (const fallback of [false, true]) {
    for (const cell of cells) {
      const parsed = parseEntities(await http.sparql(entityQuery(cell, fallback)));
      for (const item of parsed) {
        if (!items.has(item.qid) && contains(item)) items.set(item.qid, item);
      }
      progress.push({
        cell,
        source: fallback ? 'wiki' : 'p18',
        received: parsed.length,
        keptTotal: items.size,
      });
      await report(progress, cells.length * 2);
    }
  }
  return { items: [...items.values()], progress };
}

async function publish(file, value) {
  const tmp = file + '.' + process.pid + '.tmp';
  await writeFile(tmp, JSON.stringify(value));
  await rename(tmp, file);
}

export async function runEntities(work, log = console.log) {
  if (!process.env.POI_IMAGES_USER_AGENT?.trim())
    throw new Error('Set POI_IMAGES_USER_AGENT with contact details');
  const dir = resolve(work, 'entities');
  await mkdir(dir, { recursive: true });
  const input = await readFile(resolve(work, 'pois.json'), 'utf8');
  const inputSha256 = createHash('sha256').update(input).digest('hex');
  const http = createHttp(resolve(dir, 'cache'), { log });
  const { items, progress } = await collectEntities(
    JSON.parse(input),
    http,
    async (done, total) => {
      log(`Wikidata ${done.length}/${total} · ${done.at(-1).keptTotal} items`);
      await publish(resolve(dir, 'progress.json'), {
        inputSha256,
        done,
        total,
        updatedAt: new Date().toISOString(),
      });
    },
  );
  // Never replace a complete item file with a partial fetch after timeout or maxlag.
  await publish(resolve(dir, 'items.json'), items);
  const summary = {
    inputSha256,
    completedAt: new Date().toISOString(),
    queries: progress.length,
    items: items.length,
    withP18: items.filter((item) => item.p18).length,
    http: http.stats,
  };
  await publish(resolve(dir, 'summary.json'), summary);
  return summary;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 3)
    throw new Error('Usage: node scripts/poi/images/entities.mjs <run-dir>');
  console.log(await runEntities(process.argv[2]));
}
