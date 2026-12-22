#!/usr/bin/env node
// POI-IMAGES pipeline (docs/architecture/poi-images.md). Steps share one work dir per batch:
//   pull     POIs of the active snapshot + OSM tags + Wikidata items around them
//   harvest  link POIs ↔ Wikidata, gather candidate files (P18, Wikipedia lead, Commons category,
//            OSM tags, Commons geosearch) and their licence metadata
//   select   score candidates, choose hero + gallery (pure rules in lib.mjs)
//   load     download only the chosen photos, store WebP 320/640/1280 in MinIO, write poi_media
//            (--hero-only: heroes only; --into <batch>: add this run's POIs to a cumulative batch)
//   gates    coverage / licence / source report (reports only)
//   activate make --batch the only active batch (switch or roll back)
//   all      pull → harvest → select → load → gates
// Usage: node scripts/poi/images/run.mjs <step> [--env <travel .env>] [--batch <id>] [--province <code>]
//        [--tiers golden|all] [--groups tourism[,accommodation…]|all] [--hero-only] [--into <batch>]
//        [--replace] [--activate]
// --batch names the run's work dir (.local/poi/images/<batch>) and, without --into, the DB batch.
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readEnv, root } from '../../config.mjs';
import { safeError } from '../../migrations.mjs';
import { imageInfo, manualOverrides } from './commons.mjs';
import { DEFAULT_ENV, connectTravel, travelUrl } from '../poi-db.mjs';
import { COMMONS_API, USER_AGENT, createHttp, mediawiki, wikipediaApi } from './http.mjs';
import { mergeManifest, photosToStore, replacedKeys, writeBatch } from './batch.mjs';
import {
  attributionLine, cellCircle, cellsFor, distanceMeters, geoSearchPoints, groupCategories, linkEntities, matchRadius,
  normalizeAuthor, normalizeLicense, scoreCandidate, selectPhotos, splitCell, HERO_THRESHOLD, GALLERY_THRESHOLD,
} from './lib.mjs';

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    env: { type: 'string', default: DEFAULT_ENV },
    batch: { type: 'string' },
    province: { type: 'string' },
    tiers: { type: 'string', default: 'golden' },
    // Overture POIs only (golden POIs are always kept): search groups of packages/common.
    groups: { type: 'string', default: 'tourism' },
    'hero-only': { type: 'boolean', default: false },
    into: { type: 'string' },
    activate: { type: 'boolean', default: false },
    replace: { type: 'boolean', default: false },
  },
});
const step = positionals[0];
const batch = args.batch ?? `img-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;
const BATCH_ID = /^[a-z0-9-]{4,40}$/;
if (!BATCH_ID.test(batch)) throw new Error('--batch: 4–40 ký tự a-z, 0-9, "-".');
if (args.into !== undefined && !BATCH_ID.test(args.into)) throw new Error('--into: 4–40 ký tự a-z, 0-9, "-".');
if (args.into && args.replace) throw new Error('--into thay ảnh theo từng POI; không dùng cùng --replace.');
const work = resolve(root, '.local/poi/images', batch);
const http = createHttp(resolve(root, '.local/poi/images/cache'), { log: console.log });
const save = async (name, value) => {
  await mkdir(work, { recursive: true });
  await writeFile(resolve(work, name), JSON.stringify(value, null, 1));
};
const load = async (name) => JSON.parse(await readFile(resolve(work, name), 'utf8'));
const BUCKET = 'wolfari-poi-images';
/** Database errors may carry connection details; HTTP/pipeline messages are safe to print. */
const explain = (error) => (error?.code || /postgres(ql)?:\/\//.test(String(error?.message)) ? safeError(error) : String(error?.message ?? error));
const WIDTHS = [320, 640, 1280];

// ---------------------------------------------------------------- pull
/** Category codes for --groups (Overture POIs only); null = every category. */
function overtureCategories() {
  if (args.tiers !== 'all') return null;
  let groups;
  try {
    // Same search groups as the Places API; poi:overture builds this package before loading.
    groups = createRequire(import.meta.url)(resolve(root, 'packages/common/dist/poi-taxonomy.js')).POI_SEARCH_CATEGORIES;
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    throw new Error('Thiếu packages/common/dist; chạy corepack pnpm --filter @wolfari/common build rồi chạy lại.');
  }
  return groupCategories(args.groups, groups);
}
async function pull() {
  const categories = overtureCategories();
  const client = await connectTravel(await travelUrl(args.env), { statementTimeout: '5min' });
  let pois, version;
  try {
    const snapshot = (await client.query('SELECT id, version FROM poi_snapshots WHERE is_active')).rows[0];
    if (!snapshot) throw new Error('Chưa có snapshot POI đang hoạt động.');
    pois = (
      await client.query(
        `SELECT p.wolfari_key, p.tier, p.name_vi, p.name_en, p.aliases, p.category,
           p.latitude::float8 AS latitude, p.longitude::float8 AS longitude, p.coord_pileup, p.province_code,
           coalesce(array_agg(s.source_id ORDER BY s.source_id) FILTER (WHERE s.source = 'overture'), '{}') AS gers,
           max(s.source_id) FILTER (WHERE s.source = 'osm') AS osm_ref
         FROM pois p LEFT JOIN poi_sources s ON s.poi_id = p.id
         WHERE p.snapshot_id = $1 AND ($2::text IS NULL OR p.province_code = $2)
           AND ($3 OR p.tier IN (1, 2, 3))
           AND (p.tier IN (1, 2, 3) OR $4::text[] IS NULL OR p.category = ANY($4::text[]))
         GROUP BY p.id ORDER BY p.tier, p.wolfari_key`,
        [snapshot.id, args.province ?? null, args.tiers === 'all', categories],
      )
    ).rows.map((row) => ({
      ...row,
      // Media follow stable ids: golden key for curated POIs, first GERS id for Overture POIs.
      key: row.tier <= 3 ? row.wolfari_key : row.gers[0],
      kind: row.tier <= 3 ? 'golden' : 'overture',
    })).filter((poi) => poi.key);
    version = snapshot.version;
    console.log(`POI: ${pois.length} (snapshot ${version}${categories ? `, nhóm Overture ${args.groups}` : ''})`);
  } finally {
    await client.end();
  }
  // OSM tags for curated POIs (osm_ref = "way/123"): wikidata, wikimedia_commons, image.
  const osm = {};
  for (const poi of pois.filter((p) => /^(node|way|relation)\/\d+$/.test(p.osm_ref ?? ''))) {
    try {
      const body = await http.json(`https://api.openstreetmap.org/api/0.6/${poi.osm_ref}.json`);
      const tags = body.elements?.[0]?.tags ?? {};
      osm[poi.key] = { wikidata: tags.wikidata, commons: tags.wikimedia_commons, image: tags.image };
    } catch (error) {
      console.log(`  OSM ${poi.osm_ref}: ${explain(error)}`);
    }
  }
  console.log(`OSM: ${Object.keys(osm).length} thẻ, ${Object.values(osm).filter((t) => t.wikidata).length} có wikidata`);
  // Wikidata items with coordinates in the cells that hold a POI.
  const items = new Map();
  const cells = cellsFor(pois, 0.1);
  for (const [i, cell] of cells.entries()) {
    for (const item of await wikidataBox(cell)) items.set(item.qid, item);
    if (i % 10 === 9) console.log(`  Wikidata ô ${i + 1}/${cells.length}: ${items.size} mục`);
  }
  const tagged = [...new Set(Object.values(osm).map((t) => t.wikidata).filter((q) => q && !items.has(q)))];
  for (const item of await wikidataItems(tagged)) items.set(item.qid, item);
  console.log(`Wikidata: ${items.size} mục có tọa độ`);
  await save('pois.json', pois);
  // What this run covers; the load step copies it into the batch manifest.
  await save('run.json', { snapshot: version, province: args.province ?? null, tiers: args.tiers, groups: args.tiers === 'all' ? args.groups : null, pulled_at: new Date().toISOString() });
  await save('osm.json', osm);
  await save('items.json', [...items.values()]);
}

const ITEM_FIELDS = `(SAMPLE(?c) AS ?coord) (SAMPLE(?lvi) AS ?label_vi) (SAMPLE(?len) AS ?label_en)
  (GROUP_CONCAT(DISTINCT ?alias; separator="|") AS ?aliases)
  (GROUP_CONCAT(DISTINCT STRAFTER(STR(?p31), "entity/"); separator="|") AS ?types)
  (SAMPLE(?img) AS ?image) (SAMPLE(?cat) AS ?commons_cat) (SAMPLE(?wvi) AS ?wiki_vi) (SAMPLE(?wen) AS ?wiki_en)`;
const ITEM_OPTIONALS = `OPTIONAL { ?item rdfs:label ?lvi FILTER(LANG(?lvi) = "vi") }
  OPTIONAL { ?item rdfs:label ?len FILTER(LANG(?len) = "en") }
  OPTIONAL { ?item skos:altLabel ?alias FILTER(LANG(?alias) IN ("vi", "en")) }
  OPTIONAL { ?item wdt:P31 ?p31 }
  OPTIONAL { ?item wdt:P18 ?img }
  OPTIONAL { ?item wdt:P373 ?cat }
  OPTIONAL { ?wvi schema:about ?item ; schema:isPartOf <https://vi.wikipedia.org/> }
  OPTIONAL { ?wen schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }`;
function parseItems(body) {
  const value = (row, key) => row[key]?.value;
  return (body.results?.bindings ?? []).flatMap((row) => {
    const coord = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(value(row, 'coord') ?? '');
    const qid = /Q\d+$/.exec(value(row, 'item') ?? '')?.[0];
    if (!coord || !qid || (!value(row, 'label_vi') && !value(row, 'label_en'))) return [];
    const file = value(row, 'image');
    const article = (url) => (url ? decodeURIComponent(url.split('/wiki/')[1] ?? '').replace(/_/g, ' ') : undefined);
    return [{
      qid,
      latitude: Number(coord[2]),
      longitude: Number(coord[1]),
      label_vi: value(row, 'label_vi'),
      label_en: value(row, 'label_en'),
      aliases: (value(row, 'aliases') ?? '').split('|').filter(Boolean),
      p31: (value(row, 'types') ?? '').split('|').filter(Boolean),
      p18: file ? 'File:' + decodeURIComponent(file.split('/Special:FilePath/')[1] ?? '').replace(/_/g, ' ') : undefined,
      commons_category: value(row, 'commons_cat'),
      wiki_vi: article(value(row, 'wiki_vi')),
      wiki_en: article(value(row, 'wiki_en')),
    }];
  });
}
async function wikidataBox(cell) {
  const query = `SELECT ?item ${ITEM_FIELDS} WHERE {
  SERVICE wikibase:box { ?item wdt:P625 ?c .
    bd:serviceParam wikibase:cornerSouthWest "Point(${cell.minLon} ${cell.minLat})"^^geo:wktLiteral .
    bd:serviceParam wikibase:cornerNorthEast "Point(${cell.maxLon} ${cell.maxLat})"^^geo:wktLiteral . }
  ${ITEM_OPTIONALS}
} GROUP BY ?item`;
  return parseItems(await http.sparql(query));
}
async function wikidataItems(qids) {
  const out = [];
  for (let i = 0; i < qids.length; i += 100) {
    const values = qids.slice(i, i + 100).map((q) => `wd:${q}`).join(' ');
    const query = `SELECT ?item ${ITEM_FIELDS} WHERE { VALUES ?item { ${values} } ?item wdt:P625 ?c . ${ITEM_OPTIONALS} } GROUP BY ?item`;
    out.push(...parseItems(await http.sparql(query)));
  }
  return out;
}

// ---------------------------------------------------------------- harvest
async function harvest() {
  const pois = await load('pois.json');
  const osm = await load('osm.json');
  const items = await load('items.json');
  const osmWikidata = new Map(Object.entries(osm).flatMap(([key, tags]) => (tags.wikidata ? [[key, tags.wikidata]] : [])));
  const links = linkEntities(pois, items, { osmWikidata });
  console.log(`Liên kết Wikidata: ${links.length}/${pois.length} POI`);
  const linkByKey = new Map(links.map((l) => [l.poi.key, l]));
  /** key → [{ title, evidence }] */
  const candidates = new Map(pois.map((p) => [p.key, []]));
  const add = (key, title, evidence) => {
    if (!title?.startsWith('File:')) return;
    candidates.get(key)?.push({ title: title.replace(/_/g, ' '), evidence });
  };

  // S1: manual picks win over everything (data/poi/image_overrides.csv: key,commons_file).
  for (const row of await manualOverrides()) add(row.key, row.commons_file.startsWith('File:') ? row.commons_file : `File:${row.commons_file}`, { kind: 'manual' });
  // S3: OSM file tags.
  for (const [key, tags] of Object.entries(osm)) {
    if (tags.commons?.startsWith('File:')) add(key, tags.commons, { kind: 'osm_file' });
    const fromImage = /commons\.wikimedia\.org\/wiki\/(File:[^?#]+)/.exec(tags.image ?? '')?.[1];
    if (fromImage) add(key, decodeURIComponent(fromImage), { kind: 'osm_file' });
  }
  // S2: P18, Wikipedia lead images, Commons categories of linked items (+ OSM category tags).
  const categories = new Map();
  const articles = { vi: new Map(), en: new Map() };
  for (const link of links) {
    const item = link.item ?? items.find((i) => i.qid === link.qid);
    if (!item) continue;
    if (item.p18) add(link.poi.key, item.p18, { kind: 'p18' });
    if (item.commons_category) categories.set(link.poi.key, [...(categories.get(link.poi.key) ?? []), `Category:${item.commons_category}`]);
    if (item.wiki_vi) articles.vi.set(item.wiki_vi, link.poi.key);
    if (item.wiki_en) articles.en.set(item.wiki_en, link.poi.key);
  }
  for (const [key, tags] of Object.entries(osm)) {
    if (tags.commons?.startsWith('Category:') && linkByKey.has(key)) categories.set(key, [...(categories.get(key) ?? []), tags.commons]);
  }
  for (const lang of ['vi', 'en']) {
    const titles = [...articles[lang].keys()];
    for (let i = 0; i < titles.length; i += 50) {
      const pages = await mediawiki(http, wikipediaApi(lang), { action: 'query', prop: 'pageimages', piprop: 'name', redirects: '1', titles: titles.slice(i, i + 50).join('|') });
      for (const body of pages) {
        const back = new Map([...(body.query?.normalized ?? []), ...(body.query?.redirects ?? [])].map((n) => [n.to, n.from]));
        for (const page of body.query?.pages ?? []) {
          const original = back.get(page.title) ?? page.title;
          const key = articles[lang].get(original) ?? articles[lang].get(back.get(original) ?? '');
          if (key && page.pageimage) add(key, `File:${page.pageimage}`, { kind: 'lead' });
        }
      }
    }
  }
  for (const [key, list] of categories) {
    for (const category of [...new Set(list)]) {
      const [body] = await mediawiki(http, COMMONS_API, { action: 'query', list: 'categorymembers', cmtitle: category, cmtype: 'file', cmlimit: '50' }, { max: 1 });
      for (const member of body.query?.categorymembers ?? []) add(key, member.title, { kind: 'category' });
    }
  }
  // S4: Commons files with coordinates near each POI (geosearch per cell, split when full).
  const geo = await geosearchFiles(pois);
  for (const poi of pois) {
    if (poi.coord_pileup) continue; // centroid coordinates: distance means nothing
    const radius = matchRadius(poi.category);
    for (const file of geo) {
      const d = distanceMeters(poi.latitude, poi.longitude, file.lat, file.lon);
      if (d <= radius) add(poi.key, file.title, { kind: 'geo', distance: Math.round(d) });
    }
  }
  const titles = [...new Set([...candidates.values()].flat().map((c) => c.title))];
  console.log(`Ứng viên: ${[...candidates.values()].flat().length} (${titles.length} tệp khác nhau) · geosearch ${geo.length} tệp`);
  const infos = await imageInfo(http, titles);
  console.log(`Metadata: ${Object.keys(infos).length} tệp`);
  await save('links.json', links.map((l) => ({ key: l.poi.key, kind: l.poi.kind, qid: l.qid, score: l.score, method: l.method, commons_category: l.item?.commons_category, wiki_vi: l.item?.wiki_vi, wiki_en: l.item?.wiki_en })));
  await save('candidates.json', Object.fromEntries(candidates));
  await save('infos.json', infos);
}
async function geosearchFiles(pois) {
  const found = new Map();
  // Small cells and 100-row pages keep each geosearch cheap for Commons (large ones get throttled).
  const queue = cellsFor(geoSearchPoints(pois), 0.02).map((cell) => ({ cell, depth: 0 }));
  console.log(`  geosearch: ${queue.length} ô quanh POI golden/tham quan (≥ ${Math.ceil((queue.length * 8) / 60)} phút nếu chưa có trong cache)`);
  while (queue.length) {
    const { cell, depth } = queue.shift();
    const circle = cellCircle(cell);
    const [body] = await mediawiki(http, COMMONS_API, {
      action: 'query', list: 'geosearch', gsnamespace: '6', gslimit: '100',
      gscoord: `${circle.latitude}|${circle.longitude}`, gsradius: String(circle.radius),
    }, { max: 1, gapMs: 8000 }); // geosearch is CirrusSearch-backed and throttled hard
    const rows = body.query?.geosearch ?? [];
    if (rows.length >= 100 && depth < 3) {
      queue.push(...splitCell(cell).map((c) => ({ cell: c, depth: depth + 1 })));
      continue;
    }
    for (const row of rows) found.set(row.title, { title: row.title, lat: row.lat, lon: row.lon });
  }
  return [...found.values()];
}
// ---------------------------------------------------------------- select
async function select() {
  const pois = await load('pois.json');
  const links = new Map((await load('links.json')).map((l) => [l.key, l]));
  const candidates = await load('candidates.json');
  const infos = await load('infos.json');
  const selection = [];
  const rejected = { license: 0, metadata: 0 };
  for (const poi of pois) {
    const scored = [];
    for (const { title, evidence } of candidates[poi.key] ?? []) {
      const info = infos[title];
      if (!info?.mime) { rejected.metadata++; continue; }
      const license = normalizeLicense(info.meta);
      if (!license) { rejected.license++; continue; }
      scored.push({ info, evidence, license, score: scoreCandidate(poi, info, evidence, { link: links.get(poi.key) }) });
    }
    // The same file may arrive by several routes: keep its best-scoring route.
    const best = new Map();
    for (const c of scored) if (!best.has(c.info.title) || best.get(c.info.title).score.final < c.score.final) best.set(c.info.title, c);
    const { hero, gallery } = selectPhotos([...best.values()]);
    selection.push({ key: poi.key, kind: poi.kind, name: poi.name_vi, category: poi.category, tier: poi.tier, candidates: best.size, hero: hero && pick(hero), gallery: gallery.map(pick) });
  }
  const heroes = selection.filter((s) => s.hero).length;
  console.log(`Chọn ảnh: ${heroes}/${pois.length} POI có hero · ${selection.reduce((n, s) => n + s.gallery.length, 0)} ảnh gallery · loại ${rejected.license} vì giấy phép, ${rejected.metadata} thiếu metadata`);
  await save('selection.json', selection);
}
function pick(c) {
  return {
    title: c.info.title, page: c.info.page, thumburl: c.info.thumburl, width: c.info.width, height: c.info.height,
    author: normalizeAuthor(c.info.author), license: c.license, license_url: c.info.meta?.LicenseUrl, evidence: c.evidence.kind,
    distance: c.evidence.distance, source: c.score.source, match: c.score.match, quality: c.score.quality, final: c.score.final,
  };
}

// ---------------------------------------------------------------- load
async function store() {
  const selection = await load('selection.json');
  let links = await load('links.json');
  // Runs pulled before run.json existed (img-pilot-dn1) load without it.
  const run = await load('run.json').catch((err) => {
    if (err.code === 'ENOENT' && !batch.startsWith('dss6-')) return {};
    throw err;
  });
  const target = args.into ?? batch;
  const heroOnly = args['hero-only'];
  const env = await readEnv(resolve(args.env));
  const scoped = run.pipeline === 'dss6-local-v1';
  if (scoped) {
    const { assertDevelopment } = await import('./local-scope.mjs');
    const { linksForPhotos, reviewedBatch } = await import('./local-batch.mjs');
    assertDevelopment(env);
    const { fingerprint } = await reviewedBatch(work);
    if (!heroOnly || args.activate || target !== batch + '-' + fingerprint.slice(0, 10))
      throw new Error('Use dss6.mjs stage to write an inactive local batch.');
    links = linksForPhotos(selection, links);
  }
  const [host, port] = (env.MINIO_ENDPOINT ?? '').split(':');
  if (!host || !port || !env.MINIO_ACCESS_KEY || !env.MINIO_SECRET_KEY)
    throw new Error(`Thiếu MINIO_ENDPOINT/MINIO_ACCESS_KEY/MINIO_SECRET_KEY trong ${args.env}; chạy pnpm env:init.`);
  const require = createRequire(import.meta.url);
  const { Client } = require('minio');
  // sharp is a dependency of the services; reuse it instead of adding one at the root.
  const sharp = createRequire(resolve(root, 'apps/finance-service/package.json'))('sharp');
  const minio = new Client({ endPoint: host, port: Number(port), useSSL: false, accessKey: env.MINIO_ACCESS_KEY, secretKey: env.MINIO_SECRET_KEY });
  if (!(await minio.bucketExists(BUCKET))) await minio.makeBucket(BUCKET);
  const rows = [];
  const photos = photosToStore(selection, { heroOnly });
  const stored = new Map();
  const failedHeroes = new Set();
  for (const [i, { s, photo, role, rank }] of photos.entries()) {
    let file = stored.get(photo.title);
    if (!file) {
      try {
        // Downloaded thumbnails are kept in the batch dir: a re-run never fetches them again.
        const cacheFile = resolve(work, 'files', createHash('sha1').update(photo.title).digest('hex') + '.bin');
        let source = await readFile(cacheFile).catch(() => null);
        if (!source && photo.sha256) throw new Error('Thiếu bản tải đã kiểm tra.');
        if (!source) {
          source = await http.bytes(photo.thumburl);
          await mkdir(resolve(work, 'files'), { recursive: true });
          await writeFile(cacheFile, source);
        }
        const sha256 = createHash('sha256').update(source).digest('hex');
        if (photo.sha256 && photo.sha256 !== sha256) throw new Error('Nội dung đã thay đổi sau kiểm tra.');
        const prefix = `poi/${sha256}`;
        let size;
        for (const width of WIDTHS) {
          const out = await sharp(source, { limitInputPixels: 60_000_000 }).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer({ resolveWithObject: true });
          const objectKey = `${prefix}/${width}.webp`;
          if (scoped) {
            // An active batch may already serve this content-addressed object.
            const stream = await minio.getObject(BUCKET, objectKey).catch((error) => {
              if (error.code !== 'NoSuchKey' && error.code !== 'NotFound') throw error;
              return null;
            });
            if (stream) {
              const chunks = [];
              for await (const part of stream) chunks.push(part);
              if (!Buffer.concat(chunks).equals(out.data)) throw Error('Stored WebP differs from inspected photo');
              if (width === 1280) size = out.info;
              continue;
            }
          }
          await minio.putObject(BUCKET, objectKey, out.data, out.data.length, { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable' });
          if (width === 1280) size = out.info;
        }
        file = { sha256, prefix, width: size.width, height: size.height, bytes: size.size };
        stored.set(photo.title, file);
      } catch (error) {
        console.log(`  bỏ ${photo.title}: ${explain(error)}`);
        if (role === 'hero') failedHeroes.add(s.key);
        continue;
      }
    }
    rows.push({
      gers_id: s.kind === 'overture' ? s.key : null, golden_key: s.kind === 'golden' ? s.key : null,
      role, rank, source: photo.source, source_url: photo.page, original_url: photo.thumburl,
      storage_key: file.prefix, width: file.width, height: file.height, bytes: file.bytes, mime: 'image/webp', sha256: file.sha256,
      license_code: photo.license.code, license_url: photo.license_url ?? null, author: photo.author ?? null,
      attribution: attributionLine(photo.author, photo.license, photo.providerName), match_method: photo.evidence,
      match_score: photo.match, quality_score: photo.quality, final_score: photo.final,
    });
    if (i % 20 === 19) console.log(`  ảnh ${i + 1}/${photos.length}`);
  }
  const base = {
    created_by: 'scripts/poi/images/run.mjs', user_agent: USER_AGENT, thresholds: { hero: HERO_THRESHOLD, gallery: GALLERY_THRESHOLD },
    sources: ['manual', 'wikidata', 'wikipedia', 'commons_category', 'commons_geo', 'osm_tag', ...new Set(rows.filter((r) => ['pexels', 'flickr', 'panoramax'].includes(r.source)).map((r) => r.source))],
  };
  const counts = { pois: selection.length, heroes: rows.filter((r) => r.role === 'hero').length, gallery: rows.filter((r) => r.role === 'gallery').length };
  const entityRows = links.flatMap((l) => [
    ...(l.qid ? [{ scheme: 'wikidata', value: l.qid }] : []),
    ...(l.commons_category ? [{ scheme: 'commons_category', value: l.commons_category }] : []),
    ...(l.wiki_vi ? [{ scheme: 'wikipedia_vi', value: l.wiki_vi }] : []),
    ...(l.wiki_en ? [{ scheme: 'wikipedia_en', value: l.wiki_en }] : []),
  ].map((e) => ({ ...e, gers_id: l.kind === 'overture' ? l.key : null, golden_key: l.kind === 'golden' ? l.key : null, method: l.method, score: Math.round(l.score * 1000) / 1000 })));
  const keys = replacedKeys(selection, failedHeroes);
  if (scoped && failedHeroes.size)
    throw new Error('Chưa lưu đủ ảnh đã duyệt. Giữ nguyên DB và chạy lại sau khi kiểm tra MinIO.');
  // --into: this run is one entry of the batch manifest; its POIs' rows are replaced, others kept.
  const runEntry = { run: batch, ...run, hero_only: heroOnly, ...counts, kept_on_error: failedHeroes.size, loaded_at: new Date().toISOString() };
  const client = await connectTravel(env.DATABASE_URL, { statementTimeout: '5min' });
  let result;
  try {
    if (scoped) {
      const { snapshot } = await import('./local-scope.mjs');
      if ((await snapshot(client)).id !== run.snapshot_id) throw new Error('Active snapshot changed');
    }
    result = await writeBatch(client, {
      batch: target, mode: scoped ? 'create' : args.into ? 'merge' : args.replace ? 'replace' : 'create', rows, links: entityRows, keys,
      manifest: scoped ? mergeManifest(null, { ...base, run: runEntry }, { ...counts, files: stored.size }, target)
        : args.into ? { ...base, run: runEntry } : { ...base, ...counts, hero_only: heroOnly, ...run },
      activate: args.activate,
    });
  } finally {
    await client.end();
  }
  if (failedHeroes.size) console.log(`  ${failedHeroes.size} POI tải hero lỗi${args.into ? ': giữ ảnh cũ trong batch, chạy lại load để thử tiếp' : ''}`);
  const totals = args.into ? ` · batch ${target}: ${result.manifest.heroes} hero, ${result.manifest.gallery} gallery sau ${result.manifest.runs.length} lượt` : '';
  console.log(`Đã nạp batch ${target}: ${result.rows} ảnh (${stored.size} tệp)${totals}${args.activate ? ' · đang hoạt động' : ' · chưa kích hoạt (dùng --activate)'}`);
}

// ---------------------------------------------------------------- gates
async function gates() {
  const selection = await load('selection.json');
  const links = await load('links.json');
  const by = (f) => {
    const groups = {};
    for (const s of selection) {
      const g = (groups[f(s)] ??= { pois: 0, hero: 0 });
      g.pois++;
      if (s.hero) g.hero++;
    }
    return groups;
  };
  const heroes = selection.filter((s) => s.hero);
  const report = {
    batch,
    pois: selection.length,
    linked: links.length,
    heroes: heroes.length,
    coverage: selection.length ? Math.round((heroes.length / selection.length) * 1000) / 10 : 0,
    gallery: selection.reduce((n, s) => n + s.gallery.length, 0),
    licensed: [...heroes.map((s) => s.hero), ...selection.flatMap((s) => s.gallery)].every((p) => p.license && p.page),
    by_kind: by((s) => s.kind),
    by_category: by((s) => s.category),
    hero_sources: Object.fromEntries(Object.entries(heroes.reduce((m, s) => ({ ...m, [s.hero.evidence]: (m[s.hero.evidence] ?? 0) + 1 }), {}))),
    licenses: Object.fromEntries(Object.entries(heroes.reduce((m, s) => ({ ...m, [s.hero.license.code]: (m[s.hero.license.code] ?? 0) + 1 }), {}))),
  };
  const lines = [
    `# Ảnh POI — batch ${batch}`,
    '',
    `- POI: ${report.pois} · liên kết Wikidata: ${report.linked} · có hero: ${report.heroes} (${report.coverage}%) · ảnh gallery: ${report.gallery}`,
    `- 100% ảnh có giấy phép và link nguồn: ${report.licensed ? 'có' : 'KHÔNG'}`,
    `- Nguồn hero: ${Object.entries(report.hero_sources).map(([k, v]) => `${k} ${v}`).join(', ') || '—'}`,
    `- Giấy phép hero: ${Object.entries(report.licenses).map(([k, v]) => `${k} ${v}`).join(', ') || '—'}`,
    '',
    '## Theo loại',
    '',
    '| Loại | POI | Có hero |',
    '|---|---:|---:|',
    ...Object.entries(report.by_category).sort().map(([k, v]) => `| ${k} | ${v.pois} | ${v.hero} |`),
    '',
    '## Mẫu kiểm tra độ chính xác (đánh dấu Đúng/Sai cho từng hero)',
    '',
    '| POI | Hero | Bằng chứng | Điểm |',
    '|---|---|---|---:|',
    ...heroes.map((s) => `| ${s.name} | [${s.hero.title.replace(/\|/g, '/')}](${s.hero.page}) | ${s.hero.evidence}${s.hero.distance !== undefined ? ` ${s.hero.distance} m` : ''} | ${s.hero.final} |`),
    '',
    '## Chưa có ảnh',
    '',
    ...selection.filter((s) => !s.hero).map((s) => `- ${s.name} (${s.category}, ${s.candidates} ứng viên)`),
  ];
  const dir = resolve(root, '.local/poi/reports');
  await mkdir(dir, { recursive: true });
  await writeFile(resolve(dir, `images-${batch}.md`), lines.join('\n') + '\n');
  await writeFile(resolve(dir, `images-${batch}.json`), JSON.stringify(report, null, 1));
  console.log(lines.slice(0, 6).join('\n'));
  console.log(`Báo cáo: .local/poi/reports/images-${batch}.md`);
}

async function activate() {
  const client = await connectTravel(await travelUrl(args.env));
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT 1 FROM poi_media_batches WHERE id = $1', [batch]);
    if (!found.rowCount) throw new Error(`Không có batch ${batch}.`);
    // Two statements: the partial unique index allows only one active row at any moment.
    await client.query('UPDATE poi_media_batches SET is_active = false WHERE is_active AND id <> $1', [batch]);
    await client.query('UPDATE poi_media_batches SET is_active = true WHERE id = $1', [batch]);
    await client.query('COMMIT');
    console.log(`Batch ảnh đang hoạt động: ${batch}`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

const steps = { pull, harvest, select, load: store, gates, activate };
try {
  if (step === 'all') for (const name of ['pull', 'harvest', 'select', 'load', 'gates']) { console.log(`== ${name}`); await steps[name](); }
  else if (steps[step]) await steps[step]();
  else throw new Error('Lệnh: run.mjs <pull|harvest|select|load|gates|activate|all> [--batch id] [--env travel.env] [--province code] [--tiers golden|all] [--groups tourism,…|all] [--hero-only] [--into batch] [--replace] [--activate]');
  console.log(`HTTP: ${http.stats.requests} request, ${http.stats.cached} từ cache, ${http.stats.retries} thử lại`);
} catch (error) {
  console.error(explain(error));
  process.exitCode = 1;
}
