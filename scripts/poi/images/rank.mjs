import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { readJson, saveJson, sha } from './discover.mjs';
import { createHttp } from './http.mjs';
import { fold, normalizeAuthor, normalizeLicense, scoreCandidate, selectPhotos } from './lib.mjs';
import { localPhotoNames, photoNames } from './aliases.mjs';
import { inspectImage, nearDuplicate } from './quality.mjs';

export function licenseFor(info) {
  const meta = info?.meta;
  const license = normalizeLicense(meta);
  if (!license || !/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/.test(info.page)) return null;
  const all = [meta.License, meta.LicenseShortName, meta.LicenseUrl, meta.UsageTerms].join(' ');
  if (meta.LicenseUrl && !/^https?:\/\/creativecommons\.org\//i.test(meta.LicenseUrl)) return null;
  if (
    /(?:^|[\s/-])(?:nc|nd)(?:[\s/-]|$)|non[\s-]?commercial|no[\s-]?deriv|all rights reserved/i.test(
      all,
    )
  )
    return null;
  if (license.code === 'PD')
    return /^pd(?:-|$)|^public domain$/i.test(meta.License) &&
      /^public domain$/i.test(meta.LicenseShortName)
      ? license
      : null;
  if (license.code === 'CC0-1.0')
    return /^cc(?:-zero|0)(?:-1\.0)?$/i.test(meta.License) &&
      /^https?:\/\/creativecommons\.org\/publicdomain\/zero\/1\.0(?:\/|$)/i.test(meta.LicenseUrl)
      ? license
      : null;
  if (
    !normalizeAuthor(meta.Artist) ||
    !/^CC-BY(?:-SA)?-(?:1\.0|2\.0|2\.5|3\.0|4\.0)$/.test(license.code)
  )
    return null;
  const url =
    /^https?:\/\/creativecommons\.org\/licenses\/(by(?:-sa)?)\/(\d\.\d)(?:\/(?:[a-z]{2}(?:-[a-z]+)?\/)?(?:deed(?:\.[a-z-]+)?)?)?$/i.exec(
      meta.LicenseUrl ?? '',
    );
  if (!url || 'CC-' + url[1].toUpperCase() + '-' + url[2] !== license.code) return null;
  const code = license.code.toLowerCase();
  const jurisdiction = new URL(url[0]).pathname.split('/')[4];
  const codes = [code];
  if (/^[a-z]{2}(?:-[a-z]+)?$/i.test(jurisdiction))
    codes.push(code + '-' + jurisdiction.toLowerCase());
  if (!codes.includes(meta.License?.toLowerCase())) return null;
  if (normalizeLicense({ License: meta.LicenseShortName })?.code !== license.code) return null;
  return license;
}

export function photoURL(value) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (
      !url.username &&
      !url.password &&
      url.protocol === 'https:' &&
      ['thumb.wikimedia.org', 'upload.wikimedia.org'].includes(url.host) &&
      url.pathname.startsWith('/wikipedia/commons/')
    );
  } catch {
    return false;
  }
}

export function rankCandidates(poi, candidates, infos, link, rejected) {
  const ranked = new Map();
  if (!candidates?.length) return [];
  const subject = { ...poi, aliases: photoNames(poi) };
  const localSubject = { ...poi, aliases: localPhotoNames(poi) };
  const reject = (reason) => {
    rejected[reason] = (rejected[reason] ?? 0) + 1;
  };
  for (const { title, evidence } of candidates ?? []) {
    const info = infos[title];
    if (!info?.mime || !photoURL(info.thumburl) || !info.sha1) {
      reject('metadata');
      continue;
    }
    const license = licenseFor(info);
    if (!license) {
      reject('license');
      continue;
    }
    const score = scoreCandidate(
      evidence.kind === 'geo' && evidence.distance <= 150 ? localSubject : subject,
      info,
      evidence,
      { link },
    );
    if (evidence.kind !== 'manual') {
      const label = fold(info.title.slice(5));
      if (/^newone\b/.test(label)) {
        reject('watermark');
        continue;
      }
      if (
        /\b(1[89]\d\d|19[0-7]\d|archive|postcard|old photograph|combat|vietnam war|reconstruction|blueprint|construction site|stamp|memorial plaque|exhibition|restaurant|nha hang|hotel|khach san|under construction|cong truong xay dung|replica|ngai vang|hinh ngua|cannon|portrait|insect|turtle in|relics on display|antennas|soldiers|mandarin soldiers|cafe|ca phe|buffet|award|prize|trophy|crown|su kien|tuong phat|di lac bo tat)\b/.test(
          label,
        ) ||
        (/\b(view from|seen from|nhin tu|nhin ve tu|near|gan|next to|from the|phia sau|via he|bus stop|tru cau|buu dien|metro station|railway|station|ben xe|duong vao)\b/.test(
          label,
        ) &&
          ['geo', 'regional_category', 'regional_file', 'article'].includes(evidence.kind))
      ) {
        reject('subject');
        continue;
      }
    }
    const entry = { info, evidence, license, score };
    if (!selectPhotos([entry]).hero) {
      reject('match_or_quality');
      continue;
    }
    if (evidence.kind === 'category' && !link) {
      reject('unlinked_category');
      continue;
    }
    if (
      evidence.kind !== 'manual' &&
      /(?:^|[ _-])(?:interior|detail|model|drawing|floor plan|sculptures?|statues?|ceremony|souvenir|reproduction|engraving|stamps?|manuscript|artifact|exhibit|postcard|historical photo|tượng đài phụ|mô hình|hiện vật|bản vẽ|hình vẽ|lễ hội|nội thất|chi tiết)(?=[ _.,-]|$)/iu.test(
        info.title,
      )
    ) {
      reject('subject');
      continue;
    }
    const previous = ranked.get(info.sha1);
    if (
      !previous ||
      (previous.evidence.kind !== 'manual' &&
        (score.final > previous.score.final || evidence.kind === 'manual'))
    ) {
      // Map.set preserves the original position. A prior geotag must not change
      // the order of two explicitly reviewed choices for this POI.
      if (evidence.kind === 'manual') ranked.delete(info.sha1);
      ranked.set(info.sha1, entry);
    }
  }
  return [...ranked.values()].sort((a, b) =>
    a.evidence.kind === 'manual' && b.evidence.kind === 'manual'
      ? 0
      : Number(b.evidence.kind === 'manual') - Number(a.evidence.kind === 'manual') ||
        b.score.final - a.score.final ||
        a.info.title.localeCompare(b.info.title),
  );
}

const rounded = (n) => Math.round(n * 1000) / 1000;
// A bad view is unusable even for another alias of the same POI. A wrong match
// only excludes one association. A missing title with a key withholds that key.
export function exclusionFilter(rows) {
  const associations = new Set(),
    files = new Set();
  for (const row of rows) {
    if (row.scope === 'file' && row.title) files.add(row.title);
    else associations.add(row.key + '|' + (row.title || '*'));
  }
  return (key, title) =>
    files.has(title) || associations.has(key + '|*') || associations.has(key + '|' + title);
}
export const fileName = (title) => createHash('sha1').update(title).digest('hex') + '.bin';
export async function rank(dir, { alternatives = 1, baseline = [] } = {}) {
  const load = (name, optional) => readJson(dir, name + '.json', optional);
  const [pois, links, candidates, infos, excluded] = await Promise.all([
    load('pois'),
    load('links'),
    load('candidates'),
    load('infos'),
    load('exclude', []),
  ]);
  const skipped = exclusionFilter(excluded);
  const byKey = new Map(links.map((l) => [l.key, l]));
  const http = createHttp(resolve(dir, 'api-cache'), { log: console.log });
  const findings = { rejected: {}, errors: [], candidates: Object.keys(candidates).length };
  const attempts = new Map(),
    taken = new Set();
  await mkdir(resolve(dir, 'files'), { recursive: true });
  async function inspect(info) {
    const file = resolve(dir, 'files', fileName(info.title));
    const receipt = await readJson(dir, 'files/' + fileName(info.title) + '.json', null);
    if (receipt?.sourceSha1 === info.sha1) {
      const cached = await readFile(file).catch(() => null);
      if (cached && sha(cached) === receipt.sha256) return receipt;
    }
    const data = await http.bytes(info.thumburl);
    const pixels = await inspectImage(data);
    const result = {
      sourceSha1: info.sha1,
      sha256: sha(data),
      pixels,
      downloadedAt: new Date().toISOString(),
    };
    if (pixels.ok) {
      const temp = file + '.' + process.pid + '.tmp';
      await writeFile(temp, data);
      await rename(temp, file);
      await saveJson(dir, 'files/' + fileName(info.title) + '.json', result);
    }
    return result;
  }
  const selection = pois.map((p) => ({
    key: p.key,
    kind: p.kind,
    name: p.name_vi,
    category: p.category,
    tier: p.tier,
    province: p.province_code,
    candidates: candidates[p.key]?.length ?? 0,
    gallery: [],
  }));
  // Reserve every existing image before new claims compete for the remaining files.
  const pinned = new Set();
  for (const [i, row] of baseline.entries()) {
    const target = selection[i];
    if (!target || target.key !== row.key) throw Error('Baseline order mismatch');
    target.candidates = Math.max(target.candidates, row.candidates);
    if (!row.hero) continue;
    if (skipped(row.key, row.hero.title)) throw Error('Baseline contains excluded photo');
    selection[i] = row;
    pinned.add(row.key);
    taken.add(row.hero.sourceSha1);
    taken.add(row.hero.sha256);
  }
  const claims = pois
    .map((p, i) => ({
      poi: p,
      s: selection[i],
      ranked: pinned.has(p.key)
        ? []
        : rankCandidates(p, candidates[p.key], infos, byKey.get(p.key), findings.rejected),
    }))
    .filter((c) => c.ranked.length);
  claims.sort(
    (a, b) =>
      Number(b.ranked[0].evidence.kind === 'manual') -
        Number(a.ranked[0].evidence.kind === 'manual') ||
      b.ranked[0].score.match - a.ranked[0].score.match,
  );
  console.log('Eligible', claims.length, findings);
  let completed = 0,
    heroes = 0;
  for (const { poi, s, ranked } of claims) {
    const good = [];
    for (const { info, evidence, score, license } of ranked) {
      if (skipped(poi.key, info.title)) continue;
      if (taken.has(info.sha1)) continue;
      try {
        if (!attempts.has(info.sha1)) attempts.set(info.sha1, inspect(info));
        const { sha256, pixels } = await attempts.get(info.sha1);
        if (!pixels.ok || pixels.width < 800) {
          const reason = pixels.reason ?? 'width';
          findings.rejected[reason] = (findings.rejected[reason] ?? 0) + 1;
          continue;
        }
        if (taken.has(sha256) || good.some((f) => nearDuplicate(f.pixels.hash, pixels.hash)))
          continue;
        good.push({
          title: info.title,
          page: info.page,
          thumburl: info.thumburl,
          width: info.width,
          height: info.height,
          author: normalizeAuthor(info.meta.Artist),
          license,
          license_url: info.meta.LicenseUrl?.replace(/^http:/, 'https:') ?? null,
          evidence: evidence.kind,
          distance: evidence.distance,
          source: score.source,
          match: score.match,
          quality: rounded(0.6 * score.quality + 0.4 * pixels.quality),
          final: score.final,
          pixels,
          sha256,
          sourceSha1: info.sha1,
          rankScore: rounded(0.9 * score.final + 0.1 * pixels.quality),
        });
        if (good.length >= alternatives || evidence.kind === 'manual') break;
      } catch (error) {
        findings.errors.push({
          key: s.key,
          title: info.title,
          reason: String(error.message).split('https://')[0].slice(0, 100),
        });
      }
    }
    if (good.length) {
      s.hero = good.sort((a, b) => b.rankScore - a.rankScore)[0];
      taken.add(s.hero.sourceSha1);
      taken.add(s.hero.sha256);
      heroes++;
    }
    if (++completed % 20 === 0) {
      const progress = {
        at: new Date().toISOString(),
        completed,
        eligible: claims.length,
        heroes,
        requests: http.stats,
        errors: findings.errors.length,
      };
      await saveJson(dir, 'rank-progress.json', progress);
      console.log(
        'Inspected',
        completed,
        'heroes',
        heroes,
        http.stats,
        'errors',
        findings.errors.length,
      );
    }
  }
  await saveJson(dir, 'selection.json', selection);
  await saveJson(dir, 'rank-progress.json', {
    ...findings,
    at: new Date().toISOString(),
    completed,
    eligible: claims.length,
    heroes,
    requests: http.stats,
  });
  console.log('Selected', heroes, 'of', pois.length, 'errors', findings.errors.length);
  return selection;
}
