import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { root } from '../../config.mjs';
import { parseCsv } from '../csv.mjs';
import { decideBusiness, markAdverts, markCopies } from './businesses.mjs';
import { buildRelease, contentHash, movedPlaces, releaseProblems } from './entities.mjs';
import { hoursRows, implausible, matchScore, pageHours, pageIsAbout, saneWebsiteRow, simplifyHours } from './hours.mjs';
import { buildQueues, pairKind } from './queues.mjs';
import { assertSnapshot } from './release.mjs';
import { sample } from './report.mjs';
import { compileRules, decide, isMisfiledWorship } from './rules.mjs';
import { curatedList } from './simulate.mjs';
import { accented, entitySearchText } from './text.mjs';

const DATA = resolve(root, 'data/poi/curation');
const rules = JSON.parse(await readFile(resolve(DATA, 'rules.json'), 'utf8'));
const businesses = JSON.parse(await readFile(resolve(DATA, 'businesses.json'), 'utf8'));
const compiled = compileRules(rules, businesses);
const BY = 'model-review:2026-12-23';

let next = 0;
const row = (name_vi, category = 'historic', extra = {}) => ({
  key: `k${String(next++).padStart(3, '0')}`, name_vi, name_en: null, aliases: [], category, tier: 4, confidence: 0.8,
  latitude: 21.03, longitude: 105.85, coord_pileup: false, photos: [], links: {}, sql_folded: '', ...extra,
});
const status = (name, category, extra) => decide(row(name, category, extra), compiled)?.explore_status ?? null;
const hero = { photos: [{ role: 'hero' }] };

test('accents separate words that folding would merge', () => {
  assert.equal(accented('Thuỷ Tạ – TOÀ nhà'), 'thủy tạ tòa nhà');
  assert.equal(status('Chùa Láng', 'attraction', hero), 'ELIGIBLE');
  assert.equal(status('Chữa Nám Đông Y', 'historic'), 'EXCLUDED');
  assert.equal(status('Thác Bạc', 'nature_area'), null);
  assert.notEqual(status('Phong Nha', 'nature_area'), 'REVIEW', 'phong is not phòng');
});

test('housing, shops and adverts are excluded', () => {
  for (const [name, category] of [
    ['Căn hộ cao cấp Hoàng Thành Pearl'], ['Chung cư Hoàng Thành Pearl'], ['Chung cu Times city'],
    ['Mua Bán Cho Thuê Chung Cư Times City Park Hill'], ['Khu Công Nghiệp Quang Minh', 'park'],
    ['Karaoke 89', 'playground'], ['Cho thuê màn hình LED - 098 697 6699', 'performance_venue'],
  ]) assert.equal(status(name, category), 'EXCLUDED', name);
});

test('names that do not prove a role go to review, not out', () => {
  for (const name of ['Park 9 Times City', 'Park 10 Times City', '575 Kim Mã', '555 Kim Mã', 'Mỹ Đình Pearl', 'Nhà của Huy', 'Xã Yên Viên'])
    assert.equal(status(name), 'REVIEW', name);
});

test('destination nouns survive words shared with services', () => {
  for (const [name, category] of [
    ['Chung cư cũ Bảo tàng Hà Nội'], ['Hanoi Opera House', 'performance_venue'], ['Po Sah Inu Towers'],
    ['Thủy Cung Times City - Đại Lý Vé', 'zoo'], ['Khu di tích Nhà máy in tiền'], ['Tiệm Gốm Ung Dung', 'playground'],
    ['Bánh Xe Bầu Trời', 'theme_park'], ['Biệt thự cổ Hội An'],
  ]) assert.notEqual(status(name, category), 'EXCLUDED', name);
});

test('golden, photo and identifier evidence is never excluded by a rule', () => {
  assert.equal(status('Hochiminh Museum Shop', 'museum', hero), 'REVIEW');
  assert.equal(status('Chung cư 42 Nguyễn Huệ', 'historic', { links: { wikidata: ['Q1'] } }), 'REVIEW');
  assert.equal(status('Chung cư 42 Nguyễn Huệ', 'historic', { tier: 1 }), 'ELIGIBLE');
  assert.equal(status('Hồ Tây', 'nature_area', hero), 'ELIGIBLE');
  assert.equal(status('Hồ Tây', 'nature_area', { ...hero, coord_pileup: true }), 'REVIEW');
});

test('worship places need evidence to be offered', () => {
  const reason = (name, category, extra) => decide(row(name, category, extra), compiled)?.reasons[0];
  for (const [name, category] of [['Chùa Quan Âm', 'temple'], ['Phúc Linh Điện', 'temple'], ['Đình làng Hải Bối', 'historic'],
    ['Đền Tân La Di Tích Lịch Sử Văn Hóa', 'historic'], ['Giáo xứ Xuân Đài', 'attraction']])
    assert.equal(reason(name, category), 'worship_without_evidence', name);
  assert.equal(status('Chùa Quan Âm', 'temple', hero), 'ELIGIBLE');
  assert.equal(status('Chùa Quan Âm', 'temple', { links: { wikidata: ['Q1'] } }), 'ELIGIBLE');
  for (const [name, category] of [['Vũng Chùa - Đảo Yến', 'historic'], ['Núi Chứa Chan', 'nature_area'], ['Hồ chứa nước Ngàn Trươi', 'nature_area']])
    assert.equal(status(name, category), null, name);
});

test('worship places filed as shops or restaurants leave those lists', () => {
  for (const name of ['Chùa Thái Hòa', 'GIÁO XỨ XUÂN THIỆN', 'Đình Làng Phú Vinh', 'Nhà thờ Họ Nguyễn Văn'])
    assert.ok(isMisfiledWorship(name, compiled), name);
  for (const name of ['Đình Văn Cafe', 'Đình Cường Gym', 'Chùa Trầm Bus Coffee', 'Den Coffee', 'Chữa răng Sài Gòn', 'Quán Chùa'])
    assert.ok(!isMisfiledWorship(name, compiled), name);
  const misfiled = { misfiled_worship: true };
  assert.deepEqual(decide(row('Chùa Thái Hòa', 'restaurant', misfiled), compiled).reasons, ['worship_filed_elsewhere']);
  assert.equal(status('Chùa Hương', 'accommodation', { ...misfiled, ...hero }), null);
  assert.equal(status('Chùa Hương', 'accommodation', { ...misfiled, tier: 1 }), 'ELIGIBLE');
});

const business = (name, group = 'restaurant', extra = {}) => row(name, group, { business_group: group, ...extra });
const left = (...args) => decideBusiness(business(...args), compiled.business)?.reasons[0] ?? null;

test('food and lodging lists drop other trades, addresses, rentals and adverts', () => {
  for (const [name, group, reason] of [['Nha Khoa Thành An', 'accommodation', 'other_trade'], ['Công Ty TNHH An Phát', 'restaurant', 'other_trade'],
    ['Mỹ Dung Uốn Tóc', 'restaurant', 'other_trade'], ['Xã Duy Hải', 'accommodation', 'address_not_business'], ['Nhà Trọ Mai Anh', 'accommodation', 'long_term_rental'],
    ['Xe Tải Hoàng Thành 0973.706.693', 'restaurant', 'business_advert'], ['Sang quán cafe gấp', 'cafe', 'business_advert']])
    assert.equal(left(name, group), reason, name);
  for (const [name, group] of [['Trường Sơn Quán', 'restaurant'], ['Xưởng Cafe', 'cafe'], ['Nhà gỗ Xứ Đoài', 'accommodation'], ['Khách Sạn Sao Mai 0963427377', 'accommodation'],
    ['Quán Trọ Bamboo Inn', 'accommodation'], ['𝐋𝐨̣̂𝐜 𝐂𝐨𝐟𝐟𝐞𝐞', 'cafe'], ['Minh Tuyền', 'restaurant']])
    assert.equal(left(name, group), null, name);
});

test('weak source confidence needs a clear name, and evidence overrules both', () => {
  assert.equal(left('Phở Bắc Hải', 'restaurant', { confidence: 0.2 }), 'weak_confidence');
  assert.equal(left('Phở Bắc Hải', 'restaurant', { confidence: 0.4 }), null);
  assert.equal(left('Minh Tuyền', 'restaurant', { confidence: 0.4 }), 'weak_confidence_unclear_name');
  assert.equal(left('Minh Tuyền', 'restaurant', { confidence: 0.1, evidence: true }), null);
});

test('one phone number in many names is an advert; a copy next door is dropped', () => {
  const spam = Array.from({ length: 10 }, (_, i) => business(`Bánh kem Huyện ${i} 0.965.732.754`, 'cafe'));
  markAdverts(spam, businesses.repeated_phone);
  assert.equal(decideBusiness(spam[0], compiled.business).reasons[0], 'business_advert');
  const [weak, strong, far, cafe] = [business('Phở Thìn', 'restaurant', { confidence: 0.6 }), business('PHỞ THÌN', 'restaurant', { confidence: 0.9 }),
    business('Phở Thìn', 'restaurant', { latitude: 21.05 }), business('Phở Thìn', 'cafe')];
  markCopies([weak, strong, far, cafe], businesses.copy_meters);
  assert.deepEqual([weak, strong, far, cafe].map((item) => item.copy_of), [strong.key, undefined, undefined, undefined]);
  assert.equal(decideBusiness(weak, compiled.business).reasons[0], 'duplicate_record');
});

test('a reviewed row leaves out one record until its name changes', () => {
  const [a, b] = [row('575 Kim Mã'), row('Nhà của Huy')];
  const item = (record, name = record.name_vi) => ({ wolfari_key: record.key, catalogue_name: name, reason: 'read_not_a_destination', decided_by: BY });
  const release = buildRelease([a, b], { ...empty, reviewed: [item(a), item(b, 'Tên cũ')] });
  const [first, second] = release.curation;
  assert.deepEqual([first.explore_status, first.method, first.reasons], ['EXCLUDED', 'hand_review', ['read_not_a_destination']]);
  assert.deepEqual([second.explore_status, second.method], ['REVIEW', 'rule']);
  assert.throws(() => buildRelease([a], { ...empty, reviewed: [item(a), item(a)] }), /quyết định khác/);
  const golden = row('Hồ Tây', 'nature_area', { tier: 1 });
  assert.throws(() => buildRelease([golden], { ...empty, reviewed: [item(golden)] }), /golden/);
});

test('queues only propose near names; number differences stay visible to the reviewer', () => {
  const item = (name) => ({ sql_folded: name, clean: name });
  assert.equal(pairKind(item('chua quan am'), item('chua quan am')), 'exact');
  assert.equal(pairKind(item('chua mot cot'), item('den ngoc son')), null);
  const near = [row('A', 'temple', { sql_folded: 'chua quan am' }), row('B', 'temple', { sql_folded: 'chua quan am' }),
    row('C', 'temple', { sql_folded: 'chua quan am', latitude: 10.7 })];
  assert.equal(buildQueues(near).pairs.length, 1);
});

const empty = { rules, entities: [], members: [], pairs: [], roles: [] };
const entity = (canonical, extra = {}) => ({ entity_id: 'e1', canonical_key: canonical.key, name_vi: canonical.name_vi, name_en: '', aliases: '', ...extra });
const member = (item, relation = 'SAME') => ({ entity_id: 'e1', wolfari_key: item.key, catalogue_name: item.name_vi, relation, reason: 'r', evidence: 'distance_m=1', decided_by: BY });

test('same name or same address never merges without a hand decision', () => {
  const rows = [row('Chùa Quan Âm', 'temple'), row('Chùa Quan Âm', 'temple'), row('575 Kim Mã'), row('555 Kim Mã')];
  const release = buildRelease(rows, empty);
  assert.deepEqual([release.entities.length, release.members.length], [0, 0]);
});

test('records of one place share a status and keep every searchable name', () => {
  const [a, b, c] = [row('Chùa Thiên Mụ', 'temple', hero), row('Thien Mu Pagoda', 'historic'), row('Bến thuyền Thiên Mụ', 'attraction')];
  const files = { ...empty, entities: [entity(a, { aliases: 'Chùa Linh Mụ' })], members: [member(a), member(b), member(c, 'ACCESS_POINT')] };
  const release = buildRelease([a, b, c], files);
  assert.deepEqual(releaseProblems(release, [a, b, c]), []);
  assert.equal(release.entities[0].search_text, 'chua thien mu | chua linh mu | thien mu pagoda');
  const of = (key) => release.curation.find((item) => item.wolfari_key === key)?.explore_status;
  assert.equal(of(b.key), 'ELIGIBLE');
  assert.equal(contentHash(release), contentHash(buildRelease([c, b, a], files)), 'row order does not change the release');
  assert.equal(entitySearchText(['Hồ Gươm', 'hồ gươm', '']), 'ho guom');
});

test('stale or contradictory decision files are refused', () => {
  const [a, b] = [row('Chùa Một Cột', 'temple'), row('Chùa Diên Hựu', 'temple', { tier: 1 })];
  const files = { ...empty, entities: [entity(a)], members: [member(a), member(b)] };
  assert.throws(() => buildRelease([a, b], files), /golden/);
  assert.throws(() => buildRelease([a, { ...b, name_vi: 'Tên mới' }], files), /duyệt lại/);
  const pair = { key_a: a.key, name_a: a.name_vi, key_b: b.key, name_b: b.name_vi, decision: 'UNSURE', reason: 'r' };
  assert.throws(() => buildRelease([a, b], { ...files, entities: [entity(b)], pairs: [pair] }), /giữ riêng/);
  const role = { wolfari_key: b.key, catalogue_name: b.name_vi, explore_status: 'EXCLUDED', role: 'SERVICE', reason: 'x', note: 'x', decided_by: BY };
  assert.throws(() => buildRelease([a, b], { ...empty, roles: [role] }), /golden/);
  assert.throws(() => buildRelease([a, b], { ...empty, roles: [{ ...role, wolfari_key: a.key, catalogue_name: a.name_vi, decided_by: 'someone' }] }), /decided_by/);
});

test('the map list shows one card per place, components after it, review last', () => {
  const [review, part, copy, main, gate] = [
    row('Review', 'historic', { confidence: 0.99 }), row('Part', 'historic', { confidence: 0.98 }), row('Copy', 'historic', { confidence: 0.97 }),
    row('Main', 'historic', { confidence: 0.5 }), row('Gate', 'historic')];
  const out = row('Out');
  const decisions = new Map([[review.key, { explore_status: 'REVIEW' }], [out.key, { explore_status: 'EXCLUDED' }]]);
  const members = new Map([[part, 'COMPONENT'], [copy, 'SAME'], [main, 'SAME'], [gate, 'ACCESS_POINT']]
    .map(([item, relation]) => [item.key, { relation, canonical: main.key }]));
  const names = curatedList([review, part, copy, main, gate, out], { decisions, members }).map((item) => item.name_vi);
  assert.deepEqual(names, ['Main', 'Part', 'Review']);
});

test('a release built for another snapshot is refused', async () => {
  const client = { query: async () => ({ rows: [{ id: 's2', version: 'v2' }] }) };
  await assert.rejects(assertSnapshot(client, { release: 'r', snapshot: { id: 's1', version: 'v1' } }), /snapshot v1.*v2/);
  await assertSnapshot(client, { release: 'r', snapshot: { id: 's2', version: 'v2' } });
});

test('samples depend only on the seed', () => {
  const items = Array.from({ length: 50 }, (_, i) => ({ wolfari_key: `k${i}` }));
  assert.deepEqual(sample(items, 5, 'a'), sample([...items].reverse(), 5, 'a'));
  assert.notDeepEqual(sample(items, 5, 'a'), sample(items, 5, 'b'));
});

test('committed decision files are complete and honest about who decided', async () => {
  const read = async (name) => parseCsv(await readFile(resolve(DATA, name), 'utf8')).records;
  const [entities, members, pairs, roles, reviewed, coordinates] = await Promise.all(['entities.csv', 'members.csv', 'pairs.csv', 'roles.csv', 'reviewed.csv', 'coordinates.csv'].map(read));
  const ids = new Set(entities.map((item) => item.entity_id));
  assert.equal(ids.size, entities.length);
  assert.equal(new Set(members.map((item) => item.wolfari_key)).size, members.length);
  for (const item of members) assert.ok(ids.has(item.entity_id) && item.reason && item.evidence, item.wolfari_key);
  const decided = [...roles, ...reviewed].map((item) => item.wolfari_key);
  assert.equal(new Set(decided).size, decided.length);
  for (const item of [...members, ...pairs, ...roles, ...reviewed, ...coordinates]) assert.match(item.decided_by, /^(model-review|person):\d{4}-\d{2}-\d{2}$/);
});

test('a corrected location travels with the decision and needs a kept record', () => {
  const a = row('Đồi Tức Dụp');
  const role = { wolfari_key: a.key, catalogue_name: a.name_vi, explore_status: 'ELIGIBLE', role: 'DESTINATION', reason: 'known_destination', note: 'n', decided_by: BY };
  const fix = { wolfari_key: a.key, catalogue_name: a.name_vi, latitude: '10.37561', longitude: '104.95670', province_code: '91', address: 'An Giang', source: 's', decided_by: BY };
  const files = (roles, coordinates) => ({ ...empty, roles, coordinates });
  const release = buildRelease([a], files([role], [fix]));
  assert.deepEqual(movedPlaces(release), [{ wolfari_key: a.key, latitude: 10.37561, longitude: 104.9567, province_code: '91', address: 'An Giang' }]);
  assert.deepEqual(release.curation[0].evidence.location.replaces, { latitude: a.latitude, longitude: a.longitude });
  assert.notEqual(contentHash(release), contentHash(buildRelease([a], files([role], []))), 'a new location is a new release');
  assert.throws(() => buildRelease([a], files([], [fix])), /roles.csv/);
  assert.throws(() => buildRelease([a], files([{ ...role, explore_status: 'EXCLUDED' }], [fix])), /roles.csv/);
  assert.throws(() => buildRelease([a], files([role], [{ ...fix, latitude: '' }])), /tọa độ/);
  assert.throws(() => buildRelease([a], files([role], [fix, fix])), /hai lần/);
});

test('loosely typed opening hours become strict weekly ones or nothing', () => {
  for (const [raw, hours] of [
    ['24/7', 'Mo-Su 00:00-24:00'], ['Mo-Su,PH 08:00-17:00', 'Mo-Su 08:00-17:00'], ['8:00-22:00', '08:00-22:00'],
    ['Mo-Su 08:00-17:00; Mo off', 'Tu,We,Th,Fr,Sa,Su 08:00-17:00'], ['Mo-Fr 08:00-17:00, Sa 08:00-12:00', 'Mo-Fr 08:00-17:00; Sa 08:00-12:00'],
    ['by appointment', null], ['', null],
  ]) assert.equal(simplifyHours(raw), hours, raw);
});

test('a web page gives hours only when it states them once and is about the place', () => {
  for (const [text, hours] of [
    ['Giờ mở cửa: 8h00 - 22h00', 'Mo-Su 08:00-22:00'],
    ['<b>Giờ làm việc</b>: Thứ 2 - Thứ 7: 8:00 - 17:30', 'Mo,Tu,We,Th,Fr,Sa 08:00-17:30'],
    ['Giờ mở cửa: 8:00 - 11:30, 13:30 - 17:00', 'Mo-Su 08:00-11:30,13:30-17:00'],
    ['Giờ mở cửa 01/02 - 03/04', null],
    ['Giờ mở cửa: 8h00 - 22h00. Bếp: giờ mở cửa: 10h00 - 21h00', null],
    ['<script type="application/ld+json">{"openingHours":"Mo-Su 09:00-17:00"}</script>', null],
  ]) assert.equal(pageHours(text), hours, text);
  assert.equal(pageIsAbout('<title>Bảo tàng Chăm</title>', 'example.vn', 'Bảo tàng Điêu khắc Chăm'), false);
  assert.equal(pageIsAbout('<title>Tour DMZ</title>', 'v-explorer.com', 'Vinh Moc Tunnels'), false);
  assert.equal(pageIsAbout('<title>Trang chủ</title>', 'suoitien.vn', 'Suoi Tien Theme Park'), true);
  assert.equal(saneWebsiteRow({ catalogue_name: 'Chợ đêm Sơn Trà', hours: 'Mo-Su 04:00-07:30' }), false);
});

test('only hours that cannot be right are rejected', () => {
  assert.equal(implausible('Mo-Su 00:00-24:00', 'museum'), 'mở suốt ngày đêm');
  assert.equal(implausible('Mo-Su 22:00-23:00', 'park'), 'chỉ mở ban đêm');
  assert.equal(implausible('Mo-Su 21:30-23:00', 'performance_venue'), null);
  assert.equal(implausible('Mo-Su 00:00-24:00', 'cafe'), null);
});

test('an OSM object must share the name, the kind and the spot of a record', () => {
  const at = (name, group, metres = 0) => ({ names: [name], group, lat: 21.03 + metres / 111320, lon: 105.85 });
  const target = (name, category) => ({ name_vi: name, name_en: null, aliases: [], category, latitude: 21.03, longitude: 105.85 });
  assert.ok(matchScore(at('Bảo tàng Hải Phòng', 'sight', 60), target('Bảo Tàng Hải Phòng', 'museum')));
  assert.equal(matchScore(at('Island Lodge Phu Quoc', 'stay'), target('Phú Quốc', 'historic')), null);
  assert.equal(matchScore(at('Chợ Nam Phước', 'market', 100), target('Cafe Cỏ Đá Nam Phước', 'cafe')), null);
  assert.equal(matchScore(at('Bảo tàng Hải Phòng', 'sight', 400), target('Bảo Tàng Hải Phòng', 'museum')), null);
});

test('hours reach every record of a place, best source first, and change the release hash', () => {
  const line = (wolfari_key, hours, source) => ({ wolfari_key, hours, source, reference: 'r', collected_on: '2026-12-23' });
  const same = (wolfari_key) => ({ entity_id: 'e', wolfari_key, relation: 'SAME' });
  const hours = hoursRows([line('b', 'Mo-Su 18:00-02:00', 'openstreetmap'), line('a', 'Mo-Su 08:00-17:00', 'knowledge')], [same('a'), same('b'), same('c')]);
  assert.deepEqual(hours.map((item) => [item.wolfari_key, item.source]), [['a', 'openstreetmap'], ['b', 'openstreetmap'], ['c', 'openstreetmap']]);
  assert.deepEqual(hours[0].windows.slice(0, 2), [{ weekday: 1, start_minute: 0, end_minute: 120 }, { weekday: 1, start_minute: 1080, end_minute: 1440 }], 'midnight splits the window');
  const release = { curation: [], entities: [], members: [] };
  assert.equal(contentHash(release), contentHash({ ...release, hours: [] }), 'older releases keep their hash');
  assert.notEqual(contentHash(release), contentHash({ ...release, hours }));
  assert.throws(() => hoursRows([line('a', 'khoảng 8 giờ', 'website')], []), /không đọc được/);
});
