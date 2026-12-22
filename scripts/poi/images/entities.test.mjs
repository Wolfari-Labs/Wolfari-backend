import assert from 'node:assert/strict';
import test from 'node:test';
import { collectEntities, isAdministrativeEntity, parseEntities } from './entities.mjs';

const entry = (value) => ({ value });
const binding = (fields = {}) => ({
  item: entry('http://www.wikidata.org/entity/Q123'),
  coord: entry('Point(108.22 16.06)'),
  label_vi: entry('Cầu Rồng'),
  image: entry('http://commons.wikimedia.org/wiki/Special:FilePath/C%E1%BA%A7u_R%E1%BB%93ng.jpg'),
  ...fields,
});
const response = (...bindings) => ({ results: { bindings } });
const poi = { longitude: 108.22, latitude: 16.06, province_code: '48', category: 'bridge' };

test('preserves multiple P18 images while deduplicating aliases and P31 types', () => {
  const row = binding({
    alias: entry('Dragon Bridge'),
    p31: entry('http://www.wikidata.org/entity/Q12280'),
    wiki_vi: entry('https://vi.wikipedia.org/wiki/C%E1%BA%A7u_R%E1%BB%93ng'),
  });
  const alternate = {
    ...row,
    image: entry('https://commons.wikimedia.org/wiki/Special:FilePath/Bridge_2.jpg'),
  };
  const [item] = parseEntities(response(row, alternate, row));
  assert.equal(item.qid, 'Q123');
  assert.deepEqual([item.longitude, item.latitude], [108.22, 16.06]);
  assert.equal(item.wiki_vi, 'Cầu Rồng');
  assert.deepEqual(item.aliases, ['Dragon Bridge']);
  assert.deepEqual(item.p31, ['Q12280']);
  assert.equal(item.p18, 'File:Cầu Rồng.jpg');
  assert.deepEqual(item.images, ['File:Cầu Rồng.jpg', 'File:Bridge 2.jpg']);
});

test('rejects invalid point, label, URL, title and response without creating fabricated links', () => {
  assert.deepEqual(
    parseEntities(
      response(
        binding({ coord: entry('Point(108 116)') }),
        binding({ coord: undefined }),
        binding({ label_vi: undefined }),
        binding({ image: entry('https://example.org/wiki/Special:FilePath/Test.jpg') }),
        binding({ image: entry('https://commons.wikimedia.org/wiki/Special:FilePath/Malformed%') }),
        binding({ image: entry('https://commons.wikimedia.org/wiki/Special:FilePath/A%7CB.jpg') }),
      ),
    ),
    [],
  );
  assert.throws(() => parseEntities({ error: 'timeout' }), /Invalid Wikidata response/);
});

test('queries both routes once per cell, including entities with no P18, and prunes remote results', async () => {
  const queries = [];
  const stub = {
    sparql: async (query) => {
      queries.push(query);
      if (!query.includes('FILTER NOT EXISTS'))
        return response(
          binding(),
          binding({
            item: entry('http://www.wikidata.org/entity/Q124'),
            coord: entry('Point(108.99 16.88)'),
          }),
        );
      return response(
        binding({
          item: entry('http://www.wikidata.org/entity/Q125'),
          image: undefined,
          cat: entry('Dragon Bridge'),
        }),
        binding({
          item: entry('http://www.wikidata.org/entity/Q126'),
          image: undefined,
          wiki_en: entry('https://en.wikipedia.org/wiki/Dragon_Bridge'),
        }),
      );
    },
  };
  const { items, progress } = await collectEntities([poi, poi], stub);
  assert.equal(queries.length, 2);
  assert.match(queries[0], /Point\(108 16\)/);
  assert.match(queries[1], /FILTER NOT EXISTS/);
  assert.deepEqual(
    progress.map((p) => p.keptTotal),
    [1, 3],
  );
  assert.deepEqual(
    items.map((item) => item.qid),
    ['Q123', 'Q125', 'Q126'],
  );
  assert.equal(items[1].p18, undefined);
  assert.equal(items[1].commons_category, 'Dragon Bridge');
  assert.equal(items[2].wiki_en, 'Dragon Bridge');
});

test('includes a neighbouring cell across the boundary and deduplicates the same QID', async () => {
  const next = { ...poi, longitude: 107.9999 };
  const stub = { sparql: async () => response(binding({ coord: entry('Point(108.0001 16.06)') })) };
  const { items, progress } = await collectEntities([next], stub);
  assert.equal(progress.length, 4);
  assert.equal(items.length, 1);
});

test('fails before network access on unexpected regions and coordinates, and propagates WDQS failures', async () => {
  let requests = 0;
  const stub = {
    sparql: async () => {
      requests++;
      throw new Error('timeout');
    },
  };
  await assert.rejects(collectEntities([], stub), /non-empty/);
  await assert.rejects(collectEntities([{ ...poi, province_code: '04' }], stub), /Unexpected/);
  await assert.rejects(collectEntities([{ ...poi, longitude: NaN }], stub), /Unexpected/);
  assert.equal(requests, 0);
  await assert.rejects(collectEntities([poi], stub), /timeout/);
  assert.equal(requests, 1);
});

test('excludes administrative labels only if every stated P31 is administrative', () => {
  assert.equal(isAdministrativeEntity({ p31: ['Q687188'] }), true); // Sài Gòn ward
  assert.equal(isAdministrativeEntity({ p31: ['Q3249005', 'Q1549591'] }), true); // Vũng Tàu
  assert.equal(isAdministrativeEntity({ p31: ['Q3146899'] }), true); // diocese, not its cathedral
  assert.equal(isAdministrativeEntity({ p31: ['Q687188', 'Q23442'] }), false); // Tuần Châu island
  assert.equal(isAdministrativeEntity({ p31: ['Q15661340', 'Q210272', 'Q57821', 'Q515'] }), false);
  assert.equal(isAdministrativeEntity({ p31: [] }), false);
  assert.equal(isAdministrativeEntity(undefined), false);
});
