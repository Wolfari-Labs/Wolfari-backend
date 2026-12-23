// POI-CURATION: review queues of the 2026-12-22 dataset audit (pure, no I/O). A queue only says
// "look here first"; it never decides a role or a merge.
import { distanceMeters, phraseMatcher } from './text.mjs';

/** Audit section 4.2: housing, office, retail and advertising phrases on the accent-free name. */
export const AUDIT_KEYWORDS = Object.freeze([
  'chung cu', 'can ho', 'bat dong san', 'khu cong nghiep', 'khu do thi', 'nha dat', 'cho thue',
  'van phong', 'mua ban', 'cong ty', 'showroom', 'show room', 'spa', 'karaoke', 'shop',
  'trung tam dao tao', 'residence', 'residences', 'apartment', 'apartments', 'real estate',
]);
const KEYWORDS = phraseMatcher(AUDIT_KEYWORDS);

/** Audit "clean name": the accent-free name with every run of non-word characters as one space. */
export const cleanName = (sqlFolded) => sqlFolded.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Python difflib.SequenceMatcher(None, a, b, autojunk=False).ratio(). */
export function sequenceRatio(a, b) {
  const x = [...a];
  const y = [...b];
  if (!x.length && !y.length) return 1;
  const at = new Map();
  y.forEach((ch, j) => (at.get(ch) ?? at.set(ch, []).get(ch)).push(j));
  const longest = (alo, ahi, blo, bhi) => {
    let best = [alo, blo, 0];
    let previous = new Map();
    for (let i = alo; i < ahi; i++) {
      const current = new Map();
      for (const j of at.get(x[i]) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const size = (previous.get(j - 1) ?? 0) + 1;
        current.set(j, size);
        if (size > best[2]) best = [i - size + 1, j - size + 1, size];
      }
      previous = current;
    }
    return best;
  };
  let matched = 0;
  const stack = [[0, x.length, 0, y.length]];
  while (stack.length) {
    const [alo, ahi, blo, bhi] = stack.pop();
    const [i, j, size] = longest(alo, ahi, blo, bhi);
    if (!size) continue;
    matched += size;
    if (alo < i && blo < j) stack.push([alo, i, blo, j]);
    if (i + size < ahi && j + size < bhi) stack.push([i + size, ahi, j + size, bhi]);
  }
  return (2 * matched) / (x.length + y.length);
}

/** First matching kind for a pair of names, or null. Order follows audit section 5.2. */
export function pairKind(a, b) {
  if (a.sql_folded === b.sql_folded) return 'exact';
  if (a.clean === b.clean) return 'punctuation';
  if (a.clean.length < 7 || b.clean.length < 7) return null;
  const x = new Set(a.clean.split(' '));
  const y = new Set(b.clean.split(' '));
  let shared = 0;
  for (const word of x) if (y.has(word)) shared++;
  if (shared >= 2 && shared / (x.size + y.size - shared) >= 2 / 3) return 'tokens';
  const [short, long] = [a.clean.length, b.clean.length].sort((m, n) => m - n);
  if (short / long < 0.769) return null;
  const [first, second] = a.clean < b.clean ? [a.clean, b.clean] : [b.clean, a.clean];
  return sequenceRatio(first, second) >= 0.87 ? 'sequence' : null;
}

const CELL = 0.002;
/** Pairs of similar names within `radius` metres (tourism rows only). */
export function nearNamePairs(rows, radius = 150) {
  const cells = new Map();
  const id = (y, x) => `${y}:${x}`;
  const items = rows.map((r) => ({
    row: r, sql_folded: r.sql_folded, clean: cleanName(r.sql_folded),
    y: Math.floor(r.latitude / CELL), x: Math.floor(r.longitude / CELL),
  }));
  for (const item of items) {
    const key = id(item.y, item.x);
    (cells.get(key) ?? cells.set(key, []).get(key)).push(item);
  }
  const pairs = [];
  for (const a of items)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        for (const b of cells.get(id(a.y + dy, a.x + dx)) ?? []) {
          if (a.row.key >= b.row.key) continue;
          const meters = Math.round(distanceMeters(a.row, b.row) * 1e4) / 1e4;
          if (meters > radius) continue;
          const kind = pairKind(a, b);
          if (kind) pairs.push({ a: a.row.key, b: b.row.key, meters, kind });
        }
  return pairs.sort((p, q) => (p.a + p.b < q.a + q.b ? -1 : 1));
}

/** Pairs of records linked to the same Wikidata item. */
export function identifierPairs(rows) {
  const byItem = new Map();
  for (const row of rows)
    for (const value of row.links?.wikidata ?? [])
      (byItem.get(value) ?? byItem.set(value, []).get(value)).push(row);
  const pairs = [];
  for (const [value, members] of byItem)
    for (let i = 0; i < members.length; i++)
      for (let j = i + 1; j < members.length; j++)
        pairs.push({
          a: members[i].key, b: members[j].key, meters: distanceMeters(members[i], members[j]),
          kind: `wikidata:${value}`,
        });
  return pairs;
}

export function buildQueues(rows) {
  const keyword = new Set(rows.filter((r) => KEYWORDS.test(cleanName(r.sql_folded))).map((r) => r.key));
  const pileup = new Set(rows.filter((r) => r.coord_pileup).map((r) => r.key));
  const pairs = nearNamePairs(rows);
  const near = new Set(pairs.flatMap((p) => [p.a, p.b]));
  const idPairs = identifierPairs(rows);
  const identifier = new Set(idPairs.flatMap((p) => [p.a, p.b]));
  const union = new Set([...keyword, ...pileup, ...near, ...identifier]);
  return { keyword, pileup, near, identifier, union, pairs, idPairs };
}

/** Audit section 9.4; a different count means the inputs or the port differ from the audit. */
export const AUDIT_COUNTS = Object.freeze({
  tourism: 50475, keyword: 4728, pileup: 351, near: 768, identifier: 10, union: 5672, pairs: 392,
});
export function queueCounts(rows, queues) {
  return {
    tourism: rows.length, keyword: queues.keyword.size, pileup: queues.pileup.size,
    near: queues.near.size, identifier: queues.identifier.size, union: queues.union.size,
    pairs: queues.pairs.length,
  };
}
