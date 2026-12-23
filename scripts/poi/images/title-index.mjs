// Offline candidate discovery. No result is an approved association.
import { createReadStream } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { localPhotoNames } from './aliases.mjs';
import { fold } from './lib.mjs';
import { readJson, saveJson } from './discover.mjs';
import { exclusionFilter } from './rank.mjs';

const regions = {
  '01': /\b(ha noi|hanoi|ha tay|hoan kiem|ba dinh|tay ho|dong da|son tay)\b/,
  22: /\b(quang ninh|ha long|halong|cam pha|uong bi|bai chay|yen tu)\b/,
  31: /\b(hai phong|hai duong|haiphong|cat ba|do son|chi linh)\b/,
  46: /\b(hue|thua thien|lang co)\b/,
  48: /\b(da nang|danang|hoi an|hoian|quang nam|tam ky|son tra)\b/,
  79: /\b(sai gon|saigon|ho chi minh city|tphcm|hcmc|vung tau|binh duong|thu duc|thu dau mot|con dao)\b/,
};
const generic =
  /^(?:ho chi minh|ho chi minh city|ho chi minh city vietnam|ha noi|ha long|hai phong|da nang|hoi an|sai gon|vung tau|binh duong|thanh pho|viet nam|art gallery|buddhist temple|night market|old town|thanh pho ho chi minh)$/;
export function makeIndex(pois) {
  const root = new Map();
  for (const p of pois) {
    if (p.coord_pileup) continue;
    for (const name of new Set(localPhotoNames(p).map(fold))) {
      if (
        name.length < 7 ||
        name.length > 90 ||
        !name.includes(' ') ||
        generic.test(name) ||
        /\d{5}/.test(name)
      )
        continue;
      let node = root;
      for (const token of name.split(' ')) {
        if (!node.has(token)) node.set(token, new Map());
        node = node.get(token);
      }
      (node.entriesHere ??= []).push({ p, name });
    }
  }
  return root;
}
export function matchLine(index, line) {
  if (!line.startsWith('6\t') || !/\.(?:jpe?g|png|webp|tiff?)$/i.test(line)) return [];
  const title = 'File:' + line.slice(2).replaceAll('_', ' ').normalize('NFC');
  const norm = fold(title.slice(5).replace(/\.[^.]+$/, '')),
    tokens = norm.split(' ');
  if (!Object.values(regions).some((re) => re.test(norm))) return [];
  const out = new Map();
  for (let i = 0; i < tokens.length; i++) {
    let node = index;
    for (let j = i; j < tokens.length; j++) {
      node = node.get(tokens[j]);
      if (!node) break;
      for (const { p, name } of node.entriesHere ?? []) {
        if (!regions[p.province_code].test(norm) || out.get(p.key)?.term.length >= name.length)
          continue;
        out.set(p.key, {
          key: p.key,
          province_code: p.province_code,
          poi: p.name_vi,
          title,
          term: name,
        });
      }
    }
  }
  return [...out.values()];
}
export async function titleIndex(dir, file) {
  const selection = await readJson(dir, 'selection.json'),
    pois = await readJson(dir, 'pois.json');
  const occupied = new Set(selection.filter((s) => s.hero).map((s) => s.key));
  const used = new Set(selection.filter((s) => s.hero).map((s) => s.hero.title));
  const rejected = exclusionFilter(await readJson(dir, 'exclude.json', []));
  const index = makeIndex(pois.filter((p) => !occupied.has(p.key)));
  const stream = createReadStream(file);
  const input = /\.gz$/i.test(file) ? stream.pipe(createGunzip()) : stream;
  if (input !== stream) stream.on('error', (err) => input.destroy(err));
  const lines = createInterface({ input, crlfDelay: Infinity });
  const rows = new Map();
  let scanned = 0;
  for await (const line of lines) {
    scanned++;
    for (const m of matchLine(index, line)) {
      if (used.has(m.title) || rejected(m.key, m.title)) continue;
      if (!rows.has(m.key))
        rows.set(m.key, { key: m.key, province_code: m.province_code, poi: m.poi, candidates: [] });
      const choices = rows.get(m.key).candidates;
      if (choices.length < 12 && !choices.some((x) => x.title === m.title))
        choices.push({ title: m.title, term: m.term });
    }
  }
  const result = { status: 'UNREVIEWED', scanned, keys: rows.size, rows: [...rows.values()] };
  await saveJson(dir, 'title-leads.json', result);
  console.log('Unreviewed title leads', result.keys, 'from', scanned, 'rows');
}
