// POI-CURATION: offline replay of the Explore map list (audit sections 6.1 and 6.2), before and
// after a release (pure, no I/O). It measures the lists a map frame would return; it says nothing
// about real user sessions.
export const GRIDS = Object.freeze([0.02, 0.05, 0.1]);
export const FRAMES = Object.freeze([
  ['Hà Nội', 21.0285, 105.8542], ['Hạ Long', 20.954, 107.081], ['Hải Phòng', 20.858, 106.683],
  ['Huế', 16.464, 107.59], ['Đà Nẵng', 16.061, 108.223], ['TP.HCM', 10.774, 106.7],
]);
const HALF_FRAME = 0.025;

const byCatalogue = (a, b) =>
  a.tier - b.tier || b.confidence - a.confidence || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
/** Map rows as served today: pile-ups stay off the map unless curated by hand. */
export const mappable = (rows) => rows.filter((row) => !row.coord_pileup || row.tier <= 3);

/**
 * List after a release, in the order of the travel service: REVIEW last, then tier, ELIGIBLE,
 * components after other places, confidence. EXCLUDED records and access points are gone. One card
 * per entity stands at its best record and shows the canonical one when that is in the frame.
 */
export function curatedList(rows, { decisions, members }) {
  const status = (row) => decisions.get(row.key)?.explore_status;
  const component = (row) => members.get(row.key)?.relation === 'COMPONENT';
  const sorted = rows
    .filter((row) => status(row) !== 'EXCLUDED' && members.get(row.key)?.relation !== 'ACCESS_POINT')
    .sort((a, b) => (status(a) === 'REVIEW') - (status(b) === 'REVIEW') || a.tier - b.tier ||
      (status(b) === 'ELIGIBLE') - (status(a) === 'ELIGIBLE') || component(a) - component(b) || byCatalogue(a, b));
  const canonicalOf = (row) => members.get(row.key)?.canonical;
  const present = new Map(sorted.map((row) => [row.key, row]));
  const parents = new Set(sorted.filter((row) => !component(row)).map(canonicalOf));
  const placed = new Set();
  const waiting = new Map();
  const list = [];
  for (const row of sorted) {
    const canonical = canonicalOf(row);
    if (component(row)) {
      if (parents.has(canonical) && !placed.has(canonical))
        (waiting.get(canonical) ?? waiting.set(canonical, []).get(canonical)).push(row);
      else list.push(row);
      continue;
    }
    if (canonical && placed.has(canonical)) continue;
    list.push((canonical && present.get(canonical)) ?? row);
    if (canonical) {
      placed.add(canonical);
      list.push(...(waiting.get(canonical) ?? []));
    }
  }
  return list;
}
export const currentList = (rows) => [...rows].sort(byCatalogue);

export function gridCells(rows, size, minimum = 10) {
  const cells = new Map();
  for (const row of rows) {
    const id = `${Math.floor(row.latitude / size)}:${Math.floor(row.longitude / size)}`;
    (cells.get(id) ?? cells.set(id, []).get(id)).push(row);
  }
  return [...cells].filter(([, members]) => members.length >= minimum);
}
export const frameRows = (rows, [, latitude, longitude]) => rows.filter((row) =>
  Math.abs(row.latitude - latitude) <= HALF_FRAME && Math.abs(row.longitude - longitude) <= HALF_FRAME);

/** Metrics of one set of top-10 lists. `entityOf` maps a key to its entity for repeat counting. */
export function measure(lists, { keyword, pairs, entityOf, separate }) {
  const total = { lists: lists.length, slots: 0, empty: 0, flagged: 0, lists_flagged: 0, photos: 0,
    lists_with_photo: 0, near_name_pairs: 0, same_entity_pairs: 0, lists_with_repeat: 0 };
  for (const list of lists) {
    const keys = new Set(list.map((row) => row.key));
    const flagged = list.filter((row) => keyword.has(row.key)).length;
    const photos = list.filter((row) => row.photos.some((photo) => photo.role === 'hero')).length;
    const entities = list.map((row) => entityOf(row.key)).filter(Boolean);
    const counts = new Map();
    for (const id of entities) counts.set(id, (counts.get(id) ?? 0) + 1);
    const repeats = [...counts.values()].reduce((sum, n) => sum + (n * (n - 1)) / 2, 0);
    let near = 0;
    for (const key of keys)
      for (const other of pairs.get(key) ?? [])
        if (key < other && keys.has(other) && !separate.has(`${key}|${other}`)) near++;
    total.slots += list.length;
    total.empty += 10 - list.length;
    total.flagged += flagged;
    total.lists_flagged += flagged ? 1 : 0;
    total.photos += photos;
    total.lists_with_photo += photos ? 1 : 0;
    total.near_name_pairs += near;
    total.same_entity_pairs += repeats;
    total.lists_with_repeat += repeats ? 1 : 0;
  }
  return total;
}

/** Replays every grid and frame. Frames are the same before and after: those with 10 mappable rows. */
export function simulate(rows, release, context) {
  const map = mappable(rows);
  const report = { grids: {}, frames: {}, displaced: new Map() };
  const run = (label, groups, target) => {
    const before = [];
    const after = [];
    for (const group of groups) {
      const a = currentList(group).slice(0, 10);
      const b = curatedList(group, release).slice(0, 10);
      before.push(a);
      after.push(b);
      const kept = new Set(b.map((row) => row.key));
      for (const row of a) {
        const member = release.members.get(row.key);
        if (kept.has(row.key) || (member?.relation === 'SAME' && b.some((card) => release.members.get(card.key)?.relation === 'SAME' && release.members.get(card.key).canonical === member.canonical))) continue;
        (report.displaced.get(row.key) ?? report.displaced.set(row.key, new Set()).get(row.key)).add(label);
      }
    }
    target[label] = { before: measure(before, context), after: measure(after, context), lists: { before, after } };
  };
  for (const size of GRIDS) run(String(size), gridCells(map, size).map(([, group]) => group), report.grids);
  for (const frame of FRAMES) run(frame[0], [frameRows(map, frame)], report.frames);
  return report;
}
