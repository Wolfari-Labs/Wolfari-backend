import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { root } from '../../config.mjs';
import { parseCsv } from '../csv.mjs';
import { buildRelease, contentHash, movedPlaces, releaseCounts, releaseProblems } from './entities.mjs';
import { hoursRows } from './hours.mjs';
import { PLANNING_HEADER, closedPreferredTimes, parsePreferred, parseSeason, profiledKeys, readProfiles } from './planning.mjs';
import { farMoves, profileCoverage } from './report.mjs';

const DATA = resolve(root, 'data/poi/curation');
const rules = JSON.parse(await readFile(resolve(DATA, 'rules.json'), 'utf8'));
const approval = JSON.parse(await readFile(resolve(DATA, 'approval.json'), 'utf8'));
const BY = 'model-review:2026-12-23';
const BOUNDS = new Map([['48', { south: 15.04, north: 16.22, west: 107.3, east: 108.74 }]]);

const row = (key, name_vi, extra = {}) => ({
  key, name_vi, name_en: null, aliases: [], category: 'beach', tier: 4, confidence: 0.8, latitude: 16.05, longitude: 108.25,
  province: '48', address: null, coord_pileup: false, photos: [], links: {}, sql_folded: '', ...extra,
});
const line = (item, extra = {}) => ({
  ...Object.fromEntries(PLANNING_HEADER.map((name) => [name, ''])),
  wolfari_key: item.key, catalogue_name: item.name_vi, province_code: '48', area: 'Biển Mỹ Khê', priority: '5', duration_min: '90',
  source: 'hiểu biết chung', decided_by: 'team:2026-12-27', ...extra,
});
const file = (...records) => [{ name: '48.csv', header: PLANNING_HEADER, records }];
const empty = { rules, entities: [], members: [], pairs: [], roles: [], bounds: BOUNDS };
function build(rows, planning, extra = {}) {
  const release = buildRelease(rows, { ...empty, planning, ...extra });
  release.hours = hoursRows(extra.hours ?? [], release.members, release.planning);
  return release;
}
const decision = (release, key) => release.curation.find((item) => item.wolfari_key === key);
const read = (rows, ...records) => () => readProfiles(file(...records), new Map(rows.map((item) => [item.key, item])), BOUNDS);

test('preferred times keep their weekdays and stay inside one day', () => {
  assert.deepEqual(parsePreferred('05:00-07:30;16:00-18:30'), [{ start_minute: 300, end_minute: 450 }, { start_minute: 960, end_minute: 1110 }]);
  assert.deepEqual(parsePreferred('Sa-Su 20:45-21:30;Mo-Fr 18:30-22:00'), [
    { start_minute: 1245, end_minute: 1290, weekdays: [6, 7] }, { start_minute: 1110, end_minute: 1320, weekdays: [1, 2, 3, 4, 5] }]);
  assert.deepEqual(parsePreferred('Mo-Su 18:00-24:00'), [{ start_minute: 1080, end_minute: 1440 }]);
  assert.deepEqual(parsePreferred(''), []);
  for (const bad of ['22:00-01:00', '7:00-9:00', 'sáng sớm', 'Xx 08:00-09:00']) assert.equal(parsePreferred(bad), null, bad);
});

test('a season is a list of good months, empty for all year', () => {
  assert.deepEqual(parseSeason('3-9'), [3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(parseSeason('10-12;1-3'), [1, 2, 3, 10, 11, 12]);
  assert.deepEqual(parseSeason(' 5 '), [5]);
  for (const always of ['', '1-12', '1-6;7-12']) assert.equal(parseSeason(always), null, always);
  for (const bad of ['0-3', '3-13', '9-3', 'hè', '3-9;', '3,4']) assert.equal(parseSeason(bad), undefined, bad);
});

test('every mistake in a profile file is named with its line', () => {
  const beach = row('dn-bien', 'Bãi biển Mỹ Khê'), copy = row('ov-copy', 'My Khe Beach'), golden = row('dn-khac', 'Chợ Hàn', { tier: 1 });
  const rows = [beach, copy, golden];
  const fails = (extra, pattern) => assert.throws(read(rows, line(beach, extra)), pattern);
  assert.throws(read(rows, line(row('ov-missing', 'Không có'))), /planning\/48\.csv dòng 2 \(ov-missing\): mã không có trong kho/);
  fails({ catalogue_name: 'Biển Khác' }, /tên trong kho là "Bãi biển Mỹ Khê"/);
  fails({ province_code: '46' }, /province_code phải là 48/);
  assert.throws(read([row('dn-bien', 'Bãi biển Mỹ Khê', { province: '46' })], line(beach)), /kho ghi tỉnh 46/);
  assert.throws(read(rows, line(beach), line(beach)), /đã xuất hiện ở planning\/48\.csv dòng 2/);
  assert.throws(read(rows, line(beach, { same_as: 'ov-copy' }), line(copy)), /đã xuất hiện/);
  fails({ same_as: 'ov-none' }, /mã trùng ov-none không có trong kho/);
  fails({ same_as: 'dn-khac' }, /golden nên phải là mã chính/);
  fails({ hours: 'Mo-Su 8h-17h' }, /giờ mở cửa không đọc được/);
  fails({ preferred: '18h' }, /giờ đẹp không đọc được/);
  fails({ latitude: '21.03', longitude: '105.85' }, /nằm ngoài tỉnh 48/);
  fails({ latitude: '16.05' }, /cần cả latitude và longitude/);
  fails({ tip: 'á'.repeat(91) }, /tip dài 91 ký tự/);
  fails({ priority: '6' }, /priority phải là số nguyên từ 1 đến 5/);
  fails({ duration_min: '' }, /duration_min/);
  fails({ meals: 'BRUNCH' }, /meals chỉ gồm/);
  fails({ season: '9-3' }, /season không đọc được/);
  fails({ ticket_vnd_min: '50000' }, /giá vé cần cả/);
  fails({ ticket_vnd_min: '50000', ticket_vnd_max: '10000' }, /thấp nhất lớn hơn/);
  fails({ decided_by: 'team' }, /decided_by/);
  // All of them at once, so that a file is corrected in one pass.
  assert.throws(read(rows, line(beach, { priority: '0', indoor: 'có', source: '' })), /3 lỗi/);
  assert.throws(() => readProfiles([{ name: 'da-nang.csv', header: PLANNING_HEADER, records: [] }], new Map(), BOUNDS), /<mã tỉnh>\.csv/);
  assert.throws(() => readProfiles([{ name: '48.csv', header: ['wolfari_key'], records: [] }], new Map(), BOUNDS), /các cột phải là/);
  const columns = (header) => () => readProfiles([{ name: '48.csv', header, records: [] }], new Map(), BOUNDS);
  assert.doesNotThrow(columns([...PLANNING_HEADER, 'season']));
  for (const header of [[...PLANNING_HEADER, 'mùa'], [...PLANNING_HEADER, 'season', 'season'], PLANNING_HEADER.slice(1)]) assert.throws(columns(header), /các cột phải là/);
  assert.doesNotThrow(read(rows, line(beach, { tip: 'á'.repeat(90).normalize('NFD') })));
});

test('a best time outside certain opening hours stops the build; estimated hours do not', () => {
  const beach = row('dn-bien', 'Bãi biển Mỹ Khê');
  const problems = (extra, hours) => {
    const release = build([beach], file(line(beach, extra)), { hours });
    return closedPreferredTimes(release.planning, release.hours);
  };
  assert.match(problems({ hours: 'Mo-Su 08:00-17:00', preferred: '18:00-20:00' })[0], /giờ đẹp 18:00-20:00 ngoài giờ mở cửa .*nguồn team/);
  assert.match(problems({ hours: 'Tu-Su 08:00-17:00', preferred: 'Mo-We 09:00-10:00' })[0], /thứ Hai/);
  assert.deepEqual(problems({ hours: 'Mo-Fr 08:00-17:00; Sa 08:00-12:00', preferred: '14:00-16:00' }), []);
  assert.deepEqual(problems({ hours: 'Fr 18:00-01:00', preferred: '18:30-22:00' }), []);
  const csv = (source) => [{ wolfari_key: beach.key, hours: 'Mo-Su 08:00-17:00', source, reference: 'r', collected_on: '2026-12-23' }];
  assert.equal(problems({ preferred: '18:00-20:00' }, csv('website')).length, 1);
  assert.deepEqual(problems({ preferred: '18:00-20:00' }, csv('knowledge')), []);
});

test('a profile outranks the other files, and its duplicates share its hours, pin and profile but are hidden', () => {
  const beach = row('dn-bien', 'Bãi biển Mỹ Khê', { address: 'Võ Nguyên Giáp' });
  const [copy, member, other] = [row('ov-copy', 'My Khe Beach', { latitude: 16.07 }), row('ov-member', 'Biển Mỹ Khê'), row('ov-other', 'Biển Phước Mỹ')];
  const rows = [beach, copy, member, other];
  const member1 = (item) => ({ entity_id: 'my-khe', wolfari_key: item.key, catalogue_name: item.name_vi, relation: 'SAME', reason: 'r', evidence: 'e', decided_by: BY });
  const release = build(rows, file(line(beach, { hours: 'Mo-Su 05:00-19:00', latitude: '16.0612', longitude: '108.246', same_as: 'ov-copy|ov-member', tip: 'Ra sớm', season: '3-9' })), {
    entities: [{ entity_id: 'my-khe', canonical_key: member.key, name_vi: 'Biển Mỹ Khê', name_en: '', aliases: 'Phước Mỹ' }], members: [member1(member), member1(other)],
    reviewed: [{ wolfari_key: beach.key, catalogue_name: beach.name_vi, reason: 'duplicate_record', decided_by: BY }],
    hours: [{ wolfari_key: beach.key, hours: 'Mo-Su 08:00-10:00', source: 'website', reference: 'r', collected_on: '2026-12-23' }],
  });
  assert.deepEqual(releaseProblems(release, rows), []);
  assert.equal(decision(release, beach.key).explore_status, 'ELIGIBLE');
  assert.equal(decision(release, beach.key).evidence.replaces_decision, 'EXCLUDED duplicate_record');
  const [place] = release.entities;
  assert.equal(release.entities.length, 1, 'the entity of a duplicate joins its place');
  assert.deepEqual([place.entity_id, place.name_vi], ['my-khe', 'Biển Mỹ Khê'], 'with its reviewed name');
  assert.equal(place.canonical_key, beach.key);
  assert.ok(place.aliases.includes('Phước Mỹ') && place.search_text.includes('my khe beach'));
  for (const item of [copy, member, other]) {
    assert.equal(decision(release, item.key).explore_status, 'EXCLUDED', item.name_vi);
    assert.equal(release.members.find((m) => m.wolfari_key === item.key).entity_id, place.entity_id);
    assert.equal(release.planning.find((p) => p.wolfari_key === item.key).main_key, beach.key);
    assert.equal(release.planning.find((p) => p.wolfari_key === item.key).tip, 'Ra sớm');
    assert.deepEqual(release.planning.find((p) => p.wolfari_key === item.key).season, [3, 4, 5, 6, 7, 8, 9]);
  }
  assert.deepEqual([...new Set(release.hours.map((h) => `${h.source} ${h.hours}`))], ['team Mo-Su 05:00-19:00']);
  assert.equal(release.hours.length, 4);
  assert.deepEqual([...new Set(movedPlaces(release).map((p) => `${p.latitude},${p.longitude},${p.province_code},${p.address}`))], ['16.0612,108.246,48,Võ Nguyên Giáp']);
  assert.equal(movedPlaces(release).length, 4);
  assert.deepEqual(releaseCounts(release).planning, { 48: 1 });
  assert.equal(profileCoverage(release)['48'].duplicates, 3);
  assert.equal(farMoves(release, rows, 100)[0].wolfari_key, beach.key);
  assert.notEqual(contentHash(release), contentHash({ ...release, planning: [] }));
});

test('a golden record keeps its own name when it absorbs another entity', () => {
  const [golden, copy] = [row('dn-cau', 'Cầu Rồng', { tier: 1 }), row('ov-copy', 'Dragon Bridge')];
  const release = build([golden, copy], file(line(golden, { same_as: 'ov-copy' })), {
    entities: [{ entity_id: 'e', canonical_key: copy.key, name_vi: 'Cầu Rồng Đà Nẵng', name_en: '', aliases: '' }],
    members: [{ entity_id: 'e', wolfari_key: copy.key, catalogue_name: copy.name_vi, relation: 'SAME', reason: 'r', evidence: 'e', decided_by: BY }],
  });
  assert.deepEqual(release.entities.map((e) => [e.entity_id, e.name_vi, e.aliases]), [['place-dn-cau', 'Cầu Rồng', ['Cầu Rồng Đà Nẵng']]]);
});

test('duplicates follow an unmoved main record, and a golden duplicate shares its card instead of being left out', () => {
  const [bridge, carp, near] = [row('dn-cau', 'Cầu tàu Tình Yêu', { tier: 2 }), row('dn-ca-chep', 'Cá Chép Hóa Rồng', { tier: 1, latitude: 16.06 }), row('ov-near', 'Love Lock Bridge')];
  const rows = [bridge, carp, near];
  const release = build(rows, file(line(bridge, { same_as: 'dn-ca-chep|ov-near' })));
  assert.deepEqual(releaseProblems(release, rows), []);
  assert.equal(decision(release, carp.key).explore_status, 'ELIGIBLE');
  assert.deepEqual(movedPlaces(release).map((p) => [p.wolfari_key, p.latitude]), [['dn-ca-chep', 16.05]], 'same pin needs no correction');
  assert.throws(() => build(rows, file(line(bridge), line(carp)), {
    entities: [{ entity_id: 'e', canonical_key: bridge.key, name_vi: 'x', name_en: '', aliases: '' }],
    members: [bridge, carp].map((item) => ({ entity_id: 'e', wolfari_key: item.key, catalogue_name: item.name_vi, relation: 'SAME', reason: 'r', evidence: 'e', decided_by: BY })),
  }), /cùng một địa điểm với planning\/48\.csv dòng 3/);
});

test('the approval settles the review queue once and leaves exclusions alone', () => {
  const [pearl, land] = [row('k1', 'Mỹ Đình Pearl', { category: 'historic' }), row('k2', 'Mua Bán Cho Thuê Chung Cư Times City', { category: 'historic' })];
  const before = build([pearl, land], []);
  assert.deepEqual(before.curation.map((item) => item.explore_status), ['REVIEW', 'EXCLUDED']);
  const release = build([pearl, land], [], { approval });
  const [first, second] = release.curation;
  assert.deepEqual([first.explore_status, first.decided_by, first.evidence.approved_from], ['ELIGIBLE', `person:${approval.approved_on}`, 'REVIEW']);
  assert.deepEqual([first.reasons, first.method], [before.curation[0].reasons, before.curation[0].method], 'how it was first decided stays visible');
  assert.deepEqual(second, before.curation[1]);
  assert.deepEqual(releaseProblems(release, [pearl, land]), []);
  assert.notEqual(contentHash(release), contentHash({ ...release, approval: undefined }));
  assert.throws(() => build([pearl], [], { approval: { ...approval, basis: '' } }), /approval\.json/);
  assert.match(approval.basis, /without on-site survey/);
});

test('no profile files leave a release exactly as before', () => {
  const release = build([row('k1', 'Hồ Tây')], []);
  assert.deepEqual([release.planning, release.approval], [[], undefined]);
  assert.deepEqual(profiledKeys([]), []);
});

test('committed profile files are readable without a database', async () => {
  const folder = resolve(DATA, 'planning');
  const names = existsSync(folder) ? (await readdir(folder)).filter((name) => name.endsWith('.csv')) : [];
  const files = await Promise.all(names.map(async (name) => ({ name, ...parseCsv(await readFile(resolve(folder, name), 'utf8')) })));
  const byKey = new Map(profiledKeys(files).map((key) => [key, row(key, '', { tier: key.startsWith('dn-') ? 1 : 9 })]));
  for (const { records } of files) for (const record of records) byKey.set(record.wolfari_key, row(record.wolfari_key, record.catalogue_name.trim(), { province: record.province_code, tier: 1 }));
  const country = { south: 8, north: 23.5, west: 102, east: 110 };
  const profiles = readProfiles(files, byKey, new Map(names.map((name) => [name.slice(0, 2), country])));
  assert.equal(profiles.length, files.reduce((sum, { records }) => sum + records.length, 0));
});
