#!/usr/bin/env node
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  cellCircle,
  distanceMeters,
  fold,
  matchRadius,
  sameName,
  poiNames,
  semanticScore,
  mentionsName,
} from './lib.mjs';

const REGION_CODES = new Set(['01', '22', '31', '46', '48', '79']);
const api = 'https://vi.wikipedia.org/w/api.php';
const readJSON = async (file) => JSON.parse(await readFile(file, 'utf8'));
async function save(file, data) {
  const temp = file + '.' + process.pid + '.tmp';
  await writeFile(temp, JSON.stringify(data));
  await rename(temp, file);
}

// A 0.105-degree square has a half diagonal below 8.3 km in Vietnam. Even a
// 1500-metre area match therefore fits inside the 10 km API search radius.
export function searchCentres(pois, minCount = 25) {
  const cells = new Map();
  const step = 0.105;
  for (const p of pois) {
    if (!located(p)) continue;

    const x = Math.floor(p.longitude / step),
      y = Math.floor(p.latitude / step);
    const key = x + ':' + y;
    if (!cells.has(key)) {
      const { latitude, longitude } = cellCircle({
        minLon: x * step,
        maxLon: (x + 1) * step,
        minLat: y * step,
        maxLat: (y + 1) * step,
      });
      cells.set(key, { lat: +latitude.toFixed(6), lon: +longitude.toFixed(6), members: [] });
    }
    cells.get(key).members.push(p);
  }
  const centres = [];
  for (const { lat, lon, members } of [...cells.values()].sort(
    (a, b) => b.members.length - a.members.length,
  )) {
    if (members.length < minCount || members.every((p) => centres.some((c) => inside(p, c))))
      continue;
    centres.push({ lat, lon });
  }
  return centres;
}

function located(p) {
  return (
    REGION_CODES.has(p.province_code) &&
    !p.coord_pileup &&
    p.key &&
    Number.isFinite(p.latitude) &&
    Number.isFinite(p.longitude)
  );
}
const inside = (p, c) =>
  distanceMeters(c.lat, c.lon, p.latitude, p.longitude) <= 10000 - matchRadius(p.category);
export function sparseTitles(pois, centres) {
  const titles = new Set();
  let sparse = 0,
    skipped = 0;
  for (const p of pois) {
    if (!located(p) || centres.some((c) => inside(p, c))) continue;
    sparse++;
    let used = false;
    for (const text of [p.name_vi, p.name_en, ...(p.aliases ?? [])]) {
      const name = text?.normalize('NFC').replace(/\s+/g, ' ').trim();
      if (
        !name ||
        !specific(fold(name)) ||
        name.length > 85 ||
        /[|<>@/#:[\]{}]|(?:\d\D*){7}/u.test(name)
      )
        continue;
      titles.add(name);
      used = true;
      const words = name.split(' ');
      if (name === name.toLocaleUpperCase('vi') || name === name.toLocaleLowerCase('vi'))
        titles.add(
          words
            .map(
              (word) =>
                word.slice(0, 1).toLocaleUpperCase('vi') + word.slice(1).toLocaleLowerCase('vi'),
            )
            .join(' '),
        );
    }
    if (!used) skipped++;
  }
  return { sparse, skipped, titles: [...titles] };
}
async function lookupSparse(titles, query) {
  const found = new Map();
  for (const group of batches(titles)) {
    const replies = await query({
      action: 'query',
      prop: 'coordinates',
      titles: group.join('|'),
      coprimary: 'primary',
      colimit: 'max',
      redirects: '1',
    });
    for (const reply of replies)
      for (const page of reply.query.pages) {
        const c = page.coordinates?.find((row) => row.primary && row.globe === 'earth');
        if (
          Number.isInteger(page.pageid) &&
          page.ns === 0 &&
          c &&
          Number.isFinite(c.lat) &&
          Number.isFinite(c.lon)
        )
          found.set(page.pageid, {
            pageid: page.pageid,
            title: page.title,
            lat: c.lat,
            lon: c.lon,
          });
      }
  }
  return [...found.values()];
}

// Only exact, specific titles qualify for discovery. A previous verified link can
// also support a named photo inside its own article, even if the lead is unusable.
const admin =
  /^(?:Quận|Huyện|Thị xã|Thành phố|Phường|Xã|Tỉnh|Thị trấn|Vụ|Trận|Danh sách|Công ty cổ phần|Giáo phận|Đồng bằng) |\((?:quận|huyện|thị xã|thành phố|phường|xã|tỉnh|thị trấn)\)$/iu;
const region =
  /^(ha noi|hanoi|hue|da nang|danang|quang ninh|ha long|hai phong|ho chi minh|ho chi minh city|saigon|sai gon|tp hcm|viet nam|vietnam|hoi an|vung tau|ba ria|binh duong)$/;
const specific = (name) => name.length >= 5 && name.includes(' ') && !region.test(name);
const fileTitle = (name) =>
  'File:' +
  name
    .replace(/^(?:Tập tin|Hình|File):/iu, '')
    .replaceAll('_', ' ')
    .normalize('NFC');
const raster = (title) =>
  /^File:[^|]+\.(?:jpe?g|png|webp|tiff?)$/i.test(title) && semanticScore({ title }) >= 0.4;
// A photograph captioned "officials at the bridge" or "statue in the temple"
// can mention the place verbatim while showing a very different subject.
const unsuitable =
  /\b(?:hang rong|phong nghe|ban tho|noi that|noi dung bia|mau vat|ky vat|hien vat|hinh ve|tranh ve|vi tri|manh dam|le hoi|le ha co|thanh le|khai mac|phat bieu|chuyen gia|pho chu tich|truong doan|thi cong|lap hang|statue|sculpture|interior|ceremony|on display|sieu thi|supermarket|(?:18|19)\d{2}s?)\b/;
const viewStart =
  /^(?:toan canh|mot goc|khung canh|phong canh|quang canh|goc chup (?:ngang|thang)|mat tien|mat ngoai|ben ngoai|ben hong|cong(?: chinh| ben hong| vao)?|san|khuon vien|tam quan|thap chinh|chieu|hoang hon(?: tren)?|binh minh(?: tren)?|nui|ban dao|hanoi|ha noi|hue|da nang|danang|saigon|ho chi minh city|view of|panorama of|outside|entrance to)$/;
function viewOfPlace(file, phrases) {
  const title = fold(file.slice(5));
  if (
    !mentionsName(title, phrases) ||
    unsuitable.test(title) ||
    /(?:^|[ _-])(?:tượng|xưa|trong|chuông|cây|tế|ốc)(?:[ _.,-]|$)/iu.test(file.slice(5))
  )
    return false;
  return phrases.some((label) => {
    const i = (' ' + title + ' ').indexOf(' ' + label + ' ');
    if (i < 0) return false;
    const prefix = title.slice(0, i).trim();
    return !prefix || viewStart.test(prefix);
  });
}
const shared = (url) =>
  typeof url === 'string' && url.startsWith('https://upload.wikimedia.org/wikipedia/commons/');

export function viWikiIndex(pois, items = [], links = []) {
  const names = new Map(),
    byKey = new Map(),
    linked = new Map();
  for (const poi of pois) {
    if (!located(poi)) continue;

    byKey.set(poi.key, poi);
    for (const name of poiNames(poi)) {
      if (!specific(name) || !sameName(poi, [name])) continue;
      if (!names.has(name)) names.set(name, []);
      names.get(name).push(poi);
    }
  }
  const byTitle = new Map(items.filter((i) => i.wiki_vi && i.qid).map((i) => [i.wiki_vi, i]));
  for (const link of links) {
    const poi = byKey.get(link.key);
    if (poi && link.qid && link.qid === byTitle.get(link.wiki_vi)?.qid)
      linked.set(link.wiki_vi, poi);
  }
  return { names, linked, byTitle };
}
function labels(title) {
  return [...new Set([fold(title), fold(title.replace(/\s*\([^()]+\)$/, ''))])].filter(specific);
}
function matchedPois(index, title, lat, lon) {
  if (
    !title ||
    admin.test(title) ||
    !labels(title).length ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon)
  )
    return [];
  const own = index.linked.get(title);
  const candidates = own ? [own] : labels(title).flatMap((n) => index.names.get(n) ?? []);
  return candidates.filter(
    (p) => distanceMeters(p.latitude, p.longitude, lat, lon) <= matchRadius(p.category),
  );
}
export function viWikiPage(index, page) {
  const title = page.title;
  const wikidata = page.pageprops?.wikibase_item;
  const qid = /^Q[1-9]\d*$/.test(wikidata) ? wikidata : undefined;
  const item = index.byTitle.get(title);
  if (item && item.qid !== qid) return null;
  const primary = page.coordinates?.find((c) => c.primary === true && c.globe === 'earth');
  const lat = primary ? primary.lat : item?.latitude;
  const lon = primary ? primary.lon : item?.longitude;
  const hits = matchedPois(index, title, lat, lon);
  if (!hits.length) return null;
  const coordinateSource = primary ? 'viwiki' : 'wikidata';
  const lead = page.pageimage && fileTitle(page.pageimage);
  const pageimage =
    lead && shared(page.original?.source) && raster(lead) && !unsuitable.test(fold(lead))
      ? lead
      : undefined;
  const phrases = labels(title);
  const files = new Set();
  for (const row of page.images ?? []) {
    if (row.ns !== 6 || !row.title) continue;
    const file = fileTitle(row.title);
    if (file !== lead && raster(file) && viewOfPlace(file, phrases)) files.add(file);
  }
  const images = [...files];
  if (!pageimage && !images.length) return null;
  return { title, lat, lon, qid, coordinateSource, pageimage, images };
}
function batches(titles) {
  const result = [];
  let group = [],
    size = 0;
  for (const title of [...new Set(titles)].sort()) {
    const n = encodeURIComponent(title).length + 3;
    if (group.length && (size + n > 5800 || group.length >= 25)) {
      result.push(group);
      group = [];
      size = 0;
    }
    group.push(title);
    size += n;
  }
  if (group.length) result.push(group);
  return result;
}
export async function articlePages(index, geo, query) {
  const titles = [];
  for (const { title, lat, lon } of geo)
    if (matchedPois(index, title, lat, lon).length) titles.push(title);
  for (const item of index.byTitle.values())
    if (matchedPois(index, item.wiki_vi, item.latitude, item.longitude).length)
      titles.push(item.wiki_vi);
  const pages = [];
  for (const group of batches(titles)) {
    const replies = await query({
      action: 'query',
      prop: 'coordinates|pageprops|images|pageimages',
      titles: group.join('|'),
      coprimary: 'primary',
      colimit: 'max',
      ppprop: 'wikibase_item',
      imlimit: 'max',
      piprop: 'name|original',
      pilicense: 'free',
      pilimit: 'max',
    });
    const records = new Map();
    for (const reply of replies)
      for (const page of reply.query?.pages ?? []) {
        if (page.ns !== 0 || page.missing || !Number.isInteger(page.pageid)) continue;
        const prior = records.get(page.pageid);
        records.set(page.pageid, {
          ...prior,
          ...page,
          images: [...(prior?.images ?? []), ...(page.images ?? [])],
        });
      }
    for (const page of records.values()) {
      const candidate = viWikiPage(index, page);
      if (candidate) pages.push(candidate);
    }
  }
  // An article may embed local or non-free files. Check the actual repository
  // before yielding a title. The caller must still validate Commons licence metadata.
  const verified = new Set();
  for (const group of batches(pages.flatMap((p) => p.images))) {
    const replies = await query({
      action: 'query',
      prop: 'imageinfo',
      titles: group.join('|'),
      iiprop: 'url',
    });
    for (const reply of replies)
      for (const file of reply.query?.pages ?? []) {
        if (file.imagerepository === 'shared' && shared(file.imageinfo?.[0]?.url))
          verified.add(fileTitle(file.title));
      }
  }
  for (const p of pages) p.images = p.images.filter((f) => verified.has(f));
  return pages
    .filter((p) => p.pageimage || p.images.length)
    .sort((a, b) => a.title.localeCompare(b.title, 'vi'));
}
async function optionalJSON(path) {
  try {
    return await readJSON(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return [];
  }
}

/**
 * Dense areas use the public 10-km geosearch. A sparse cell contains fewer
 * than 25 POIs. Query those names directly in bounded title batches
 * and require primary coordinates, with the same identity and distance checks.
 * --all-geo additionally searches sparse cells for disambiguated article titles.
 */
export async function scanViWiki(dir, { allGeo = false } = {}) {
  const work = resolve(dir, 'viwiki');
  await mkdir(work, { recursive: true });
  const pois = await readJSON(resolve(dir, 'pois.json'));
  if (
    !Array.isArray(pois) ||
    !pois.length ||
    pois.some(
      (p) =>
        !p.key ||
        !REGION_CODES.has(p.province_code) ||
        !(
          Number.isFinite(p.latitude) &&
          p.latitude >= 8 &&
          p.latitude <= 24 &&
          Number.isFinite(p.longitude) &&
          p.longitude >= 102 &&
          p.longitude <= 111
        ),
    )
  )
    throw new Error('Expected POIs from the six DSS regions with valid keys and coordinates');
  process.env.POI_IMAGES_USER_AGENT ||=
    'WolfariPoiImages/1.0 (https://github.com/Wolfari-Labs/Wolfari-backend)';
  const { createHttp, mediawiki } = await import('./http.mjs');
  const http = createHttp(resolve(work, 'cache'), { log: console.log });
  const query = async (params) => {
    const replies = await mediawiki(http, api, params, { gapMs: 1350 });
    if (replies.at(-1)?.continue || replies.some((reply) => !Array.isArray(reply.query?.pages)))
      throw new Error('Incomplete viwiki pages response');
    return replies;
  };
  const dense = searchCentres(pois);
  const centres = allGeo ? searchCentres(pois, 1) : dense;
  const geo = new Map(),
    saturated = [];
  const progress = async (scanned) => {
    const state = {
      at: new Date().toISOString(),
      scanned,
      total: centres.length,
      articles: geo.size,
      saturated,
      stats: http.stats,
    };
    await save(resolve(work, 'progress.json'), state);
    console.log(JSON.stringify(state));
  };
  for (const [i, { lat, lon }] of centres.entries()) {
    const [body] = await mediawiki(
      http,
      api,
      {
        action: 'query',
        list: 'geosearch',
        gscoord: lat + '|' + lon,
        gsradius: '10000',
        gslimit: '500',
        gsnamespace: '0',
        gsprimary: 'primary',
      },
      { max: 1, gapMs: 8000 },
    );
    const rows = body.query?.geosearch;
    if (!Array.isArray(rows)) throw new Error('Invalid geosearch response');
    if (rows.length === 500) saturated.push({ lat, lon });
    for (const row of rows) {
      if (
        Number.isInteger(row.pageid) &&
        row.primary === true &&
        row.ns === 0 &&
        Number.isFinite(row.lat) &&
        Number.isFinite(row.lon)
      ) {
        const { pageid, title, lat, lon } = row;
        geo.set(pageid, { pageid, title, lat, lon });
      }
    }
    if ((i + 1) % 10 === 0 || i === centres.length - 1) await progress(i + 1);
  }
  if (!centres.length) await progress(0);
  const { sparse, skipped, titles } = sparseTitles(pois, dense);
  const direct = await lookupSparse(titles, query);
  for (const page of direct) geo.set(page.pageid, page);
  await save(resolve(work, 'geo.json'), [...geo.values()]);
  const index = viWikiIndex(
    pois,
    await optionalJSON(resolve(dir, 'entities/items.json')),
    await optionalJSON(resolve(dir, 'links.json')),
  );
  const pages = await articlePages(index, geo.values(), query);
  await save(resolve(work, 'pages.json'), pages);
  const summary = {
    at: new Date().toISOString(),
    pois: pois.length,
    pileup: pois.filter((p) => p.coord_pileup).length,
    centres: centres.length,
    saturated,
    sparse,
    skipped,
    requestedTitles: titles.length,
    locatedTitles: direct.length,
    geoArticles: geo.size,
    pages: pages.length,
    leads: pages.filter((p) => p.pageimage).length,
    body: pages.reduce((n, page) => n + page.images.length, 0),
    withoutLead: pages.filter((p) => !p.pageimage).length,
    stats: http.stats,
  };
  await save(resolve(work, 'summary.json'), summary);
  console.log(JSON.stringify(summary));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (
    !process.argv[2] ||
    process.argv[2].startsWith('--') ||
    process.argv.length > 4 ||
    (process.argv[3] && process.argv[3] !== '--all-geo')
  )
    throw new Error('Usage: node scripts/poi/images/viwiki.mjs <run-directory> [--all-geo]');
  await scanViWiki(resolve(process.argv[2]), { allGeo: process.argv[3] === '--all-geo' });
}
