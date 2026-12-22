import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { root } from '../../config.mjs';
import { readJson, saveJson, sha } from './discover.mjs';
import { checkRows, reviewedBatch, verifyBatch } from './local-batch.mjs';
import { localServices, snapshot } from './local-scope.mjs';
import { photosToStore, writeBatch } from './batch.mjs';
import { attributionLine } from './lib.mjs';
import { fileName, exclusionFilter } from './rank.mjs';
import { nearDuplicate } from './quality.mjs';
import { conflictingTerms } from './landmark-collect.mjs';
import { smoke } from './local-smoke.mjs';

const next = process.argv.includes('--next');
const dir = resolve(root, '.local/poi/images', next ? 'vn-next' : 'vn-landmarks');
const original = resolve(dir, '../dss6-20261222b');
const base = next ? resolve(dir, '../vn-landmarks') : original;
const sharp = createRequire(resolve(root, 'apps/finance-service/package.json'))('sharp');
const bucket = 'wolfari-poi-images';
const get = (name) => readJson(dir, name + '.json');
const start = await get('start');
const pois = await get('catalog');
const byKey = new Map(pois.map((p) => [p.key, p]));
const counts = start.counts;
if (
  byKey.size !== 50475 ||
  Object.keys(counts).length !== 34 ||
  Object.entries(counts).some(([k, n]) => pois.filter((p) => p.province_code === k).length !== n)
)
  throw Error('Invalid national catalogue');
const parent = await reviewedBatch(original);
const old = await readJson(base, 'verified.json');
if (next) {
  const accepted = await readJson(base, 'selection.json');
  const run = {
    pipeline: 'vn-landmarks-local-v1',
    snapshot: old.snapshot,
    snapshot_id: start.snap.id,
    input_sha256: old.input_sha256,
    parent: (await readJson(original, 'verified.json')).id,
  };
  parent.fingerprint = sha(JSON.stringify([run, accepted, parent.usedLinks]));
  parent.accepted = accepted;
  if (old.input_sha256 !== sha(JSON.stringify(pois)) || old.gallery !== 614 || !old.active)
    throw Error('National baseline mismatch');
}
if (
  old.id !== start.previous.id ||
  old.fingerprint !== parent.fingerprint ||
  old.heroes !== (next ? 1107 : 901)
)
  throw Error('Unexpected parent');
const usedLinks = parent.usedLinks;
const run = {
  pipeline: 'vn-landmarks-local-v1',
  snapshot: start.snap.version,
  snapshot_id: start.snap.id,
  input_sha256: sha(JSON.stringify(pois)),
  parent: old.id,
};
const all = new Map(parent.accepted.map((s) => [s.key, structuredClone(s)]));
const prior = photosToStore(parent.accepted).map((x) => x.photo);
const hashes = prior.map((h) => h.pixels.hash);
const before = new Set(prior.map((h) => h.sha256));
const seen = new Set(before);
const blocked = exclusionFilter(await readJson(base, 'exclude.json'));
const infos = await readJson(base, 'infos.json');
const candidates = [];
if (next) {
  for (const group of await get('groups')) {
    if (!/^[a-z0-9-]+$/.test(group)) throw Error('Invalid group');
    const reviewed = await get(group + '/approved');
    const approved = new Set(
      reviewed.map((x) => (typeof x === 'string' ? x : x.key + '|' + x.sha)),
    );
    const collected = await get(group + '/collected');
    Object.assign(infos, await readJson(dir, group + '/collected-infos.json', {}));
    const matched = new Set();
    for (const s of collected) {
      const pair = s.key + '|' + s.hero.sha256;
      const id = approved.has(pair) ? pair : s.hero.sha256;
      if (!approved.has(id)) continue;
      if (matched.has(id)) throw Error('Ambiguous approval in ' + group + ' ' + id);
      matched.add(id);
      candidates.push(s);
    }
    if (matched.size !== approved.size) throw Error('Unknown approval in ' + group);
  }
} else
  for (const f of [
    'six-photos',
    'more',
    'north/collected',
    'central/collected',
    'south/collected',
  ]) {
    const region = f.split('/')[0];
    const approved = f.includes('/')
      ? new Set(await get(region + '/approved'))
      : new Set((await get('six-reviewed')).map((x) => x.key + '|' + x.sha));
    Object.assign(infos, await get(f + '-infos'));
    if (region === 'central')
      Object.assign(infos, await readJson(dir, 'central/collected4-infos.json', {}));
    for (const s of await get(f))
      if (approved.has(f.includes('/') ? s.hero.sha256 : s.key + '|' + s.hero.sha256))
        candidates.push(s);
  }
const meta = new Map(Object.values(infos).map((i) => [i.title, i]));
const dropped = [];
for (const s of candidates.sort(
  (a, b) => b.hero.rankScore - a.hero.rankScore || a.key.localeCompare(b.key),
)) {
  const h = s.hero,
    p = byKey.get(s.key);
  if (!p || p.name_vi !== s.name || !s.reason?.trim() || blocked(s.key, h.title))
    throw Error('Invalid evidence ' + s.key);
  const info = meta.get(h.title);
  if (!h.curation && !info) throw Error('Missing metadata: ' + h.title);
  if (info && conflictingTerms(info)) throw Error('Conflicting reuse terms: ' + h.title);
  checkRows([p], [s], [], h.curation ? {} : { file: info });
  if (seen.has(h.sha256) || hashes.some((x) => nearDuplicate(x, h.pixels.hash))) {
    dropped.push([s.key, h.title]);
    continue;
  }
  seen.add(h.sha256);
  hashes.push(h.pixels.hash);
  const row = all.get(s.key);
  if (row) row.gallery.push({ ...h, reason: s.reason });
  else all.set(s.key, structuredClone(s));
}
// A visual choice may promote only an approved photo on a newly covered POI.
if (next) {
  const promoted = new Set();
  for (const { key, sha: hash } of await get('preferred')) {
    const row = all.get(key);
    const index = row?.gallery.findIndex((h) => h.sha256 === hash) ?? -1;
    if (index < 0 || before.has(row.hero.sha256) || promoted.has(key))
      throw Error('Invalid preferred image: ' + key);
    const { reason, ...image } = row.gallery[index];
    row.gallery[index] = { ...row.hero, reason: row.reason };
    row.hero = image;
    row.reason = reason;
    promoted.add(key);
  }
}
const accepted = [...all.values()];
const fingerprint = sha(JSON.stringify([run, accepted, usedLinks]));
const id = (next ? 'vn-next-' : 'vn-landmarks-') + fingerprint.slice(0, 12);
const data = { run, accepted, fingerprint, usedLinks, counts, pois };
const photos = photosToStore(accepted);
const additions = photos.filter((x) => !before.has(x.photo.sha256));
const stats = {
  id,
  fingerprint,
  heroes: accepted.length,
  gallery: photos.length - accepted.length,
  added: additions.length,
  dropped: dropped.length,
  missing: Object.keys(counts).filter((k) => !accepted.some((s) => s.province === k)),
};
console.log(stats);
const preview = resolve(dir, 'preview');
await mkdir(preview, { recursive: true });
async function parallel(items, fn) {
  let cursor = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (cursor < items.length) await fn(items[cursor++]);
    }),
  );
}
async function render({ photo: h }) {
  const source = await readFile(resolve(dir, 'files', fileName(h.title)));
  if (sha(source) !== h.sha256) throw Error('Changed ' + h.title);
  for (const w of [320, 640, 1280]) {
    const path = resolve(preview, h.sha256 + (w === 1280 ? '' : '-' + w) + '.webp');
    const bytes = await sharp(source, { limitInputPixels: 60000000 })
      .rotate()
      .resize({ width: w, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    await writeFile(path, bytes);
  }
}
const job = process.argv[2];
if (job === 'render') {
  await parallel(additions, render);
  await saveJson(dir, 'rendered.json', stats);
} else if (job === 'check') console.log('Checked approvals');
else await operate();

async function operate() {
  if (stats.missing.length) throw Error('Missing provinces');
  if (job === 'smoke') return smoke(dir, { data });
  if (job === 'verify') return verifyBatch(dir, data);
  const { db, minio } = await localServices();
  try {
    if ((await snapshot(db)).id !== run.snapshot_id) throw Error('Snapshot changed');
    const current = async () =>
      (await db.query('SELECT id FROM poi_media_batches WHERE is_active')).rows[0]?.id;
    if (job === 'activate' || job === 'rollback') {
      const rollback = job === 'rollback';
      const from = rollback ? id : old.id,
        to = rollback ? old.id : id;
      const verified = await get('verified');
      if (
        verified.fingerprint !== fingerprint ||
        verified.id !== id ||
        verified.variants !== photos.length * 3
      )
        throw Error('Verify before activation');
      await db.query('BEGIN');
      await db.query('LOCK TABLE poi_media_batches,poi_media IN SHARE ROW EXCLUSIVE MODE');
      if ((await current()) !== from) throw Error('Active batch changed');
      const good = await db.query(
        "SELECT sha256 FROM poi_media m WHERE batch_id=$1 AND status='accepted' AND NOT EXISTS (SELECT 1 FROM poi_media t WHERE t.status='takedown' AND (t.sha256=m.sha256 OR t.source_url=m.source_url))",
        [to],
      );
      const expected = rollback ? [...before] : [...seen];
      if (JSON.stringify(good.rows.map((r) => r.sha256).sort()) !== JSON.stringify(expected.sort()))
        throw Error('Destination changed');
      await db.query('UPDATE poi_media_batches SET is_active=false WHERE id=$1', [from]);
      if (
        (await db.query('UPDATE poi_media_batches SET is_active=true WHERE id=$1', [to]))
          .rowCount !== 1
      )
        throw Error('Missing batch');
      await db.query('COMMIT');
      await saveJson(dir, job + '.json', { from, to, at: new Date().toISOString() });
      console.log({ from, to });
      return;
    }
    if (
      job !== 'stage' ||
      (await current()) !== old.id ||
      (await get('rendered')).fingerprint !== fingerprint
    )
      throw Error('Expected render then stage against pinned parent');
    const rows = (
      await db.query("SELECT * FROM poi_media WHERE batch_id=$1 AND status='accepted'", [old.id])
    ).rows;
    const links = (await db.query('SELECT * FROM poi_entity_links WHERE batch_id=$1', [old.id]))
      .rows;
    if (rows.length !== before.size || links.length !== old.entityLinks)
      throw Error('Parent changed');
    const ids = accepted.map((s) => byKey.get(s.key).id);
    const live = await db.query(
      "SELECT p.id,p.province_code,p.name_vi,CASE WHEN p.tier<=3 THEN p.wolfari_key ELSE (SELECT min(source_id) FROM poi_sources WHERE poi_id=p.id AND source='overture') END AS key FROM pois p WHERE p.snapshot_id=$1 AND p.id=ANY($2::uuid[])",
      [run.snapshot_id, ids],
    );
    if (
      live.rowCount !== ids.length ||
      live.rows.some(
        (p) =>
          byKey.get(p.key)?.id !== p.id ||
          byKey.get(p.key).province_code !== p.province_code ||
          byKey.get(p.key).name_vi !== p.name_vi,
      )
    )
      throw Error('Live POI mismatch');
    const banned = (
      await db.query("SELECT sha256,source_url FROM poi_media WHERE status='takedown'")
    ).rows;
    if (
      photos.some(({ photo: h }) =>
        banned.some((b) => b.sha256 === h.sha256 || b.source_url === h.page),
      )
    )
      throw Error('Taken down');
    await parallel(rows, async (r) =>
      writeFile(
        resolve(preview, r.sha256 + '.webp'),
        await readFile(resolve(base, 'preview', r.sha256 + '.webp')),
      ),
    );
    await parallel(additions, async ({ s, photo: h, role, rank }) => {
      let size;
      for (const w of [320, 640, 1280]) {
        const bytes = await readFile(
          resolve(preview, h.sha256 + (w === 1280 ? '' : '-' + w) + '.webp'),
        );
        const path = 'poi/' + h.sha256 + '/' + w + '.webp';
        const stream = await minio.getObject(bucket, path).catch((e) => {
          if (!['NoSuchKey', 'NotFound'].includes(e.code)) throw e;
          return null;
        });
        if (stream) {
          const chunks = [];
          for await (const part of stream) chunks.push(part);
          if (!Buffer.concat(chunks).equals(bytes)) throw Error('Immutable object changed');
        } else
          await minio.putObject(bucket, path, bytes, bytes.length, {
            'Content-Type': 'image/webp',
            'Cache-Control': 'public, max-age=31536000, immutable',
          });
        if (w === 1280) {
          const { width, height } = await sharp(bytes).metadata();
          size = { width, height, bytes: bytes.length };
        }
      }
      rows.push({
        ...size,
        gers_id: s.kind === 'overture' ? s.key : null,
        golden_key: s.kind === 'golden' ? s.key : null,
        role,
        rank,
        source: h.source,
        source_url: h.page,
        original_url: h.thumburl,
        storage_key: 'poi/' + h.sha256,
        mime: 'image/webp',
        sha256: h.sha256,
        license_code: h.license.code,
        license_url: h.license_url,
        author: h.author,
        attribution: attributionLine(h.author, h.license, h.providerName),
        match_method: h.evidence,
        match_score: h.match,
        quality_score: h.quality,
        final_score: h.final,
      });
    });
    await saveJson(dir, 'selection.json', accepted);
    await saveJson(dir, 'duplicates.json', dropped);
    await writeBatch(db, {
      batch: id,
      mode: 'create',
      rows,
      links,
      manifest: { ...run, ...stats, pois: pois.length, files: photos.length },
    });
    await saveJson(dir, 'staged.json', stats);
  } finally {
    await db.end();
  }
}
