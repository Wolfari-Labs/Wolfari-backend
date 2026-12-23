import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { articlePhotos, imageInfo, manualOverrides, titleBatches } from './commons.mjs';
import { COMMONS_API, createHttp, mediawiki } from './http.mjs';
import { isAdministrativeEntity } from './entities.mjs';
import { localPhotoNames, photoNames } from './aliases.mjs';
import {
  distanceMeters,
  fold,
  linkEntities,
  matchRadius,
  mentionsName,
  poiNames,
  sameName,
  similarity,
} from './lib.mjs';

export const sha = (data) => createHash('sha256').update(data).digest('hex');
export async function readJson(dir, file, fallback) {
  try {
    return JSON.parse(await readFile(resolve(dir, file), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw error;
  }
}
export async function saveJson(dir, file, data) {
  const target = resolve(dir, file);
  const temp = target + '.' + process.pid + '.tmp';
  await writeFile(temp, JSON.stringify(data));
  await rename(temp, target);
}

const regions =
  /^(ha noi|hanoi|hue|da nang|danang|quang ninh|ha long|hai phong|hai phong city|ho chi minh|ho chi minh city|saigon|sai gon|tp hcm|viet nam|vietnam|hoi an|vung tau|ba ria|binh duong)$/;
const generic =
  /^(di tich|di tich lich su|danh lam thang canh|khu du lich|nha tho|nha tho lon|den tho|cho dem|trung tam|pho co|cong vien|thanh pho|du lich|chua|bao tang|cau|nha hat|khu vui choi|quang truong|bai bien|temple|museum|park|church|beach|market|old town|night market|cathedral|pagoda|bridge)$/;
export const specific = (name) =>
  name.length >= 5 &&
  name.includes(' ') &&
  !regions.test(name) &&
  !generic.test(name) &&
  !/^(?:quan |huyen |phuong |xa |thi xa |thanh pho |tinh |giao phan |district |ward |bo ho$)/.test(
    name,
  );
const labelsOf = (item) => [item.label_vi, item.label_en, ...(item.aliases ?? [])].filter(Boolean);
const raster = (file) => /^File:[^|]+\.(?:jpe?g|png|webp|tiff?)$/i.test(file);

// A district name in a business address must not make a district panorama the business's photo.
export function strongIdentity(poi, item) {
  const labels = labelsOf(item).map(fold).filter(specific);
  const names = poiNames(poi).filter(specific);
  if (sameName(poi, labels) && names.some((n) => labels.includes(n))) return true;
  if (poi.coord_pileup) return false;
  return names.some((name) =>
    labels.some((label) => {
      if (name.length < 7 || label.length < 7) return false;
      if (similarity(name, label) >= 0.78) return true;
      if (name.startsWith(label + ' ') && label.split(' ').length >= 3) return true;
      if (
        label.startsWith(name + ' ') &&
        (name.split(' ').length >= 3 || regions.test(label.slice(name.length + 1)))
      )
        return true;
      return false;
    }),
  );
}

export function trustedLinks(pois, items, osm) {
  items = items.filter((item) => !isAdministrativeEntity(item));
  const tags = new Map(osm.filter((r) => r.wikidata).map((r) => [r.source_id, r.wikidata]));
  const known = new Set(items.map((i) => i.qid));
  const osmWikidata = new Map(
    pois
      .filter((p) => p.osm_ref && known.has(tags.get(p.osm_ref)))
      .map((p) => [p.key, tags.get(p.osm_ref)]),
  );
  return linkEntities(pois, items, { osmWikidata }).filter(
    ({ poi, item, method }) => item && (method === 'osm_tag' || strongIdentity(poi, item)),
  );
}

// Some local OSM records have a Wikipedia tag but no corresponding coordinates in Wikidata.
// Reuse a dedicated article/category only with an exact alias and the same nearby feature.
export function osmArticleLinks(pois, records, links) {
  const usedKeys = new Set(links.map((l) => l.poi.key));
  const usedIds = new Set(links.map((l) => l.qid));
  const items = [];
  for (const row of records) {
    const article = /^(vi|en):([^|#\r\n]+)$/.exec(row.wiki ?? '');
    const category = /^Category:([^|#\r\n]+)$/.exec(row.commons ?? '');
    if (!article && !category) continue;
    const qid = /^Q\d+$/.test(row.wikidata) ? row.wikidata : 'osm:' + row.source_id;
    if (usedIds.has(qid)) continue;
    items.push({
      ...row,
      qid,
      label_vi: row.name_vi,
      label_en: row.name_en,
      ...(article ? { ['wiki_' + article[1]]: article[2] } : {}),
      commons_category: category?.[1],
    });
  }
  return trustedLinks(pois, items, [])
    .filter(
      ({ poi, item }) =>
        !usedKeys.has(poi.key) &&
        !poi.coord_pileup &&
        sameName(
          poi,
          labelsOf(item).filter((n) => specific(fold(n))),
        ) &&
        distanceMeters(poi.latitude, poi.longitude, item.latitude, item.longitude) <= 150,
    )
    .map((link) => ({ ...link, method: 'osm_name_geo' }));
}

// Match a whole name within a radius. The index avoids scanning every file for every POI.
export function geoCandidates(pois, files, add) {
  const grid = new Map();
  const cell = (x) => Math.floor(x * 50);
  for (const poi of pois) {
    if (poi.coord_pileup) continue;
    const names = poiNames({ ...poi, aliases: localPhotoNames(poi) }).filter(specific);
    if (!names.length) continue;
    const index = cell(poi.latitude) + '/' + cell(poi.longitude);
    if (!grid.has(index)) grid.set(index, []);
    grid.get(index).push({
      poi,
      names,
      full: new Set(photoNames(poi).map(fold)),
      radius: matchRadius(poi.category),
    });
  }
  for (const file of files) {
    if (!raster(file.title) || !Number.isFinite(file.lat) || !Number.isFinite(file.lon)) continue;
    const title = ' ' + fold(file.title.slice(5)) + ' ';
    const labels = (file.categories ?? []).map(fold);
    const caption = ' ' + fold(file.description) + ' ';
    const x = cell(file.lat),
      y = cell(file.lon);
    for (let a = x - 1; a <= x + 1; a++)
      for (let b = y - 1; b <= y + 1; b++) {
        for (const { poi, names, full, radius } of grid.get(a + '/' + b) ?? []) {
          if (
            Math.abs(poi.latitude - file.lat) > radius / 110000 ||
            Math.abs(poi.longitude - file.lon) > radius / 100000
          )
            continue;
          const inTitle = names.some((name) => title.includes(' ' + name + ' '));
          const d = distanceMeters(poi.latitude, poi.longitude, file.lat, file.lon);
          if (d > radius) continue;
          const context =
            !inTitle &&
            names.some(
              (name) =>
                labels.includes(name) ||
                (name.split(' ').length >= 3 &&
                  (caption.startsWith(' ' + name + ' ') ||
                    (d <= 120 &&
                      (caption.includes(' ' + name + ' ') ||
                        labels.some((l) => (' ' + l + ' ').includes(' ' + name + ' ')))))),
            );
          if (!inTitle && !context) continue;
          if (
            d > 150 &&
            !names.some((n) => full.has(n) && (title.includes(' ' + n + ' ') || labels.includes(n)))
          )
            continue;
          if (d <= radius && (!context || d <= 300))
            add(poi.key, file.title, { kind: 'geo', distance: Math.round(d), context });
        }
      }
  }
}

export async function discover(dir, { categories = true } = {}) {
  const pois = await readJson(dir, 'pois.json');
  const items = await readJson(dir, 'entities/items.json');
  const osm = await readJson(dir, 'osm-raw.json', []);
  const files = [
    ...new Map(
      [
        ...(await readJson(dir, 'geo/seed-files.json', [])),
        ...(await readJson(dir, 'geo/files.json', [])),
        ...(await readJson(dir, 'geo/context.json', [])),
        ...(await readJson(dir, 'geo/context-extra.json', [])),
      ].map((f) => [f.title, f]),
    ).values(),
  ];
  const pages = await readJson(dir, 'viwiki/pages.json', []);
  const cache = resolve(dir, 'api-cache');
  await mkdir(cache, { recursive: true });
  const http = createHttp(cache, { log: console.log });
  const links = trustedLinks(pois, items, osm);
  links.push(...osmArticleLinks(pois, osm, links));
  const candidates = new Map(pois.map((p) => [p.key, []]));
  const add = (key, title, evidence) => {
    if (!raster(title) || !candidates.has(key)) return;
    const list = candidates.get(key);
    title = title.replaceAll('_', ' ').normalize('NFC');
    if (!list.some((c) => c.title === title && c.evidence.kind === evidence.kind))
      list.push({ title, evidence });
  };
  for (const row of await manualOverrides()) add(row.key, row.commons_file, { kind: 'manual' });
  const byOsm = new Map(osm.map((r) => [r.source_id, r]));
  for (const poi of pois) {
    const row = byOsm.get(poi.osm_ref);
    if (row?.commons) add(poi.key, row.commons, { kind: 'osm_file' });
    const file = /^https:\/\/commons\.wikimedia\.org\/wiki\/(File:[^?#]+)/.exec(row?.image ?? '');
    if (file) add(poi.key, decodeURIComponent(file[1]), { kind: 'osm_file' });
  }
  const errors = [],
    sampledCategories = [];
  async function optional(source, job) {
    try {
      return await job();
    } catch (error) {
      const message = String(error.message).split('https://')[0].slice(0, 120);
      console.log('Deferred', source, message);
      errors.push({ source, message });
      return null;
    }
  }
  for (const link of links) {
    for (const title of [link.item.p18, ...(link.item.images ?? [])])
      add(link.poi.key, title, { kind: 'p18' });
  }
  console.log('Inputs', {
    pois: pois.length,
    items: items.length,
    links: links.length,
    geo: files.length,
    pages: pages.length,
  });
  for (const lang of ['vi', 'en']) {
    const article = (l) => l.item['wiki_' + lang];
    for (const group of titleBatches(links.map(article).filter(Boolean))) {
      const photos = await optional('wiki-' + lang, () => articlePhotos(http, lang, group));
      if (photos)
        for (const link of links) add(link.poi.key, photos.get(article(link)), { kind: 'lead' });
    }
  }
  const linked = new Set(links.map((l) => l.poi.key));
  const localized = pages
    .filter(
      (p) =>
        (p.pageimage || p.images?.length) &&
        p.title &&
        Number.isFinite(p.lat) &&
        Number.isFinite(p.lon),
    )
    .map((p) => ({
      qid: p.qid || 'vi:' + p.title,
      latitude: p.lat,
      longitude: p.lon,
      label_vi: p.title,
      wiki_vi: p.title,
      image: p.pageimage,
      images: p.images,
    }));
  for (const l of trustedLinks(pois, localized, [])) {
    if (linked.has(l.poi.key) && !links.some((m) => m.poi.key === l.poi.key && m.qid === l.qid))
      continue;
    add(l.poi.key, l.item.image, { kind: 'lead' });
    for (const title of l.item.images ?? []) add(l.poi.key, title, { kind: 'article' });
    if (!linked.has(l.poi.key)) {
      links.push(l);
      linked.add(l.poi.key);
    }
  }
  geoCandidates(pois, files, add);
  const byKey = new Map(pois.map((p) => [p.key, p]));
  // Optional additions from visual review. Keep provenance and still check the files and rights.
  for (const file of ['golden/matches.json', 'geo/supplement.json']) {
    for (const record of await readJson(dir, file, [])) {
      const poi = byKey.get(record.key);
      if (
        !poi ||
        (file.startsWith('golden/') && poi.kind !== 'golden') ||
        poi.province_code !== record.province_code ||
        !record.evidence?.trim()
      )
        throw Error('Invalid reviewed photo at ' + record.key);
      for (const title of record.titles)
        add(poi.key, title, { kind: 'manual', review: record.evidence });
    }
  }
  for (const [source, kind] of [
    ['matches', 'regional_category'],
    ['direct-matches', 'regional_file'],
  ]) {
    for (const record of await readJson(dir, 'categories/' + source + '.json', [])) {
      const poi = byKey.get(record.key);
      if (
        !poi ||
        poi.coord_pileup ||
        poi.province_code !== record.province_code ||
        !record.evidence ||
        !record.category
      )
        continue;
      for (const title of record.titles.slice(0, 16))
        add(poi.key, title, { kind, category: record.category, parent: record.evidence });
    }
  }
  const infos = await readJson(dir, 'infos.json', {});
  async function flush() {
    await saveJson(
      dir,
      'links.json',
      links.map(({ poi, item, method, score, qid }) => ({
        key: poi.key,
        kind: poi.kind,
        method,
        score,
        qid: /^Q\d+$/.test(qid) ? qid : undefined,
        commons_category: item.commons_category,
        wiki_vi: item.wiki_vi,
        wiki_en: item.wiki_en,
        label_vi: item.label_vi,
        label_en: item.label_en,
      })),
    );
    await saveJson(
      dir,
      'candidates.json',
      Object.fromEntries([...candidates].filter(([, c]) => c.length)),
    );
    await saveJson(dir, 'infos.json', infos);
    await saveJson(dir, 'discover-progress.json', {
      at: new Date().toISOString(),
      items: items.length,
      links: links.length,
      files: files.length,
      pages: pages.length,
      metadata: Object.keys(infos).length,
      requests: http.stats,
      sampledCategories,
      errors,
    });
  }
  async function fetchInfo() {
    const titles = [...new Set([...candidates.values()].flat().map((c) => c.title))].filter(
      (t) => !Object.hasOwn(infos, t),
    );
    for (const group of titleBatches(titles)) {
      const data = await optional('metadata:' + sha(group.join('|')), () => imageInfo(http, group));
      if (data) Object.assign(infos, data);
    }
    await flush();
    console.log(
      'Metadata',
      Object.keys(infos).length,
      'POI candidates',
      [...candidates.values()].filter((c) => c.length).length,
      http.stats,
    );
  }
  await fetchInfo();
  if (categories) {
    let count = 0;
    for (const { poi, item } of links.filter((l) => l.item.commons_category)) {
      const title = 'Category:' + item.commons_category;
      const result = await optional(title, () =>
        mediawiki(
          http,
          COMMONS_API,
          {
            action: 'query',
            list: 'categorymembers',
            cmtitle: title,
            cmtype: 'file',
            cmlimit: '100',
          },
          { max: candidates.get(poi.key).length ? 1 : 4, gapMs: 1100 },
        ),
      );
      if (result) {
        if (result.at(-1)?.continue) sampledCategories.push(title);
        const names = [...poiNames(poi), ...labelsOf(item).map(fold)].filter(specific);
        const members = result
          .flatMap((page) => page.query?.categorymembers ?? [])
          .filter((m) => raster(m.title) && mentionsName(m.title, names));
        // Spread the sample across the category instead of selecting a single alphabetical burst.
        const quota = Math.min(10, members.length);
        for (let n = 0; n < quota; n++)
          add(poi.key, members[Math.floor((n * members.length) / quota)].title, {
            kind: 'category',
          });
      }
      if (++count % 25 === 0) {
        console.log('Categories', count);
        await fetchInfo();
      }
    }
    await fetchInfo();
    // A geolocated category can describe the subject when individual photos lack EXIF GPS.
    // Match the complete typed name, never a city, a substring, or a generic near neighbour.
    const locations = await readJson(dir, 'geo/categories.json', []);
    const names = new Map();
    for (const poi of pois) {
      if (poi.coord_pileup || linked.has(poi.key)) continue;
      for (const name of new Set(photoNames(poi).map(fold).filter(specific))) {
        if (!names.has(name)) names.set(name, []);
        names.get(name).push(poi);
      }
    }
    for (const location of locations) {
      if (!location.title.startsWith('Category:')) continue;
      const name = fold(location.title.slice(9).split(/[,()]/)[0]);
      const nearby = (names.get(name) ?? []).filter(
        (poi) =>
          distanceMeters(poi.latitude, poi.longitude, location.lat, location.lon) <=
          matchRadius(poi.category),
      );
      if (!nearby.length || nearby.every((p) => candidates.get(p.key).length >= 5)) continue;
      const result = await optional(location.title, () =>
        mediawiki(
          http,
          COMMONS_API,
          {
            action: 'query',
            list: 'categorymembers',
            cmtitle: location.title,
            cmtype: 'file',
            cmlimit: '100',
          },
          { max: 4, gapMs: 1100 },
        ),
      );
      if (result?.at(-1)?.continue) sampledCategories.push(location.title);
      const photos = (result ?? [])
        .flatMap((page) => page.query?.categorymembers ?? [])
        .filter((m) => raster(m.title));
      for (const poi of nearby) {
        const aliases = photoNames(poi).map(fold).filter(specific);
        for (const member of photos.filter((m) => mentionsName(m.title, aliases)).slice(0, 10))
          add(poi.key, member.title, {
            kind: 'regional_category',
            category: location.title.slice(9),
            parent: 'geotag',
            distance: Math.round(
              distanceMeters(poi.latitude, poi.longitude, location.lat, location.lon),
            ),
          });
      }
    }
    await fetchInfo();
  }
  return { errors };
}
