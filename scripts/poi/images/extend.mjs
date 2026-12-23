import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { readJson, saveJson, sha } from './discover.mjs';
import { imageInfo } from './commons.mjs';
import { createHttp } from './http.mjs';
import { reviewedBatch } from './local-batch.mjs';
import { verifyInput } from './local-scope.mjs';
import { fileName, rank } from './rank.mjs';

export function claimsFor(rows, baseline) {
  const known = new Map(baseline.map((s) => [s.key, s]));
  const claims = Object.create(null);
  if (!Array.isArray(rows) || !rows.length) throw Error('Empty candidate list');
  for (const r of rows) {
    const p = known.get(r.key);
    if (
      !p ||
      p.hero ||
      r.province_code !== p.province ||
      !r.evidence?.trim() ||
      !Array.isArray(r.titles) ||
      !r.titles.length
    )
      throw Error('Invalid or occupied key ' + r.key);
    const list = (claims[r.key] ??= []);
    for (const name of r.titles) {
      const title = name.replaceAll('_', ' ').normalize('NFC').trim();
      if (!/^File:[^|\r\n]+\.(?:jpe?g|png|webp|tiff?)$/i.test(title))
        throw Error('Expected Commons file title');
      if (!list.some((c) => c.title === title))
        list.push({ title, evidence: { kind: 'manual', review: r.evidence } });
    }
  }
  return claims;
}

// Rerun with the same parent and a cumulative manifest after each rejection round.
export async function extend(dir, reuse, file) {
  const from = resolve(dirname(dir), reuse);
  const prior = await reviewedBatch(from);
  const { run } = await verifyInput(dir);
  if (prior.run.input_sha256 !== run.input_sha256 || prior.run.snapshot_id !== run.snapshot_id)
    throw Error('Different catalogue');
  const baseline = await readJson(from, 'selection.json');
  const rows = JSON.parse((await readFile(resolve(file), 'utf8')).replace(/^\uFEFF/, ''));
  const claims = claimsFor(rows, baseline);
  const current = await readJson(dir, 'selection.json', []);
  if (current.some((s, i) => s.hero?.curation && !baseline[i]?.hero))
    throw Error('Import curated photos after the last extension or start a new batch');
  const exclusions = await readJson(dir, 'exclude.json', []);
  const inherited = await readJson(from, 'exclude.json', []);
  const ids = new Set(exclusions.map((e) => JSON.stringify([e.key, e.title, e.scope])));
  if (inherited.some((e) => !ids.has(JSON.stringify([e.key, e.title, e.scope]))))
    throw Error('Missing parent exclusions, prepare with --reuse');
  await mkdir(resolve(dir, 'files'), { recursive: true });
  for (const s of prior.accepted) {
    const name = fileName(s.hero.title),
      path = resolve(dir, 'files', name);
    const data = await readFile(resolve(from, 'files', name));
    if (sha(data) !== s.hero.sha256) throw Error('Parent photo changed');
    try {
      await writeFile(path, data, { flag: 'wx' });
    } catch (e) {
      if (e.code !== 'EEXIST' || sha(await readFile(path)) !== s.hero.sha256) throw e;
    }
  }
  const infos = {
    ...(await readJson(dir, 'infos.json', {})),
    ...(await readJson(from, 'infos.json')),
  };
  const missing = Object.values(claims)
    .flat()
    .map((c) => c.title)
    .filter((t) => !infos[t]);
  const http = createHttp(resolve(dir, 'api-cache'), { log: console.log });
  Object.assign(infos, await imageInfo(http, missing));
  await saveJson(dir, 'infos.json', infos);
  await saveJson(dir, 'links.json', await readJson(from, 'links.json'));
  await saveJson(dir, 'candidates.json', claims);
  const selected = await rank(dir, { baseline });
  await saveJson(dir, 'extension.json', {
    at: new Date(),
    reuse,
    parent: prior.fingerprint,
    manifest_sha256: sha(JSON.stringify(rows)),
    previous: prior.accepted.length,
    selected: selected.filter((s) => s.hero).length,
  });
}
