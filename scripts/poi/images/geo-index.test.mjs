import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { fileRows, nearbyPages, poiIndex, resolveTitles, scanDump } from './geo-index.mjs';

const poi = (key, latitude, longitude, province_code = '01') => ({
  key,
  latitude,
  longitude,
  province_code,
  category: 'museum',
});
const pois = [poi('museum', 21.0299, 105.85), poi('other', 20.954, 107.03, '22')];
const header =
  [
    'CREATE TABLE ' + String.fromCharCode(96) + 'geo_tags' + String.fromCharCode(96) + ' (',
    '  "gt_id" int(10) unsigned NOT NULL AUTO_INCREMENT,',
    '  "gt_page_id" int(10) unsigned NOT NULL,',
    '  "gt_globe" varbinary(32) NOT NULL,',
    '  "gt_primary" tinyint(1) NOT NULL,',
    '  "gt_lat" decimal(11,8) DEFAULT NULL,',
    '  "gt_lon" decimal(11,8) DEFAULT NULL',
    ');',
    'INSERT INTO "geo_tags" VALUES',
  ].join('\n') + '\n';
const sql =
  header +
  [
    "(1,100,'earth',1,21.03000000,105.85000000,NULL,'camera',NULL,NULL,NULL,NULL,NULL),",
    "(2,101,'earth',1,21.02990000,105.85000000,NULL,NULL,NULL,NULL,NULL,NULL,NULL),",
    "(3,102,'earth',1,20.95400000,107.03000000,NULL,NULL,NULL,NULL,NULL,NULL,NULL),",
    "(4,102,'earth',1,20.95400000,107.03000000,NULL,NULL,NULL,NULL,NULL,NULL,NULL),",
    "(5,103,'earth',0,21.02990000,105.85000000,NULL,NULL,NULL,NULL,NULL,NULL,NULL),",
    "(6,104,'moon',1,21.02990000,105.85000000,NULL,NULL,NULL,NULL,NULL,NULL,NULL),",
    "(7,105,'earth',1,20.12000000,105.85000000,NULL,NULL,NULL,NULL,NULL,NULL,NULL);",
  ].join('\n');

test('nearby index sees across tile boundaries, honours feature radii and ignores pileups', () => {
  const index = poiIndex([
    ...pois,
    { ...poi('area', 16, 108), category: 'beach' },
    { ...poi('crowded', 21.5, 106), coord_pileup: true },
  ]);
  assert.equal(index(21.0301, 105.85).key, 'museum');
  assert.equal(index(21.032, 105.85), undefined);
  assert.equal(index(16.012, 108).key, 'area');
  assert.equal(index(16.014, 108), undefined);
  assert.equal(index(21.5, 106), undefined);
  assert.throws(() => poiIndex([poi('unsupported', 21, 106, '96')]));
  assert.throws(() => poiIndex([poi('invalid', NaN, 106)]));
});

test('stream parser considers only primary Earth coordinates, deduplicates and interleaves regions', async () => {
  const chunks = Array.from({ length: Math.ceil(sql.length / 7) }, (_, i) =>
    Buffer.from(sql.slice(i * 7, i * 7 + 7)),
  );
  const rows = await nearbyPages(chunks, pois);
  assert.deepEqual(rows, [
    { pageid: 101, lat: 21.0299, lon: 105.85 },
    { pageid: 102, lat: 20.954, lon: 107.03 },
    { pageid: 100, lat: 21.03, lon: 105.85 },
  ]);
  await assert.rejects(nearbyPages([sql.replace('gt_lat', 'gt_height')], pois), /schema/);
  await assert.rejects(nearbyPages([header], pois), /No usable/);
});

test('compressed input must match the published checksum', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wolfari-geo-'));
  t.after(() => rm(dir, { recursive: true }));
  const path = join(dir, 'fixture.sql.gz');
  const bytes = gzipSync(sql);
  await writeFile(path, bytes);
  const sha1 = createHash('sha1').update(bytes).digest('hex');
  assert.equal((await scanDump({ path, sha1 }, pois)).length, 3);
  await assert.rejects(scanDump({ path, sha1: '0'.repeat(40) }, pois), /checksum/);
});

test('namespace, redirects, deleted files and unsupported media cannot become photo candidates', () => {
  const titles = [
    { ns: 6, title: 'File:Museum.JPG' },
    { ns: 14, title: 'Category:Museum' },
    { ns: 6, title: 'File:Museum.jpg', redirect: true },
    { ns: 6, title: 'File:Historical.svg' },
    { missing: true },
  ].map((r, pageid) => ({ ...r, pageid }));
  const pages = titles.map(({ pageid }) => ({ pageid, lat: 21, lon: 105 }));
  assert.deepEqual(fileRows(pages, titles.reverse()), [
    { title: 'File:Museum.JPG', lat: 21, lon: 105 },
  ]);
});

test('batched title discovery validates completeness, handles missing IDs and preserves progress', async () => {
  const pages = Array.from({ length: 53 }, (_, i) => ({ pageid: i + 1, lat: 21, lon: 105 }));
  const sizes = [],
    progress = [];
  const http = {
    json: async (url, opts) => {
      const params = new URL(url).searchParams;
      const ids = params.get('pageids').split('|').map(Number);
      sizes.push(ids.length);
      assert.equal(opts.gapMs, 1500);
      assert.equal(params.get('maxlag'), '5');
      return {
        query: {
          pages: ids.map((pageid) =>
            pageid === 53
              ? { pageid, missing: true }
              : { pageid, ns: 6, title: 'File:Photo ' + pageid + '.jpg' },
          ),
        },
      };
    },
  };
  const rows = await resolveTitles(http, pages, (files, n) => progress.push([files.length, n]));
  assert.equal(rows.length, 52);
  assert.deepEqual(sizes, [50, 3]);
  assert.deepEqual(progress, [
    [50, 50],
    [52, 53],
  ]);
  await assert.rejects(
    resolveTitles({ json: async () => ({ query: { pages: [] } }) }, pages, () => {}),
    /Incomplete Commons/,
  );
});

test('the same title response yields a distinct, geolocated category index with no extra lookup', async () => {
  const data = [
    { ns: 6, title: 'File:Ha Long.jpg' },
    { ns: 14, title: 'Category:Ha Long Bay' },
    { ns: 14, title: 'Category:Deleted', missing: true },
    { ns: 14, title: 'Category:Old Name', redirect: true },
    { ns: 6, title: 'Category:Wrong namespace' },
    { ns: 14, title: 'File:Not a category.jpg' },
    { ns: 14, title: 'Category:Ha Long Bay' },
  ].map((row, i) => ({ ...row, pageid: i + 1 }));
  const pages = data.map(({ pageid }) => ({ pageid, lat: 20 + pageid / 100, lon: 107 }));
  let requests = 0;
  const http = {
    json: async () => {
      requests++;
      return { query: { pages: [...data].reverse() } };
    },
  };
  const files = await resolveTitles(http, pages, (rows, processed, categories) => {
    assert.equal(processed, 7);
    assert.equal(rows.length, 1);
    assert.deepEqual(categories, [{ title: 'Category:Ha Long Bay', lat: 20.07, lon: 107 }]);
  });
  assert.deepEqual(files, [{ title: 'File:Ha Long.jpg', lat: 20.01, lon: 107 }]);
  assert.equal(requests, 1);
});
