// Shared sources for the province CLI and the local six-region job.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { root } from '../../config.mjs';
import { parseCsv } from '../csv.mjs';
import { COMMONS_API, mediawiki, wikipediaApi } from './http.mjs';
import { normalizeAuthor, plainText } from './lib.mjs';

export async function manualOverrides() {
  try {
    const { records } = parseCsv(
      await readFile(resolve(root, 'data/poi/image_overrides.csv'), 'utf8'),
    );
    return records.filter((r) => r.key && r.commons_file);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export function titleBatches(titles) {
  const chunks = [];
  let current = [],
    length = 0;
  for (const title of new Set(titles)) {
    const size = encodeURIComponent(title).length + 3;
    if (current.length && (current.length === 50 || length + size > 6400)) {
      chunks.push(current);
      current = [];
      length = 0;
    }
    current.push(title);
    length += size;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

export async function imageInfo(http, titles, onBatch) {
  const infos = Object.create(null);
  for (const group of titleBatches(titles)) {
    const pages = await mediawiki(
      http,
      COMMONS_API,
      {
        action: 'query',
        titles: group.join('|'),
        redirects: '1',
        prop: 'imageinfo|categories',
        cllimit: 'max',
        iiprop: 'url|size|mime|sha1|extmetadata',
        iiurlwidth: '1280',
        iiextmetadatafilter:
          'License|LicenseShortName|LicenseUrl|Artist|Credit|ImageDescription|AttributionRequired|UsageTerms|ObjectName',
      },
      { max: 20 },
    );
    const aliases = new Map();
    for (const body of pages) {
      for (const n of [...(body.query?.normalized ?? []), ...(body.query?.redirects ?? [])])
        aliases.set(n.from, n.to);
      for (const page of body.query?.pages ?? []) {
        const entry = (infos[page.title] ??= { title: page.title, categories: [] });
        entry.categories.push(
          ...(page.categories ?? []).map((c) => c.title.replace(/^Category:/, '')),
        );
        const ii = page.imageinfo?.[0];
        if (!ii) continue;
        const meta = Object.fromEntries(
          Object.entries(ii.extmetadata ?? {}).map(([k, v]) => [k, v?.value]),
        );
        Object.assign(entry, {
          width: ii.width,
          height: ii.height,
          mime: ii.mime,
          sha1: ii.sha1,
          url: ii.url,
          thumburl: ii.thumburl,
          thumbwidth: ii.thumbwidth,
          thumbheight: ii.thumbheight,
          page: ii.descriptionurl,
          meta,
          author: normalizeAuthor(meta.Artist) ?? normalizeAuthor(meta.Credit),
          description: plainText(meta.ImageDescription).slice(0, 500),
        });
      }
    }
    for (const [from, to] of [...aliases].reverse())
      if (infos[to] && !infos[from]) infos[from] = infos[to];
    if (onBatch) await onBatch(infos, group);
  }
  return infos;
}

export async function articlePhotos(http, lang, titles) {
  const photos = new Map();
  for (const group of titleBatches(titles)) {
    const pages = await mediawiki(http, wikipediaApi(lang), {
      action: 'query',
      prop: 'pageimages',
      piprop: 'name',
      pilimit: 'max',
      redirects: '1',
      titles: group.join('|'),
    });
    const aliases = new Map();
    for (const body of pages) {
      for (const n of [...(body.query?.normalized ?? []), ...(body.query?.redirects ?? [])])
        aliases.set(n.from, n.to);
      for (const page of body.query?.pages ?? [])
        if (page.pageimage) photos.set(page.title, 'File:' + page.pageimage);
    }
    for (const [from, to] of [...aliases].reverse())
      if (photos.has(to)) photos.set(from, photos.get(to));
  }
  return photos;
}
