// db:test check for place search on real SQL: names with punctuation and areas, an entity name only
// curation knows, browse rules, saved places before the limit, paging, one-place refresh, highlights
// from place profiles, and the profile that the trip planner reads.
// Everything runs in one transaction that is rolled back.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PlacesService } = require('../apps/travel-intelligence-service/dist/places.service.js');
const { pinDssCatalog } = require('../apps/travel-intelligence-service/dist/dss-catalog.js');

const RELEASE = 'integration-curation';
const POIS = [
  // key, tier, name, category, latitude, longitude, province, confidence, address
  ['it-lake', 9, 'Hồ Hoàn Kiếm', 'nature_area', 21.0287, 105.8524, '01', 0.6, null],
  ['it-lake-copy', 9, 'Hoan Kiem Lake', 'nature_area', 21.0288, 105.8525, '01', 0.9, null],
  ['it-lake-gate', 9, 'Cổng Hồ', 'attraction', 21.0291, 105.8527, '01', 0.95, null],
  ['it-lake-shop', 9, 'Hồ Gươm Xanh', 'attraction', 21.03, 105.853, '01', 0.99, null],
  ['it-ben-thanh', 9, 'Chợ Bến-Thành', 'market', 10.7725, 106.698, '79', 0.8, 'Lê Lợi, Quận 1'],
  ['it-ben-thanh-other', 9, 'Chợ Bến Thành', 'market', 21.2, 105.9, '01', 0.99, null],
  ...Array.from({ length: 11 }, (_, i) =>
    [`it-sight-${String(i).padStart(2, '0')}`, 9, `Điểm ${i}`, ['museum', 'temple', 'park', 'beach'][i % 4], 16.05 + i / 1000, 108.2, '48', 0.9 - i / 100, null]),
];

export async function checkPlaceSearch(client) {
  const fetcher = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Place search must not leave the catalogue here'); };
  await client.query('BEGIN');
  try {
    await client.query('UPDATE poi_snapshots SET is_active = false WHERE is_active');
    const snapshot = (await client.query(
      "INSERT INTO poi_snapshots(version, manifest, is_active) VALUES ('integration-search', '{}', true) RETURNING id")).rows[0].id;
    for (const [key, tier, name, category, lat, lon, province, confidence, address] of POIS)
      await client.query(
        `INSERT INTO pois(snapshot_id, wolfari_key, tier, name_vi, search_text, category, latitude, longitude,
           province_code, confidence, address, license)
         VALUES ($1, $2, $3, $4::text, lower(unaccent(concat_ws(' ', $4::text, $10::text))), $5, $6, $7, $8, $9, $10::text, 'ODbL-1.0')`,
        [snapshot, key, tier, name, category, lat, lon, province, confidence, address]);
    const values = { PLACE_SELECTION_SECRET: 's'.repeat(64) };
    const service = new PlacesService({ query: client.query.bind(client) }, { get: (key) => values[key] });
    const caller = { actor_user_id: randomUUID(), trip_id: randomUUID() };
    const search = (input) => service.search({ ...caller, category: 'tourism', ...input });
    const ids = (result) => result.data.map((place) => place.id);

    let result = await search({ query: 'CHỢ BẾN THÀNH, Quận 1' });
    assert.equal(ids(result)[0], 'it-ben-thanh', 'punctuation is ignored and the area chooses the province');
    assert.deepEqual(result.meta.search_area, { kind: 'NATIONWIDE', widened: false });
    result = await search({ query: 'cho ben thanh', coordinates: { latitude: 16.0544, longitude: 108.2022 } });
    assert.equal(result.meta.search_area.widened, true, 'nothing near the point: continue nationwide and say so');
    result = await search({ query: 'cho ben thanh', category: 'cafe' });
    assert.deepEqual(result.data, []);
    assert.deepEqual(result.meta.suggestions.map((s) => [s.reason, s.category_group, s.count]), [['OTHER_GROUP', 'tourism', 2]]);

    // Eleven sights, ten saved: the last one must still be offered.
    const bbox = { min_longitude: 108.1, min_latitude: 16, max_longitude: 108.3, max_latitude: 16.1 };
    const first = await search({ scope: 'viewport', bbox });
    assert.equal(first.data.length, 10);
    assert.equal(first.meta.bbox_truncated, true);
    const all = POIS.map(([key]) => key).filter((key) => key.startsWith('it-sight-'));
    const last = all.filter((key) => !ids(first).includes(key));
    assert.deepEqual(ids(await search({ scope: 'viewport', bbox, exclude_ids: ids(first) })), last);
    const second = await search({ scope: 'viewport', bbox, cursor: first.meta.next_cursor });
    assert.deepEqual(ids(second), last);
    assert.equal(second.meta.next_cursor, undefined);

    // Before a release is active "Hồ Gươm" only finds the business.
    assert.deepEqual(ids(await search({ query: 'Hồ Gươm' })), ['it-lake-shop']);
    await client.query("INSERT INTO poi_curation_releases(id, snapshot_id, manifest, is_active, activated_at) VALUES ($1, $2, '{}', true, now())", [RELEASE, snapshot]);
    await client.query(
      `INSERT INTO poi_entities(release_id, entity_id, canonical_key, name_vi, aliases, search_text)
       VALUES ($1, 'e-lake', 'it-lake', 'Hồ Hoàn Kiếm', '{Hồ Gươm}', 'ho hoan kiem | ho guom | hoan kiem lake')`, [RELEASE]);
    for (const [key, relation] of [['it-lake-copy', 'SAME'], ['it-lake-gate', 'ACCESS_POINT']])
      await client.query(
        `INSERT INTO poi_entity_members(release_id, entity_id, wolfari_key, relation, method, evidence, decided_by, decided_at)
         VALUES ($1, 'e-lake', $2, $3, 'test', '{}', 'test', now())`, [RELEASE, key, relation]);
    for (const [key, status, role] of [['it-lake', 'ELIGIBLE', 'DESTINATION'], ['it-lake-shop', 'EXCLUDED', 'SERVICE']])
      await client.query(
        `INSERT INTO poi_curation(release_id, wolfari_key, explore_status, role, reasons, method, evidence, decided_by, decided_at)
         VALUES ($1, $2, $3, $4, '{test}', 'test', '{}', 'test', now())`, [RELEASE, key, status, role]);
    result = await search({ query: 'Hồ Gươm' });
    assert.deepEqual(ids(result), ['it-lake', 'it-lake-shop'], 'one card for the lake, the business stays findable below it');
    assert.equal(result.data[0].merged_count, 2);
    const lake = { min_longitude: 105.8, min_latitude: 21, max_longitude: 105.9, max_latitude: 21.1 };
    assert.deepEqual(ids(await search({ scope: 'viewport', bbox: lake })), ['it-lake'], 'browsing hides the business, the gate and the copy');
    assert.deepEqual(ids(await search({ scope: 'viewport', bbox: lake, exclude_ids: ['it-lake-copy'] })), []);

    const fresh = await service.place({ ...caller, place_id: 'it-lake-copy' });
    assert.equal(fresh.data.id, 'it-lake-copy');
    assert.equal(fresh.data.entity_id, 'e-lake');
    assert.ok(fresh.data.selection_token);
    assert.equal(await service.place({ ...caller, place_id: 'it-missing' }), null);

    // A name typed without a group also finds a cafe; a chosen group does not change.
    await client.query("UPDATE pois SET category = 'cafe', name_vi = 'Cộng Cà Phê', search_text = 'cong ca phe' WHERE snapshot_id = $1 AND wolfari_key = 'it-lake-shop'", [snapshot]);
    assert.deepEqual(ids(await search({ query: 'cộng cà phê', category: '' })), ['it-lake-shop']);
    assert.deepEqual(ids(await search({ query: 'cộng cà phê' })), []);

    // Profiles: the lake speaks for its copy, one sight is out of season, a hotel-like detour is never offered.
    const profile = (key, main, province, priority, extra = {}) => client.query(
      `INSERT INTO poi_planning(release_id, wolfari_key, main_key, province_code, priority, area, duration_min, preferred, season, tip, source, decided_by)
       VALUES ($1, $2, $3, $4, $5, 'Trung tâm', 75, '[{"start_minute":300,"end_minute":450}]', $6, 'Đi sớm', 'test', 'team:2026-12-27')`,
      [RELEASE, key, main, province, priority, extra.season ?? null]);
    await profile('it-lake-copy', 'it-lake', '01', 5);
    await profile('it-lake', null, '01', 5);
    await profile('it-sight-00', null, '48', 5, { season: [3, 4, 5] });
    await profile('it-sight-01', null, '48', 4);
    await profile('it-sight-02', null, '48', 1);
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    const highlights = async (input) => (await service.highlights({ ...caller, ...input })).data;
    const [lakeCard, ...rest] = await highlights({ province_code: '01' });
    assert.deepEqual([lakeCard.place.id, lakeCard.place.typical_duration_min, lakeCard.tip, rest.length], ['it-lake', 75, 'Đi sớm', 0]);
    assert.deepEqual(await highlights({ province_code: '01', exclude_ids: ['it-lake-copy'] }), [], 'a saved copy counts as the place');
    const sights = async (dates) => (await highlights({ province_code: '48', ...dates })).map((item) => item.place.id);
    assert.deepEqual(await sights({}), ['it-sight-00', 'it-sight-01']);
    assert.deepEqual(await sights({ from_date: '2027-01-02', to_date: '2027-01-04' }), ['it-sight-01']);
    assert.deepEqual(await sights({ from_date: '2027-02-27', to_date: '2027-03-01' }), ['it-sight-00', 'it-sight-01']);

    // The planner gets the corrected pin, the province of the record and the profile, also for the copy.
    await client.query(`UPDATE poi_curation SET evidence = '{"location":{"latitude":21.03,"longitude":105.86,"province_code":"01","access":true}}'
      WHERE release_id = $1 AND wolfari_key = 'it-lake'`, [RELEASE]);
    await client.query("UPDATE poi_curation_releases SET approved_by = 'test', approved_on = '2026-12-27' WHERE id = $1", [RELEASE]);
    const saved = (canonical_key) => ({ version: 'dss-facts-v1', canonical_key, catalog_revision: null, ...Object.fromEntries(
      ['coordinates', 'region', 'hours', 'duration_minutes'].map((name) => [name, { value: null, origin: 'PROVIDER', status: 'UNKNOWN', evidence: null, stale: null }])) });
    const pinned = await pinDssCatalog({ query: client.query.bind(client) }, { revision: 'r', has: () => true, byPoint: () => null });
    const [main, copy] = await pinned.resolve(['it-lake', 'it-lake-copy'].map((key) => ({ occurrenceId: key, facts: saved(key) })));
    assert.equal(main.facts.coordinates.value.longitude, 105.86);
    for (const item of [main, copy])
      assert.deepEqual([item.resolvedRegion.code, item.facts.duration_minutes.value, item.profile.priority, item.profile.season, item.approved], ['01', 75, 5, null, true]);
  } finally {
    globalThis.fetch = fetcher;
    await client.query('ROLLBACK');
  }
}
