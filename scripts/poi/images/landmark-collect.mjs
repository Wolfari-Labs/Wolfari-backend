import { resolve } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHttp } from './http.mjs';
import { imageInfo, titleBatches } from './commons.mjs';
import { readJson, saveJson, sha } from './discover.mjs';
import { normalizeAuthor } from './lib.mjs';
import { rankCandidates, fileName, exclusionFilter } from './rank.mjs';
import { inspectImage, nearDuplicate } from './quality.mjs';

// A public-domain label can conflict with restrictions written in the caption.
export function conflictingTerms(info) {
  return /phi thương mại|không (?:được )?(?:dùng|sử dụng).{0,50}thương mại|non[ -]?commercial|not for commercial|all rights reserved/i.test(
    [info?.description, info?.meta?.ImageDescription].join(' ').normalize('NFC'),
  );
}
export async function collectLandmarks(dir, base, manifest, output) {
  const catalogue = new Map((await readJson(dir, 'catalog.json')).map((p) => [p.key, p]));
  const blocked = exclusionFilter(await readJson(base, 'exclude.json'));
  const parent = (await readJson(base, 'selection.json')).filter((s) => s.hero);
  const prior = parent.flatMap((s) => [s.hero, ...(s.gallery ?? [])]);
  const used = new Set(prior.flatMap((h) => [h.title, h.sha256, h.sourceSha1]));
  const http = createHttp(resolve(dir, 'cache'), { log: console.log });
  const infos = {
    ...(await readJson(base, 'infos.json')),
    ...(await readJson(dir, output + '-infos.json', {})),
  };
  const rows = await readJson(dir, manifest + '.json');
  const pending = new Set();
  for (const r of rows) {
    const p = catalogue.get(r.key);
    if (!p || p.province_code !== r.province_code || !r.evidence?.trim() || !r.titles?.length)
      throw Error('Invalid landmark ' + r.key);
    for (const title of r.titles) {
      if (!/^File:[^|\r\n]+\.(jpe?g|png|webp|tiff?)$/i.test(title))
        throw Error('Invalid title ' + title);
      if (!infos[title] && !used.has(title)) pending.add(title);
    }
  }
  const extra = await readJson(dir, output + '-infos.json', {});
  for (const group of titleBatches(pending)) {
    const values = await imageInfo(http, group);
    Object.assign(infos, values);
    Object.assign(extra, values);
    await saveJson(dir, output + '-infos.json', extra);
  }
  await mkdir(resolve(dir, 'files'), { recursive: true });
  const out = [],
    errors = [],
    seen = new Set(),
    jobs = [];
  for (const r of rows) {
    const p = catalogue.get(r.key);
    for (const choice of rankCandidates(
      p,
      r.titles.map((title) => ({ title, evidence: { kind: 'manual' } })),
      infos,
      null,
      {},
    )) {
      const { info } = choice,
        id = r.key + '|' + info.title;
      if (
        conflictingTerms(info) ||
        seen.has(id) ||
        blocked(r.key, info.title) ||
        used.has(info.title) ||
        used.has(info.sha1)
      )
        continue;
      seen.add(id);
      jobs.push({ r, p, choice });
    }
  }
  let index = 0;
  async function work() {
    while (index < jobs.length) {
      const {
        r,
        p,
        choice: { info, score, license },
      } = jobs[index++];
      const name = fileName(info.title);
      try {
        let data;
        for (const path of [
          dir,
          base,
          resolve(base, '../dss6-20261222b'),
          resolve(base, '../dss6-20261222'),
        ]) {
          try {
            const bytes = await readFile(resolve(path, 'files', name));
            const receipt = await readJson(path, 'files/' + name + '.json', null);
            if (receipt?.sourceSha1 === info.sha1 && receipt.sha256 === sha(bytes)) {
              data = bytes;
              break;
            }
          } catch (e) {
            if (e.code !== 'ENOENT') throw e;
          }
        }
        if (!data) data = await http.bytes(info.thumburl);
        const pixels = await inspectImage(data),
          sha256 = sha(data);
        if (
          !pixels.ok ||
          pixels.width < 800 ||
          used.has(sha256) ||
          prior.some((h) => nearDuplicate(h.pixels.hash, pixels.hash))
        )
          continue;
        await writeFile(resolve(dir, 'files', name), data);
        await saveJson(dir, 'files/' + name + '.json', { sha256, sourceSha1: info.sha1, pixels });
        const hero = {
          title: info.title,
          page: info.page,
          thumburl: info.thumburl,
          width: info.width,
          height: info.height,
          author: normalizeAuthor(info.meta.Artist),
          license,
          license_url: info.meta.LicenseUrl?.replace(/^http:/, 'https:') ?? null,
          evidence: 'manual',
          source: 'manual',
          match: score.match,
          quality: score.quality,
          final: score.final,
          pixels,
          sha256,
          sourceSha1: info.sha1,
          rankScore: Math.round((0.9 * score.final + 0.1 * pixels.quality) * 1000) / 1000,
        };
        out.push({
          key: p.key,
          name: p.name_vi,
          province: p.province_code,
          kind: p.kind,
          category: p.category,
          reason: r.evidence,
          hero,
          gallery: [],
        });
        if (out.length % 25 === 0) {
          console.log(out.length, index, jobs.length, http.stats);
          await saveJson(dir, output + '-progress.json', out);
        }
      } catch (e) {
        errors.push([info.title, e.message.slice(0, 120)]);
      }
    }
  }
  await Promise.all([work(), work()]);
  await saveJson(
    dir,
    output + '.json',
    out.sort((a, b) => a.key.localeCompare(b.key) || a.hero.title.localeCompare(b.hero.title)),
  );
  await saveJson(dir, output + '-errors.json', errors);
  console.log('Done', output, rows.length, jobs.length, out.length, errors.length, http.stats);
}
