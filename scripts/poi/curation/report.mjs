// POI-CURATION: read-only reports: map lists before and after a release, landmark names, field
// coverage and seeded samples for reading (pure, no I/O).
import { createHash } from 'node:crypto';
import { movedPlaces, pairId } from './entities.mjs';
import { curatedList, currentList, simulate } from './simulate.mjs';
import { distanceMeters, folded } from './text.mjs';

export function indexRelease(release, rows) {
  const canonical = new Map(release.entities.map((entity) => [entity.entity_id, entity.canonical_key]));
  return {
    decisions: new Map(release.curation.map((decision) => [decision.wolfari_key, decision])),
    members: new Map(release.members.map((member) => [member.wolfari_key, { ...member, canonical: canonical.get(member.entity_id) }])),
    byKey: new Map(rows.map((row) => [row.key, row])),
  };
}

export function mapReport(rows, release, queues, pairs) {
  const index = indexRelease(release, rows);
  const near = new Map();
  for (const { a, b } of queues.pairs)
    for (const [from, to] of [[a, b], [b, a]]) (near.get(from) ?? near.set(from, []).get(from)).push(to);
  const entityOf = (key) => {
    const member = index.members.get(key);
    return member?.relation === 'SAME' ? member.entity_id : null;
  };
  const separate = new Set(pairs.filter((pair) => pair.decision === 'KEEP_SEPARATE').map((pair) => pairId(pair.key_a, pair.key_b)));
  return { index, ...simulate(rows, index, { keyword: queues.keyword, pairs: near, entityOf, separate }) };
}

/** Audit section 8.2: records that match one landmark phrase in one province, before and after. */
export function landmarkReport(rows, index, landmarks) {
  return landmarks.map(({ province_code, name, phrases }) => {
    const wanted = phrases.split('|').map((phrase) => ` ${phrase.trim()} `);
    const matched = rows.filter((row) => row.province === province_code && wanted.some((phrase) => ` ${folded(row.name_vi)} `.includes(phrase)));
    const after = curatedList(matched, index);
    const review = after.filter((row) => index.decisions.get(row.key)?.explore_status === 'REVIEW').length;
    return {
      name, records: matched.length, excluded: matched.filter((row) => index.decisions.get(row.key)?.explore_status === 'EXCLUDED').length,
      cards: after.length, review, first_before: currentList(matched)[0]?.name_vi ?? '', first_after: after[0]?.name_vi ?? '',
    };
  });
}

/** Deterministic sample: the records whose hash with the seed sorts first. */
export function sample(items, count, seed, keyOf = (item) => item.wolfari_key) {
  return items.map((item) => [createHash('sha256').update(`${seed}:${keyOf(item)}`).digest('hex'), item])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(0, count).map(([, item]) => item);
}

const FIELDS = {
  duration: (row) => row.typical_duration_min !== null,
  hours: (row) => row.opening_hours !== null,
  hours_verified: (row) => row.hours_verified,
  alias: (row) => row.aliases.length > 0,
  photo: (row) => row.photos.some((photo) => photo.role === 'hero'),
  coord_verified: (row) => row.coord_verified,
};
export function coverage(rows) {
  const count = (list) => ({ records: list.length, ...Object.fromEntries(Object.entries(FIELDS).map(([field, has]) => [field, list.filter(has).length])) });
  const provinces = [...new Set(rows.map((row) => row.province ?? '?'))].sort();
  return { total: count(rows), provinces: Object.fromEntries(provinces.map((code) => [code, count(rows.filter((row) => (row.province ?? '?') === code))])) };
}

/** Place profiles per province: how many, and what they say. */
export function profileCoverage(release) {
  const count = (rows, has) => rows.filter(has).length;
  const mains = release.planning.filter((row) => row.main_key === null);
  const moved = new Set(movedPlaces(release).map((place) => place.wolfari_key));
  return Object.fromEntries([...Map.groupBy(mains, (row) => row.province_code)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([code, rows]) => [code, {
    places: rows.length, must_see: count(rows, (row) => row.priority === 5), hours: count(rows, (row) => row.hours !== null),
    best_time: count(rows, (row) => row.preferred.length > 0), season: count(rows, (row) => row.season !== null), meals: count(rows, (row) => row.meals.length > 0), tip: count(rows, (row) => row.tip !== null),
    moved_pin: count(rows, (row) => moved.has(row.wolfari_key)), duplicates: release.planning.filter((row) => row.main_key !== null && row.province_code === code).length,
  }]));
}

/** Profiled places whose pin moves further than `meters`, furthest first. */
export function farMoves(release, rows, meters) {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const mains = new Set(release.planning.filter((row) => row.main_key === null).map((row) => row.wolfari_key));
  return movedPlaces(release).filter((place) => mains.has(place.wolfari_key) && byKey.has(place.wolfari_key)).map((place) => {
    const row = byKey.get(place.wolfari_key);
    return { wolfari_key: place.wolfari_key, name_vi: row.name_vi, province: place.province_code, km: Math.round(distanceMeters(row, place) / 100) / 10 };
  }).filter((move) => move.km * 1000 > meters).sort((a, b) => b.km - a.km);
}
