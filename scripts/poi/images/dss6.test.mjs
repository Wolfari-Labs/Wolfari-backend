import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parameters } from './dss6.mjs';
import { mergeExclusions } from './review.mjs';
import { distribution } from './audit.mjs';
import { checkRows, linksForPhotos, variantDigest } from './local-batch.mjs';
import { localPhotoNames } from './aliases.mjs';
import { boundedPhoto, retrySeconds } from './http.mjs';
import { assertScope, assertDevelopment, regions, total } from './local-scope.mjs';
import { contextPages } from './geo-context.mjs';
import { titleBatches, articlePhotos } from './commons.mjs';
import { geoCandidates, osmArticleLinks, strongIdentity, trustedLinks } from './discover.mjs';
import { exclusionFilter, licenseFor, photoURL, rankCandidates } from './rank.mjs';

const poi = {
  name_vi: 'Chùa Thiên Mụ',
  aliases: [],
  key: 'example',
  category: 'temple',
  province_code: '46',
  latitude: 16.451,
  longitude: 107.561,
  kind: 'overture',
};
const title = 'File:Thien Mu Pagoda.jpg';
test('file-level holds also protect duplicate POI aliases, pair holds remain narrow', () => {
  const blocked = exclusionFilter([
    { key: 'a', title, scope: 'file' },
    { key: 'a', title: 'other' },
    { key: 'b' },
  ]);
  assert.equal(blocked('c', title), true);
  assert.equal(blocked('b', 'any'), true);
  assert.equal(blocked('a', 'other'), true);
  assert.equal(blocked('c', 'other'), false);
});
test('quality quantiles are numeric and do not change input order', () => {
  const numbers = [800, 1024, 930];
  assert.deepEqual(distribution(numbers), { min: 800, p10: 800, median: 930, max: 1024 });
  assert.deepEqual(numbers, [800, 1024, 930]);
  assert.equal(distribution([]), null);
});
test('OSM articles need the exact specific name, a nearby pin and an unclaimed entity', () => {
  const record = {
    ...poi,
    source_id: 'way/123',
    wikidata: 'Q123',
    wiki: 'vi:Chùa Thiên Mụ',
    commons: 'Category:Thien Mu Pagoda',
  };
  const [link] = osmArticleLinks([poi], [record], []);
  assert.equal(link.item.wiki_vi, poi.name_vi);
  assert.equal(link.item.commons_category, 'Thien Mu Pagoda');
  assert.equal(osmArticleLinks([poi], [record], [link]).length, 0);
  for (const patch of [
    { name_vi: 'Chùa Thiên Mụ làng khác' },
    { latitude: poi.latitude + 0.002 },
    { coord_pileup: true },
  ])
    assert.equal(osmArticleLinks([{ ...poi, ...patch }], [record], []).length, 0);
});
test('the review export only excludes the displayed photo and preserves earlier decisions', () => {
  const rows = [{ key: 'earlier' }],
    pair = { key: 'site', title },
    accepted = [{ key: 'site', hero: { title } }];
  assert.deepEqual(mergeExclusions(rows, [pair, pair], accepted), [
    ...rows,
    { ...pair, reason: 'review' },
  ]);
  assert.throws(() => mergeExclusions(rows, [{ ...pair, title: 'File:Other.jpg' }], accepted));
  assert.throws(() => mergeExclusions(rows, [{ key: 'site' }], accepted));
  assert.throws(() => parameters(['exclude', '--batch', 'dss6-test']));
  assert.equal(
    parameters(['exclude', '--batch', 'dss6-test', '--file', 'example.json']).file,
    'example.json',
  );
});
const info = {
  title,
  page: 'https://commons.wikimedia.org/wiki/File:Thien_Mu_Pagoda.jpg',
  thumburl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/test.jpg/1280px-test.jpg',
  width: 3200,
  height: 2000,
  mime: 'image/jpeg',
  sha1: 'a'.repeat(40),
  author: 'An',
  categories: ['Thien Mu Pagoda'],
  meta: {
    License: 'cc-by-sa-4.0',
    LicenseShortName: 'CC BY-SA 4.0',
    LicenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
    Artist: 'An',
  },
};
const env = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://local@127.0.0.1:5432/travel_db',
  MINIO_ENDPOINT: '127.0.0.1:9000',
};

test('pins the requested regions, batch names and actions', () => {
  assert.equal(total, 26092);
  assert.equal(
    parameters(['all', '--batch', 'dss6-new', '--reuse', 'dss6-prior']).reuse,
    'dss6-prior',
  );
  for (const args of [
    ['all', '--batch', 'dss6-new', '--reuse', '../foo'],
    ['all', '--batch', 'dss6-new', '--reuse', 'dss6-new'],
    ['activate', '--batch', 'dss6-new', '--reuse', 'dss6-prior'],
  ])
    assert.throws(() => parameters(args));
  assert.deepEqual(regions, ['01', '22', '31', '46', '48', '79']);
  assert.equal(parameters(['all', '--batch', 'dss6-local']).alternatives, 1);
  for (const args of [
    ['all', '--batch', '../bad'],
    ['stage', '--batch', 'dss6-dev', '--activate'],
    ['all', '--batch', 'dss6-aaa', '--alternatives', '0'],
    ['prod'],
  ])
    assert.throws(() => parameters(args));
  assert.throws(() => assertScope([]), /counts/);
  assert.throws(() => assertScope([{ ...poi, province_code: '04' }]), /out-of-scope/);
});
test('scope refuses non-local storage and query overrides before connecting', () => {
  assertDevelopment(env);
  for (const patch of [
    { NODE_ENV: 'production' },
    { DATABASE_URL: env.DATABASE_URL + '?host=remote' },
    { MINIO_ENDPOINT: 'example.org:9000' },
    { DATABASE_URL: 'postgresql://127.0.0.1:5432/identity_db' },
  ])
    assert.throws(() => assertDevelopment({ ...env, ...patch }));
});
test('refuses ambiguous geography, generic labels and administrative matches', () => {
  assert.equal(
    strongIdentity({ ...poi, name_vi: 'Thánh đường hồi giáo Chợ Lớn' }, { label_vi: 'Chợ Lớn' }),
    false,
  );
  assert.equal(
    strongIdentity({ ...poi, name_vi: 'Vung Tau Front beach' }, { label_vi: 'Vũng Tàu' }),
    false,
  );
  assert.equal(
    strongIdentity({ ...poi, name_vi: 'Chùa Thiên Mụ - Huế' }, { label_vi: 'Chùa Thiên Mụ' }),
    true,
  );
  assert.equal(
    strongIdentity(
      { ...poi, name_vi: 'Chùa Thiên Mụ - Huế', coord_pileup: true },
      { label_vi: 'Chùa Thiên Mụ' },
    ),
    false,
  );
  assert.equal(
    trustedLinks([poi], [{ ...poi, label_vi: poi.name_vi, qid: 'Q123', p31: ['Q515'] }], []).length,
    0,
  );
});
test('matches geo and a bilingual whole name across grid boundaries, never GPS alone', () => {
  const location = { lat: 16.451, lon: 107.56 };
  const hits = [];
  geoCandidates(
    [
      { ...poi, longitude: 107.55999 },
      { ...poi, key: 'pile', coord_pileup: true },
    ],
    [
      { title, ...location },
      { title: 'File:IMG 001.jpg', ...location },
      { title: 'File:DSC 02.jpg', categories: ['Thien Mu Pagoda'], ...location },
      { title: 'File:Thien Mu Pagoda 2.jpg', ...location, lat: 15 },
    ],
    (key, file) => hits.push([key, file]),
  );
  assert.deepEqual(hits, [
    ['example', title],
    ['example', 'File:DSC 02.jpg'],
  ]);
});
test('context query selects five closest, skips outliers and pileups', () => {
  const pages = Array.from({ length: 8 }, (_, n) => ({
    pageid: n,
    lat: poi.latitude + n / 100000,
    lon: poi.longitude,
  }));
  assert.deepEqual(contextPages([poi], pages), pages.slice(0, 5));
  assert.deepEqual(contextPages([{ ...poi, coord_pileup: true }], pages), []);
  assert.deepEqual(contextPages([poi], pages, { limit: 20, pointRadius: 150 }), pages);
});
test('abbreviated local labels require a district qualifier, a specific name and actual proximity', () => {
  const p = { ...poi, name_vi: 'Chùa Thiên Mụ - phường Hương Long' };
  assert.ok(localPhotoNames(p).includes('Chùa Thiên Mụ'));
  for (const patch of [
    { coord_pileup: true },
    { name_vi: 'Chùa Thiên Mụ - Khách sạn, Huế' },
    { name_vi: 'Chùa Thiên Mụ - kinh doanh' },
  ])
    assert.ok(!localPhotoNames({ ...p, ...patch }).includes('Chùa Thiên Mụ'));
  const hits = [];
  geoCandidates(
    [p],
    [
      {
        title: 'File:Unknown.jpg',
        lat: poi.latitude,
        lon: poi.longitude,
        description: 'A view of Thien Mu Pagoda in Hue',
      },
      {
        title: 'File:Other.jpg',
        lat: poi.latitude + 0.0012,
        lon: poi.longitude,
        description: 'A view of Thien Mu Pagoda in Hue',
      },
    ],
    (key, file) => hits.push(file),
  );
  assert.deepEqual(hits, ['File:Unknown.jpg']);
});
test('only save entity links supporting an accepted hero', () => {
  const links = ['a', 'b', 'c', 'd'].map((key) => ({ key }));
  const selected = [
    { key: 'a', hero: { evidence: 'p18' } },
    { key: 'b', hero: { evidence: 'geo' } },
    { key: 'c' },
  ];
  assert.deepEqual(linksForPhotos(selected, links), [{ key: 'a' }]);
});
test('bounded downloads and HTTP date / seconds backoff', async () => {
  assert.equal(retrySeconds('7', 1), 7);
  assert.equal(
    retrySeconds('Wed, 21 Oct 2015 07:28:00 GMT', 1, Date.parse('2015-10-21T07:27:33Z')),
    27,
  );
  assert.equal(retrySeconds(null, 2), 8);
  assert.equal((await boundedPhoto(new Response('abc'), 3)).toString(), 'abc');
  await assert.rejects(boundedPhoto(new Response('abcd'), 3), /limit/);
  await assert.rejects(
    boundedPhoto(new Response('a', { headers: { 'content-length': '5' } }), 3),
    /limit/,
  );
});
test('allowlist requires mutually consistent author, license and source links', () => {
  assert.equal(licenseFor(info).code, 'CC-BY-SA-4.0');
  for (const patch of [
    { Artist: 'Unknown author' },
    { LicenseShortName: 'CC BY-NC-SA 4.0' },
    { UsageTerms: 'No derivatives' },
    { License: 'cc-by-sa-7.9' },
    { LicenseUrl: 'https://creativecommons.org/licenses/by-nd/4.0' },
    { LicenseUrl: 'https://example.org/licenses/by-sa/4.0' },
  ])
    assert.equal(licenseFor({ ...info, meta: { ...info.meta, ...patch } }), null);
  assert.equal(licenseFor({ ...info, page: 'https://example.org/wiki/File:x' }), null);
  assert.equal(
    licenseFor({ ...info, meta: { License: 'pd', LicenseShortName: 'Public domain' } }).code,
    'PD',
  );
  assert.equal(
    licenseFor({
      ...info,
      meta: { License: 'pd', LicenseShortName: 'Public domain', LicenseUrl: 'javascript:bad' },
    }),
    null,
  );
  assert.equal(
    licenseFor({
      ...info,
      meta: {
        License: 'cc0',
        LicenseShortName: 'CC0',
        LicenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      },
    }).code,
    'CC0-1.0',
  );
});
test('rejects look-alike media origins and credentials', () => {
  assert.ok(photoURL(info.thumburl));
  for (const u of [
    'https://upload.wikimedia.org.evil.invalid/wikipedia/commons/a',
    'https://x@upload.wikimedia.org/wikipedia/commons/a',
    'file:///tmp/a',
    'http://127.0.0.1/x',
  ])
    assert.equal(photoURL(u), false);
});
test('a prior automatic hit cannot reorder the reviewed fallback list', () => {
  const other = 'File:Thien Mu Pagoda alternative.jpg';
  const infos = { [title]: info, [other]: { ...info, title: other, sha1: 'c'.repeat(40) } };
  const rows = rankCandidates(
    poi,
    [
      { title: other, evidence: { kind: 'geo', distance: 4 } },
      { title, evidence: { kind: 'manual' } },
      { title: other, evidence: { kind: 'manual' } },
    ],
    infos,
    null,
    {},
  );
  assert.deepEqual(
    rows.map((r) => r.info.title),
    [title, other],
  );
});
test('location in the background and a blind spatial match do not win', () => {
  const evidence = { kind: 'geo', distance: 10 };
  assert.equal(rankCandidates(poi, [{ title, evidence }], { [title]: info }, null, {}).length, 1);
  for (const other of [
    'File:Farm seen from the Thien Mu Pagoda.jpg',
    'File:IMG 0001.jpg',
    'File:NewOne - Thien Mu Pagoda.jpg',
  ]) {
    assert.equal(
      rankCandidates(
        poi,
        [{ title: other, evidence }],
        { [other]: { ...info, title: other, categories: [] } },
        null,
        {},
      ).length,
      0,
    );
  }
});
test('MediaWiki batches are unique, bounded and resolve redirects', async () => {
  const rows = Array.from({ length: 110 }, (_, n) => 'Chùa ' + n);
  assert.deepEqual(
    titleBatches([...rows, rows[0]]).map((g) => g.length),
    [50, 50, 10],
  );
  assert.ok(
    titleBatches(rows.map((s) => s.repeat(10))).every(
      (a) => encodeURIComponent(a.join('|')).length < 6500,
    ),
  );
  const http = {
    json: async () => ({
      query: {
        normalized: [{ from: 'foo', to: 'Foo' }],
        redirects: [{ from: 'Foo', to: 'Bar' }],
        pages: [{ title: 'Bar', pageimage: 'X.jpg' }],
      },
    }),
  };
  assert.equal((await articlePhotos(http, 'vi', ['foo'])).get('foo'), 'File:X.jpg');
});
test('HTTP and storage agree regardless of order but not swapped or missing photos', () => {
  const a = ['a/320.webp', 'first'];
  const b = ['b/320.webp', 'second'];
  const expected = variantDigest([a, b]);
  assert.equal(variantDigest([b, a]), expected);
  assert.notEqual(variantDigest([a]), expected);
  assert.notEqual(variantDigest([a, a]), expected);
  assert.notEqual(
    variantDigest([
      [a[0], b[1]],
      [b[0], a[1]],
    ]),
    expected,
  );
});
test('preflight rejects duplicated keys, stale photos, partial rows and foreign links', () => {
  const hero = {
    ...info,
    license: licenseFor(info),
    license_url: info.meta.LicenseUrl,
    sourceSha1: info.sha1,
    sha256: 'b'.repeat(64),
    pixels: { ok: true, width: 1280 },
    final: 0.9,
  };
  const row = { ...poi, province: '46', gallery: [], hero };
  const verify = (selection, links = []) => checkRows([poi], selection, links, { [title]: info });
  assert.equal(verify([row]).length, 1);
  assert.throws(() => verify([]));
  assert.throws(() => verify([row, row]));
  assert.throws(() => verify([{ ...row, hero: { ...hero, sourceSha1: 'different' } }]));
  assert.throws(() => verify([{ ...row, hero: { ...hero, author: 'wrong' } }]));
  assert.throws(() => verify([row], [{ key: 'wrong', kind: 'overture' }]));
});
