import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parameters } from './dss6.mjs';
import { claimsFor } from './extend.mjs';
import { curatedHero, validateCredit } from './curated.mjs';
import { checkRows } from './local-batch.mjs';
import { searchName, queueHtml } from './search-queue.mjs';

const p = {
  key: 'dn-park',
  name_vi: 'Công viên APEC',
  province_code: '48',
  kind: 'golden',
  category: 'park',
};
const s = { key: p.key, province: '48', kind: 'golden', gallery: [] };
const r = {
  key: p.key,
  province_code: '48',
  reviewed: true,
  provider: 'pexels',
  title: 'APEC Park',
  author: 'Example',
  page: 'https://www.pexels.com/photo/apec-park-123/',
  url: 'https://images.pexels.com/photos/123/pexels-photo-123.jpeg',
  sha256: 'b'.repeat(64),
  width: 1600,
  height: 900,
  license_code: 'Pexels',
  license_url: 'https://www.pexels.com/license/',
  license_evidence: 'https://www.pexels.com/license/',
  evidence: 'Manual visual review of roof, location and photo page',
};
const proof = { ...r, checked_at: '2026-12-22' };
const pixels = { ok: true, width: r.width, height: r.height, quality: 0.8 };
test('local import requires explicit files and extension needs a separate parent', () => {
  const args = ['--batch', 'dss6-test', '--file', 'review.json'];
  assert.equal(parameters(['import', ...args]).job, 'import');
  assert.throws(() => parameters(['import', '--batch', 'dss6-test']));
  assert.throws(() => parameters(['extend', ...args]));
  assert.throws(() => parameters(['extend', ...args, '--reuse', 'dss6-test']));
  assert.equal(parameters(['extend', ...args, '--reuse', 'dss6-old']).reuse, 'dss6-old');
});
test('extensions only collect scoped vacant keys and Commons images', () => {
  const a = { ...r, titles: ['File:Park_1.jpg', 'File:Park 1.jpg'] };
  assert.equal(claimsFor([a], [s])[p.key].length, 1);
  for (const change of [
    { key: 'other' },
    { province_code: '01' },
    { evidence: '' },
    { titles: ['https://example.com/x.png'] },
    { titles: ['File:a|File:b.jpg'] },
  ])
    assert.throws(() => claimsFor([{ ...a, ...change }], [s]));
  assert.throws(() => claimsFor([a], [{ ...s, hero: {} }]));
});
test('revalidate provider identity, scope, credit and decoded dimensions before stage', () => {
  const hero = curatedHero(p, r, proof, pixels, 'c'.repeat(40));
  assert.ok(Number.isFinite(hero.rankScore));
  assert.equal(checkRows([p], [{ ...s, hero }], [], {}).length, 1);
  for (const patch of [
    { source: 'manual' },
    { license: { code: 'CC0' } },
    { providerName: 'Wikimedia Commons' },
    { page: 'http://example.org' },
    { curation: null },
  ])
    assert.throws(() => checkRows([p], [{ ...s, hero: { ...hero, ...patch } }], [], {}));
  for (const patch of [
    { reviewed: false },
    { key: 'other' },
    { province_code: '79' },
    { author: '' },
    { width: 1610 },
    { provider: 'unknown' },
    { license_code: 'CC0' },
    { url: r.url.replace('/123/', '/456/') },
    { url: r.url.replace('images.', 'images.fake.') },
    { page: r.page.replace('www.', 'www.@') },
  ])
    assert.throws(() => curatedHero(p, { ...r, ...patch }, proof, pixels, 'c'.repeat(40)));
});
test('oEmbed must confirm author, size, file, photo ID and reusable license', () => {
  const page = 'https://www.flickr.com/photos/user/123/';
  const f = {
    ...r,
    provider: 'flickr',
    page,
    url: 'https://live.staticflickr.com/42/123_abcd_b.jpg',
    license_evidence: 'https://www.flickr.com/services/oembed/?url=' + encodeURIComponent(page),
    license_url: 'https://creativecommons.org/licenses/by/4.0/',
    license_code: 'CC-BY-4.0',
    width: 1024,
    height: 683,
  };
  const a = {
    provider_name: 'Flickr',
    type: 'photo',
    web_page: page,
    url: f.url,
    license_url: f.license_url,
    author_name: f.author,
    title: f.title,
    width: 1024,
    height: 683,
  };
  assert.equal(validateCredit(f, a).title, 'flickr:123');
  const zero = 'https://creativecommons.org/publicdomain/zero/1.0/';
  assert.equal(
    validateCredit(
      { ...f, license_code: 'CC0-1.0', license_url: zero },
      { ...a, license_url: zero },
    ).license.label,
    'CC0 1.0',
  );
  for (const patch of [
    { width: 500 },
    { license_url: f.license_url.replace('by/', 'by-nc/') },
    { author_name: 'other' },
    { web_page: 'https://example.org/' },
    { url: f.url.replace('123', '999') },
  ])
    assert.throws(() => validateCredit(f, { ...a, ...patch }));
  assert.throws(() =>
    validateCredit(
      { ...f, license_url: a.license_url.replace('by/', 'by-nd/') },
      { ...a, license_url: a.license_url.replace('by/', 'by-nd/') },
    ),
  );
});
test('Panoramax requires the same item and producer in STAC', () => {
  const id = '6b61ad23-0cd0-47e7-bd82-7cffc425f128';
  const page = 'https://panoramax.openstreetmap.fr/api/collections/' + id + '/items/' + id;
  const item = {
    ...r,
    page,
    provider: 'panoramax',
    url: 'https://panoramax.openstreetmap.fr/images/6b/61/ad/23/0cd0-47e7-bd82-7cffc425f128.jpg',
    license_url: 'https://creativecommons.org/licenses/by-sa/4.0/',
    license_code: 'CC-BY-SA-4.0',
    license_evidence: page,
  };
  const a = {
    id,
    providers: [{ roles: ['producer'], name: item.author }],
    properties: { license: item.license_code },
    links: [
      { rel: 'self', href: page },
      { rel: 'license', href: item.license_url },
    ],
    assets: { hd: { href: item.url } },
  };
  assert.equal(validateCredit(item, a).title, 'panoramax:' + id);
  assert.throws(() => validateCredit(item, { ...a, providers: [] }));
  assert.throws(() => validateCredit(item, { ...a, links: [] }));
});
test('local queue cannot inject HTML and suppresses many private and contact labels', () => {
  assert.equal(searchName(p.name_vi), p.name_vi);
  for (const x of [
    'Công viên 0912.345.678',
    'Nhà tôi gần chợ',
    'Căn hộ Hồ Tây',
    'Chợ @example',
    '<script>',
    'Zalo chùa ABC',
    'My Home',
    'Cầu 098 123 45 67',
  ])
    assert.equal(searchName(x), null);
  const html = queueHtml([{ name: '</script><b>injected' }]);
  assert.ok(!html.includes('</script><b>'));
  assert.ok(html.includes('https://www.google.com/search'));
  assert.ok(!html.includes('fetch('));
});
import { makeIndex, matchLine } from './title-index.mjs';
test('title leads require a whole phrase and local context and remain unapproved', () => {
  const index = makeIndex([
    p,
    { ...p, key: 'other', province_code: '01' },
    { ...p, key: 'stacked', coord_pileup: true },
  ]);
  const [hit, ...others] = matchLine(index, '6\tCông_viên_APEC,_Đà_Nẵng.jpg');
  assert.equal(hit.key, p.key);
  assert.equal(hit.title, 'File:Công viên APEC, Đà Nẵng.jpg');
  assert.equal(hit.evidence, undefined);
  assert.equal(others.length, 0);
  for (const line of [
    '6\tCong_vien_APEC.jpg',
    '6\tCong_vien_APECX_Da_Nang.jpg',
    '14\tCong_vien_APEC_Da_Nang.jpg',
    '6\tCong_vien_APEC_Da_Nang.svg',
  ])
    assert.deepEqual(matchLine(index, line), []);
});
