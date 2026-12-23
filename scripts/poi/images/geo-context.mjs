// Recover descriptive Commons labels for camera filenames such as DSC_1234.jpg.
// Only the nearest few pages per POI need a second query, irrespective of city density.
import { resolve } from 'node:path';
import { createHttp, mediawiki, COMMONS_API } from './http.mjs';
import { readJson, saveJson } from './discover.mjs';
import { distanceMeters, isArea, plainText } from './lib.mjs';

export function contextPages(pois, pages, { limit = 5, pointRadius = 100 } = {}) {
  const grid = new Map(),
    bin = (n) => Math.floor(n * 200);
  for (const page of pages) {
    const key = bin(page.lat) + '/' + bin(page.lon);
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(page);
  }
  const selected = new Set();
  for (const poi of pois) {
    if (poi.coord_pileup) continue;
    const x = bin(poi.latitude),
      y = bin(poi.longitude);
    const radius = isArea(poi.category) ? 300 : pointRadius;
    const found = [];
    for (let a = x - 1; a <= x + 1; a++)
      for (let b = y - 1; b <= y + 1; b++) {
        for (const page of grid.get(a + '/' + b) ?? []) {
          const d = distanceMeters(poi.latitude, poi.longitude, page.lat, page.lon);
          if (d <= radius) found.push({ page, d });
        }
      }
    for (const { page } of found.sort((a, b) => a.d - b.d).slice(0, limit))
      selected.add(page.pageid);
  }
  return pages.filter((p) => selected.has(p.pageid));
}

export async function contextIndex(dir, { extended = false } = {}) {
  const pois = await readJson(dir, 'pois.json');
  const all = await readJson(dir, 'geo/pages.json');
  let pages = contextPages(pois, all);
  const name = extended ? 'context-extra' : 'context';
  if (extended) {
    const primary = new Set(pages.map((p) => p.pageid));
    pages = contextPages(pois, all, { limit: 20, pointRadius: 150 }).filter(
      (p) => !primary.has(p.pageid),
    );
  }
  const http = createHttp(resolve(dir, 'geo/context-cache'), { log: console.log });
  const files = [];
  console.log('Nearby pages for description checks', pages.length);
  const deferred = [];
  for (let n = 0; n < pages.length; n += 50) {
    const group = pages.slice(n, n + 50);
    const ids = group.map((p) => p.pageid);
    try {
      const [body] = await mediawiki(
        http,
        COMMONS_API,
        {
          action: 'query',
          pageids: ids.join('|'),
          prop: 'categories|imageinfo',
          cllimit: 'max',
          clshow: '!hidden',
          iiprop: 'extmetadata',
          iiextmetadatafilter: 'ImageDescription',
        },
        { max: 1, gapMs: 1500 },
      );
      if (!body.query?.pages) throw Error('Missing Commons pages');
      for (const row of body.query.pages) {
        if (row.ns !== 6 || row.missing || !/\.(?:jpe?g|webp|png|tiff?)$/i.test(row.title))
          continue;
        const loc = group.find((p) => p.pageid === row.pageid);
        if (!loc) continue;
        const categories = (row.categories ?? []).map((c) => c.title.slice('Category:'.length));
        const description = plainText(
          row.imageinfo?.[0]?.extmetadata?.ImageDescription?.value,
        ).slice(0, 500);
        if (categories.length || description)
          files.push({ ...loc, title: row.title, categories, description });
      }
      if (body.continue) deferred.push({ offset: n, reason: 'categories_truncated' });
    } catch (e) {
      deferred.push({ offset: n, reason: String(e.message).split('https://')[0].slice(0, 90) });
    }
    if (n % 500 === 0 || n + 50 >= pages.length) {
      const progress = {
        at: new Date().toISOString(),
        processed: n + group.length,
        total: pages.length,
        labels: files.length,
        deferred,
        stats: http.stats,
      };
      await saveJson(dir, 'geo/' + name + '.json', files);
      await saveJson(dir, 'geo/' + name + '-progress.json', progress);
      console.log(
        'Descriptions',
        progress.processed,
        progress.total,
        progress.labels,
        'deferred',
        deferred.length,
      );
    }
  }
  return deferred;
}
