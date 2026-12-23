// Re-decode the selected downloads and record actual sizes, quality and duplicate warnings.
// Finding the same subject in two photos is never evidence to merge two POI identities.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { saveJson, sha } from './discover.mjs';
import { inspectImage, nearDuplicate } from './quality.mjs';
import { fileName } from './rank.mjs';

export function distribution(values) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const at = (proportion) => ordered[Math.floor((ordered.length - 1) * proportion)];
  return { min: at(0), p10: at(0.1), median: at(0.5), max: at(1) };
}

export async function auditDownloads(dir, rows, fingerprint) {
  const nearPairs = [];
  let bytes = 0;
  const counts = (fn) =>
    Object.fromEntries(Object.entries(Object.groupBy(rows, fn)).map(([key, r]) => [key, r.length]));
  for (const [i, row] of rows.entries()) {
    const h = row.hero;
    const data = await readFile(resolve(dir, 'files', fileName(h.title)));
    const actual = await inspectImage(data);
    if (sha(data) !== h.sha256 || !actual.ok || JSON.stringify(actual) !== JSON.stringify(h.pixels))
      throw Error('Stored image failed reinspection at ' + row.key);
    bytes += data.length;
    for (let j = 0; j < i; j++) {
      const other = rows[j];
      if (nearDuplicate(actual.hash, other.hero.pixels.hash))
        nearPairs.push({ a: row.key, b: other.key });
    }
  }
  const report = {
    at: new Date().toISOString(),
    fingerprint,
    images: rows.length,
    bytes,
    distinctSHA256: new Set(rows.map((s) => s.hero.sha256)).size,
    curated: rows.filter((s) => s.hero.curation).length,
    distinctCommonsSHA1: new Set(rows.filter((s) => !s.hero.curation).map((s) => s.hero.sourceSha1))
      .size,
    pairsChecked: (rows.length * (rows.length - 1)) / 2,
    nearPairs,
    byKind: counts((r) => r.kind),
    byEvidence: counts((r) => r.hero.evidence),
    originalShort: distribution(rows.map((s) => Math.min(s.hero.width, s.hero.height))),
    downloadShort: distribution(
      rows.map((s) => Math.min(s.hero.pixels.width, s.hero.pixels.height)),
    ),
    downloadWidth: distribution(rows.map((s) => s.hero.pixels.width)),
    sharpness: distribution(rows.map((s) => s.hero.pixels.sharpness)),
    downloadsBelow800Short: rows.filter(
      (s) => Math.min(s.hero.pixels.width, s.hero.pixels.height) < 800,
    ).length,
    withAuthor: rows.filter((s) => s.hero.author).length,
    withLicenseUrl: rows.filter((s) => s.hero.license_url).length,
  };
  await saveJson(dir, 'audit.json', report);
  return report;
}
