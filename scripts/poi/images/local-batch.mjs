import { isDeepStrictEqual } from 'node:util';
import { curatedHero } from './curated.mjs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { root } from '../../config.mjs';
import { readJson, saveJson, sha } from './discover.mjs';
import { localServices, scope, snapshot, verifyInput } from './local-scope.mjs';
import { exclusionFilter, fileName, licenseFor, photoURL } from './rank.mjs';
import { attributionLine, HERO_THRESHOLD, normalizeAuthor, qualityScore } from './lib.mjs';
const sharp = createRequire(resolve(root, 'apps/finance-service/package.json'))('sharp');
const bucket = 'wolfari-poi-images';

// Compare the served bytes with storage even when HTTP and SQL enumerate photos differently.
export function variantDigest(entries) {
  return sha(JSON.stringify(entries.map(([path, hash]) => path + ' ' + hash).sort()));
}

export function execute(module, args) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [resolve(import.meta.dirname, module), ...args], {
      cwd: root,
      stdio: 'inherit',
      windowsHide: true,
    });
    child.once('error', fail);
    child.once('exit', (code) =>
      code === 0 ? done() : fail(new Error(module + ' exited ' + code)),
    );
  });
}

export function checkRows(pois, selection, links, infos) {
  const byKey = new Map(pois.map((p) => [p.key, p]));
  const seen = new Set(),
    hashes = new Set();
  const accepted = [];
  const byTitle = new Map(Object.values(infos).map((i) => [i.title, i]));
  if (selection.length !== pois.length) throw Error('Incomplete selection');
  for (const row of selection) {
    const p = byKey.get(row.key);
    if (
      !p ||
      seen.has(row.key) ||
      p.kind !== row.kind ||
      row.province !== p.province_code ||
      row.gallery?.length !== 0
    )
      throw Error('Invalid POI or duplicate in selection');
    seen.add(row.key);
    const h = row.hero;
    if (!h) continue;
    if (h.curation) {
      const { record, proof } = h.curation;
      if (
        !isDeepStrictEqual(h, curatedHero(p, record, proof, h.pixels, h.sourceSha1)) ||
        hashes.has(h.sha256)
      )
        throw Error('Invalid curated photo at ' + p.key);
      hashes.add(h.sha256);
      accepted.push(row);
      continue;
    }
    if (h.providerName || ['pexels', 'flickr', 'panoramax'].includes(h.source))
      throw Error('Missing source evidence');
    const info = byTitle.get(h.title);
    const license = licenseFor(info);
    if (
      !license ||
      license.code !== h.license?.code ||
      license.label !== h.license.label ||
      h.page !== info.page ||
      h.thumburl !== info.thumburl ||
      h.author !== normalizeAuthor(info.meta.Artist) ||
      h.license_url !== (info.meta.LicenseUrl?.replace(/^http:/, 'https:') ?? null) ||
      !photoURL(h.thumburl) ||
      !h.pixels?.ok ||
      h.pixels.width < 800 ||
      !(h.final >= HERO_THRESHOLD) ||
      !qualityScore(info, { hero: true }) ||
      h.sourceSha1 !== info.sha1 ||
      !/^[0-9a-f]{64}$/.test(h.sha256) ||
      hashes.has(h.sha256) ||
      (license.code.startsWith('CC-BY') && (!h.author || !h.license_url))
    )
      throw Error('Invalid photo or duplicate at ' + p.key);
    hashes.add(h.sha256);
    accepted.push(row);
  }
  if (links.some((l) => byKey.get(l.key)?.kind !== l.kind || !byKey.has(l.key)))
    throw Error('Out-of-scope link');
  if (!accepted.length) throw Error('Empty batch');
  return accepted;
}

export function linksForPhotos(selection, links) {
  const viaEntity = new Set(
    selection
      .filter((s) => ['p18', 'lead', 'article', 'category'].includes(s.hero?.evidence))
      .map((s) => s.key),
  );
  return links.filter((l) => viaEntity.has(l.key));
}

export async function dataForBatch(dir) {
  const { pois, run } = await verifyInput(dir);
  const [selection, links, infos] = await Promise.all(
    ['selection', 'links', 'infos'].map((s) => readJson(dir, s + '.json')),
  );
  const accepted = checkRows(pois, selection, links, infos);
  const exclusions = await readJson(dir, 'exclude.json', []);
  const rejected = exclusionFilter(exclusions);
  if (accepted.some((s) => rejected(s.key, s.hero.title)))
    throw Error('Rejected photo remains in selection, repeat select and review');
  const usedLinks = linksForPhotos(accepted, links);
  const fingerprint = sha(JSON.stringify([run.input_sha256, accepted, usedLinks]));
  return { run, accepted, fingerprint, usedLinks };
}

export async function reviewedBatch(dir) {
  const data = await dataForBatch(dir);
  const review = await readJson(dir, 'coverage.json');
  if (
    review.fingerprint !== data.fingerprint ||
    review.html_sha256 !== sha(await readFile(resolve(dir, 'review.html')))
  )
    throw Error('Selection or preview changed, repeat review');
  return data;
}

export async function stage(dir, batch) {
  const { run, accepted, fingerprint } = await reviewedBatch(dir);
  const id = batch + '-' + fingerprint.slice(0, 10);
  const { db } = await localServices();
  let existing;
  try {
    if ((await snapshot(db)).id !== run.snapshot_id) throw Error('Active snapshot changed');
    const banned = await db.query(
      "SELECT sha256,source_url FROM poi_media WHERE status='takedown'",
    );
    if (
      accepted.some(({ hero: h }) =>
        banned.rows.some((b) => b.sha256 === h.sha256 || b.source_url === h.page),
      )
    )
      throw Error('Photo was taken down');
    existing = (
      await db.query('SELECT id,is_active,manifest FROM poi_media_batches WHERE id=$1', [id])
    ).rows[0];
    if (existing && existing.manifest?.runs?.[0]?.input_sha256 !== run.input_sha256)
      throw Error('Foreign batch');
    if (!existing) {
      for (const { hero } of accepted) {
        const bytes = await readFile(resolve(dir, 'files', fileName(hero.title)));
        if (sha(bytes) !== hero.sha256) throw Error('Photo changed since inspection');
      }
      await saveJson(dir, 'stage-intent.json', {
        at: new Date().toISOString(),
        id,
        fingerprint,
        expected: accepted.length,
        snapshot: run.snapshot_id,
      });
    }
  } finally {
    await db.end();
  }
  if (!existing) await execute('run.mjs', ['load', '--batch', batch, '--into', id, '--hero-only']);
  else console.log('Rechecking existing immutable batch', id);
  await saveJson(dir, 'staged.json', { at: new Date().toISOString(), id, fingerprint });
  return verifyBatch(dir);
}

export async function verifyBatch(dir, data) {
  const { run, accepted, fingerprint, usedLinks } = data ?? (await reviewedBatch(dir));
  const counts = data?.counts ?? scope;
  const codes = Object.keys(counts);
  const staged = await readJson(dir, 'staged.json');
  if (staged.fingerprint !== fingerprint) throw Error('Selection changed since staging');
  const { db, minio } = await localServices();
  const report = {
    id: staged.id,
    fingerprint,
    at: new Date().toISOString(),
    input_sha256: run.input_sha256,
    snapshot: run.snapshot,
    heroes: 0,
    variants: 0,
    bytes: 0,
    byProvince: {},
    licenses: {},
    sources: {},
    width1280: 0,
  };
  const index = new Map(
    accepted.flatMap((r) =>
      [r.hero, ...r.gallery].map((photo, rank) => [photo.sha256, { r, photo, rank }]),
    ),
  );
  report.gallery = 0;
  const variants = [];
  for (const r of codes) report.byProvince[r] = { pois: counts[r], heroes: 0, gallery: 0 };
  try {
    if ((await snapshot(db)).id !== run.snapshot_id) throw Error('Snapshot changed');
    const expectedLinks = usedLinks
      .flatMap((l) =>
        [
          ['wikidata', l.qid],
          ['commons_category', l.commons_category],
          ['wikipedia_vi', l.wiki_vi],
          ['wikipedia_en', l.wiki_en],
        ]
          .filter(([, v]) => v)
          .map(([scheme, v]) => JSON.stringify([l.key, scheme, v])),
      )
      .sort();
    const savedLinks = (
      await db.query(
        'SELECT coalesce(golden_key,gers_id) AS key,scheme,value FROM poi_entity_links WHERE batch_id=$1',
        [staged.id],
      )
    ).rows;
    if (
      JSON.stringify(expectedLinks) !==
      JSON.stringify(savedLinks.map((l) => JSON.stringify([l.key, l.scheme, l.value])).sort())
    )
      throw Error('Entity links differ from reviewed sources');
    report.entityLinks = savedLinks.length;
    const { rows } = await db.query(
      'SELECT m.*, b.is_active FROM poi_media m JOIN poi_media_batches b ON m.batch_id=b.id WHERE m.batch_id=$1 ORDER BY sha256',
      [staged.id],
    );
    if (rows.length !== index.size) throw Error('Unexpected number of DB rows');
    let offset = 0;
    async function readObjects() {
      while (offset < rows.length) {
        const row = rows[offset++];
        const key = row.golden_key ?? row.gers_id,
          entry = index.get(row.sha256),
          s = entry?.r,
          h = entry?.photo;
        if (
          !h ||
          s.key !== key ||
          row.rank !== entry.rank ||
          row.role !== (entry.rank ? 'gallery' : 'hero') ||
          row.status !== 'accepted' ||
          row.sha256 !== h.sha256 ||
          row.source_url !== h.page ||
          row.license_code !== h.license.code ||
          row.license_url !== h.license_url ||
          row.author !== (h.author ?? null) ||
          row.attribution !== attributionLine(h.author, h.license, h.providerName) ||
          row.source !== h.source ||
          row.original_url !== h.thumburl ||
          row.match_method !== h.evidence ||
          row.storage_key !== 'poi/' + row.sha256 ||
          (s.kind === 'golden') !== Boolean(row.golden_key)
        )
          throw Error('DB mismatch at ' + key);
        index.delete(row.sha256);
        report.active = row.is_active;
        for (const width of [320, 640, 1280]) {
          const object = await minio.getObject(bucket, row.storage_key + '/' + width + '.webp');
          const chunks = [];
          for await (const part of object) chunks.push(part);
          const bytes = Buffer.concat(chunks);
          const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 4_000_000 });
          const meta = await image.metadata();
          if (
            meta.format !== 'webp' ||
            meta.width !== Math.min(h.pixels.width, width) ||
            !meta.height ||
            meta.exif ||
            bytes.length > 2 * 1024 * 1024 ||
            (width === 1280 &&
              (meta.width !== row.width ||
                meta.height !== row.height ||
                bytes.length !== row.bytes))
          )
            throw Error('Invalid object for ' + key);
          // Reading the header alone cannot detect a truncated WebP payload.
          await image.raw().toBuffer();
          if (width === 1280) {
            const preview = await readFile(resolve(dir, 'preview', row.sha256 + '.webp'));
            if (!preview.equals(bytes)) throw Error('Preview differs from storage at ' + key);
          }
          variants.push([row.sha256 + '/' + width + '.webp', sha(bytes)]);
          report.bytes += bytes.length;
          report.variants++;
        }
        const field = row.role === 'hero' ? 'heroes' : 'gallery';
        report.byProvince[s.province][field]++;
        report[field]++;
        if (row.width >= 1280) report.width1280++;
        report.licenses[row.license_code] = (report.licenses[row.license_code] ?? 0) + 1;
        report.sources[row.source] = (report.sources[row.source] ?? 0) + 1;
      }
    }
    await Promise.all(Array.from({ length: 4 }, readObjects));
    if (index.size || codes.some((r) => !report.byProvince[r].heroes))
      throw Error('Missing rows or region with no verified photos');
    report.variants_sha256 = variantDigest(variants);
    await saveJson(dir, 'verified.json', report);
    console.log('Verified', JSON.stringify(report));
    return report;
  } finally {
    await db.end();
  }
}

export async function switchLocal(dir, rollback = false) {
  const checked = rollback ? await readJson(dir, 'activated.json') : await verifyBatch(dir);
  const { db } = await localServices();
  try {
    await db.query('BEGIN');
    await db.query('LOCK TABLE poi_media_batches, poi_media IN SHARE ROW EXCLUSIVE MODE');
    const { run } = await verifyInput(dir);
    if ((await snapshot(db)).id !== run.snapshot_id) throw Error('Snapshot changed');
    const current = (await db.query('SELECT id,manifest FROM poi_media_batches WHERE is_active'))
      .rows[0];
    if (!rollback && current?.id === checked.id) {
      await db.query('COMMIT');
      return;
    }
    if (rollback && current?.id !== checked.id)
      throw Error('Active batch changed, rollback refused');
    if (
      !rollback &&
      current &&
      (current.manifest?.runs?.length !== 1 ||
        current.manifest.runs[0].pipeline !== 'dss6-local-v1' ||
        current.manifest.runs[0].input_sha256 !== run.input_sha256)
    )
      throw Error('Will not hide an unrelated active batch');
    const to = rollback ? checked.previous : checked.id;
    if (to) {
      const result = await db.query(
        "SELECT count(*)::int AS n FROM poi_media m WHERE batch_id=$1 AND status='accepted' AND NOT EXISTS (SELECT 1 FROM poi_media t WHERE t.status='takedown' AND (t.sha256=m.sha256 OR t.source_url=m.source_url))",
        [to],
      );
      if (!result.rows[0].n || (!rollback && result.rows[0].n !== checked.heroes))
        throw Error('Media changed before activation');
    }
    const intent = {
      at: new Date().toISOString(),
      previous: current?.id ?? null,
      id: to,
      rollback,
    };
    await saveJson(dir, rollback ? 'rollback-intent.json' : 'activate-intent.json', intent);
    if (current)
      await db.query('UPDATE poi_media_batches SET is_active=false WHERE id=$1', [current.id]);
    if (
      to &&
      (await db.query('UPDATE poi_media_batches SET is_active=true WHERE id=$1', [to])).rowCount !==
        1
    )
      throw Error('Missing destination batch');
    await db.query('COMMIT');
    await saveJson(dir, rollback ? 'rollback.json' : 'activated.json', intent);
    console.log('Local media batch', intent);
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await db.end();
  }
}
