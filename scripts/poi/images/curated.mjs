// Offline import only. Discovery URLs are never fetched by this command.
import { createHash } from 'node:crypto';
import { readFile, realpath, stat, mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { readJson, saveJson, sha } from './discover.mjs';
import { exclusionFilter, fileName } from './rank.mjs';
import { inspectImage, nearDuplicate } from './quality.mjs';
import { scoreCandidate, qualityScore, HERO_THRESHOLD } from './lib.mjs';

const providers = new Map([
  ['pexels', 'Pexels'],
  ['flickr', 'Flickr'],
  ['panoramax', 'Panoramax'],
]);
const invalid = () => {
  throw Error('Invalid curated image or missing source evidence');
};
export function validateCredit(r, proof) {
  if (
    !providers.has(r.provider) ||
    !r.author?.trim() ||
    !r.title?.trim() ||
    !r.evidence?.trim() ||
    r.reviewed !== true ||
    !/^[0-9a-f]{64}$/.test(r.sha256)
  )
    invalid();
  if (r.provider === 'panoramax') {
    const id =
      /^https:\/\/panoramax\.openstreetmap\.fr\/api\/collections\/[a-f0-9-]{36}\/items\/([a-f0-9-]{36})$/.exec(
        r.page,
      )?.[1];
    if (
      !id ||
      id !== proof?.id ||
      r.license_evidence !== r.page ||
      r.license_code !== 'CC-BY-SA-4.0' ||
      r.license_url !== 'https://creativecommons.org/licenses/by-sa/4.0/' ||
      proof.properties?.license !== r.license_code ||
      !proof.providers?.some((p) => p.name === r.author && p.roles?.includes('producer')) ||
      !proof.links?.some((l) => l.rel === 'self' && l.href === r.page) ||
      !proof.links.some((l) => l.rel === 'license' && l.href === r.license_url) ||
      proof.assets?.hd?.href !== r.url ||
      r.url !==
        'https://panoramax.openstreetmap.fr/images/' +
          id.slice(0, 8).match(/../g).join('/') +
          '/' +
          id.slice(9) +
          '.jpg'
    )
      invalid();
    return { title: 'panoramax:' + id, license: { code: r.license_code, label: 'CC BY-SA 4.0' } };
  }
  if (r.provider === 'pexels') {
    const id = /^https:\/\/www\.pexels\.com\/photo\/[a-z0-9-]+-(\d+)\/$/.exec(r.page)?.[1];
    if (
      !id ||
      r.url.split('?')[0] !==
        'https://images.pexels.com/photos/' + id + '/pexels-photo-' + id + '.jpeg' ||
      r.license_url !== 'https://www.pexels.com/license/' ||
      r.license_code !== 'Pexels' ||
      r.license_evidence !== r.license_url ||
      !proof?.checked_at ||
      !Number.isFinite(Date.parse(proof.checked_at)) ||
      !['author', 'title', 'page', 'url', 'sha256', 'license_url'].every((k) => r[k] === proof[k])
    )
      invalid();
    return { title: 'pexels:' + id, license: { code: 'Pexels', label: 'Pexels License' } };
  }
  const id = /^https:\/\/www\.flickr\.com\/photos\/[A-Za-z0-9@_-]+\/(\d+)\/$/.exec(r.page)?.[1];
  const cc0 = r.license_url === 'https://creativecommons.org/publicdomain/zero/1.0/';
  const code =
    /^https:\/\/creativecommons\.org\/licenses\/(by(?:-sa)?)\/(2\.0|2\.5|3\.0|4\.0)\/$/.exec(
      r.license_url,
    );
  if (
    !id ||
    (cc0
      ? r.license_code !== 'CC0-1.0'
      : !code || r.license_code !== 'CC-' + code[1].toUpperCase() + '-' + code[2]) ||
    !/^https:\/\/live\.staticflickr\.com\/\d+\/\d+_[a-f0-9]+_[a-z0-9]+\.jpg$/.test(r.url) ||
    r.url.split('/').at(-1).split('_')[0] !== id ||
    !r.license_evidence?.startsWith('https://www.flickr.com/services/oembed/?') ||
    new URL(r.license_evidence).searchParams.get('url') !== r.page ||
    proof?.provider_name !== 'Flickr' ||
    proof.type !== 'photo' ||
    proof.web_page !== r.page ||
    proof.url !== r.url ||
    proof.author_name !== r.author ||
    proof.title !== r.title ||
    proof.license_url !== r.license_url ||
    Math.abs(proof.width - r.width) > 1 ||
    Math.abs(proof.height - r.height) > 1 ||
    !Number.isInteger(proof.width) ||
    !Number.isInteger(proof.height)
  )
    invalid();
  return {
    title: 'flickr:' + id,
    license: {
      code: r.license_code,
      label: cc0 ? 'CC0 1.0' : 'CC ' + code[1].toUpperCase() + ' ' + code[2],
    },
  };
}

export function curatedHero(poi, record, proof, pixels, sourceSha1) {
  const { title, license } = validateCredit(record, proof);
  const r = record;
  if (
    poi.key !== r.key ||
    poi.province_code !== r.province_code ||
    !pixels.ok ||
    pixels.width !== r.width ||
    pixels.height !== r.height ||
    !/^[0-9a-f]{40}$/.test(sourceSha1)
  )
    invalid();
  const info = { title: r.title, width: r.width, height: r.height, mime: 'image/jpeg' };
  // Flickr oEmbed supplies a 1024-wide derivative. Check its real resolution, never upscale.
  const flickr = r.provider === 'flickr' && r.width >= 1023 && r.height >= 640;
  if (
    (!qualityScore(info, { hero: true }) && !(flickr && qualityScore(info, { hero: false }))) ||
    r.width < 800
  )
    invalid();
  const { match, quality, final } = scoreCandidate(poi, info, { kind: 'manual' });
  if (final < HERO_THRESHOLD) invalid();
  return {
    title,
    page: r.page,
    thumburl: r.url,
    width: r.width,
    height: r.height,
    author: r.author,
    license,
    license_url: r.license_url,
    evidence: 'manual',
    source: r.provider,
    providerName: providers.get(r.provider),
    match,
    quality,
    final,
    rankScore: Math.round((0.9 * final + 0.1 * pixels.quality) * 1000) / 1000,
    pixels,
    sha256: r.sha256,
    sourceSha1,
    curation: { record, proof },
  };
}

async function bounded(base, name, limit) {
  const path = await realpath(resolve(base, name));
  const rel = relative(base, path);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || !/\.(?:jpg|jpeg|json)$/i.test(path))
    invalid();
  const s = await stat(path);
  if (!s.isFile() || s.size > limit) invalid();
  return readFile(path);
}
export async function importCurated(dir, file) {
  const manifest = await realpath(file),
    base = dirname(manifest);
  const rows = JSON.parse((await readFile(manifest, 'utf8')).replace(/^\uFEFF/, ''));
  if (!Array.isArray(rows) || !rows.length) invalid();
  const selection = await readJson(dir, 'selection.json');
  const known = new Map(selection.map((s) => [s.key, s]));
  const pois = new Map((await readJson(dir, 'pois.json')).map((p) => [p.key, p]));
  const rejected = exclusionFilter(await readJson(dir, 'exclude.json', []));
  const used = selection.filter((s) => s.hero).map((s) => s.hero);
  const pending = [];
  for (const r of rows) {
    const s = known.get(r.key);
    if (!s || s.hero || s.province !== r.province_code)
      throw Error('Unknown or occupied key ' + r.key);
    const bytes = await bounded(base, r.local_file, 20 * 1024 * 1024);
    if (sha(bytes) !== r.sha256 || bytes[0] !== 255 || bytes[1] !== 216) invalid();
    const proof = JSON.parse(
      (await bounded(base, r.evidence_file, 512 * 1024)).toString('utf8').replace(/^\uFEFF/, ''),
    );
    const h = curatedHero(
      pois.get(r.key),
      r,
      proof,
      await inspectImage(bytes),
      createHash('sha1').update(bytes).digest('hex'),
    );
    if (
      rejected(s.key, h.title) ||
      used.some(
        (x) =>
          x.title === h.title ||
          x.sha256 === h.sha256 ||
          nearDuplicate(x.pixels.hash, h.pixels.hash),
      )
    )
      throw Error('Excluded or duplicate image ' + h.title);
    s.hero = h;
    s.candidates++;
    used.push(h);
    pending.push(h);
  }
  await mkdir(resolve(dir, 'files'), { recursive: true });
  for (const h of pending) {
    const bytes = await bounded(base, h.curation.record.local_file, 20 * 1024 * 1024);
    if (sha(bytes) !== h.sha256) invalid();
    const path = resolve(dir, 'files', fileName(h.title));
    try {
      await writeFile(path, bytes, { flag: 'wx' });
    } catch (e) {
      if (e.code !== 'EEXIST' || sha(await readFile(path)) !== h.sha256) throw e;
    }
  }
  await saveJson(dir, 'selection.json', selection);
  console.log('Imported reviewed photos', pending.length);
}
