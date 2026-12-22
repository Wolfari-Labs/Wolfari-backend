import assert from 'node:assert/strict';
import test from 'node:test';
import { articlePages, searchCentres, sparseTitles, viWikiIndex, viWikiPage } from './viwiki.mjs';

const poi = {
  key: 'dn-cau-rong',
  name_vi: 'Cầu Rồng',
  category: 'bridge',
  latitude: 16.0612,
  longitude: 108.2274,
  province_code: '48',
};
const article = {
  pageid: 42,
  ns: 0,
  title: 'Cầu Rồng (Đà Nẵng)',
  coordinates: [{ primary: true, globe: 'earth', lat: 16.0613, lon: 108.2275 }],
  pageprops: { wikibase_item: 'Q42' },
  pageimage: 'Golden_dragon.jpg',
  original: { source: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Golden_dragon.jpg' },
};
const index = viWikiIndex([poi]);
const file = (title) => ({ ns: 6, title: 'Tập tin:' + title });
const shared = (title) => ({
  ...file(title),
  imagerepository: 'shared',
  imageinfo: [{ url: 'https://upload.wikimedia.org/wikipedia/commons/0/01/photos.jpg' }],
});

test('a dense search and a sparse batch cover distinct POIs and exclude piled-up and out-of-region pins', () => {
  const dense = Array.from({ length: 25 }, (_, i) => ({ ...poi, key: 'pin' + i }));
  const remote = {
    ...poi,
    key: 'other',
    name_vi: 'Đình Kim Ngân',
    province_code: '01',
    latitude: 21.032,
    longitude: 105.849,
  };
  const rows = [
    ...dense,
    remote,
    { ...remote, coord_pileup: true },
    { ...remote, province_code: '04' },
  ];
  const centres = searchCentres(rows);
  assert.equal(centres.length, 1);
  assert.equal(searchCentres(rows, 1).length, 2);
  assert.deepEqual(sparseTitles(rows, centres), {
    sparse: 1,
    skipped: 0,
    titles: ['Đình Kim Ngân'],
  });
});
test('a direct title lookup never forwards URLs, telephone numbers or API separators', () => {
  const list = [
    'Chùa Thiên Mụ',
    'Cầu Rồng|Chùa Thiên Mụ',
    'abc@example.com',
    'Đặt vé 098 765 4321',
    'https://site.test/a',
    'Huế',
  ];
  const result = sparseTitles(
    list.map((name_vi) => ({ ...poi, name_vi })),
    [],
  );
  assert.deepEqual(result.titles, ['Chùa Thiên Mụ']);
  assert.equal(result.skipped, 5);
});
test('accepts a specific title with disambiguation and primary coordinates within the category radius', () => {
  assert.deepEqual(viWikiPage(index, article), {
    title: article.title,
    lat: 16.0613,
    lon: 108.2275,
    qid: 'Q42',
    coordinateSource: 'viwiki',
    pageimage: 'File:Golden dragon.jpg',
    images: [],
  });
  for (const title of ['Cầu', 'Đà Nẵng', 'Cầu Rồng (phường)', 'Lễ hội Cầu Rồng', 'Cầu Rồng 2'])
    assert.equal(viWikiPage(index, { ...article, title }), null);
  for (const coord of [{ primary: false }, { globe: 'moon' }, { lat: 16.5 }, { lon: '108' }])
    assert.equal(
      viWikiPage(index, { ...article, coordinates: [{ ...article.coordinates[0], ...coord }] }),
      null,
    );
});
test('without Wikipedia coordinates requires an identical article and QID on a nearby Wikidata item', () => {
  const item = {
    qid: 'Q42',
    wiki_vi: article.title,
    latitude: poi.latitude,
    longitude: poi.longitude,
  };
  const linked = viWikiIndex([poi], [item]);
  const candidate = { ...article, coordinates: [] };
  assert.equal(viWikiPage(linked, candidate).coordinateSource, 'wikidata');
  assert.equal(viWikiPage(linked, { ...candidate, pageprops: { wikibase_item: 'Q41' } }), null);
  assert.equal(viWikiPage(linked, { ...candidate, title: 'Cầu Rồng' }), null);
  assert.equal(
    viWikiPage(linked, { ...candidate, coordinates: [{ ...article.coordinates[0], lat: 20 }] }),
    null,
  );
  assert.equal(viWikiPage(viWikiIndex([{ ...poi, coord_pileup: true }], [item]), candidate), null);
});
test('separates the lead and rejects unrelated people, close-ups, maps, old photographs and duplicate names', () => {
  const page = {
    ...article,
    images: [
      file('Golden dragon.jpg'),
      file('Cầu Rồng.jpg'),
      file('Cầu_Rồng.jpg'),
      file('Toàn cảnh cầu Rồng 2020.jpeg'),
      file('Phó Chủ tịch thăm Cầu Rồng.jpg'),
      file('Cầu Rồng - nội thất.jpg'),
      file('Bản đồ Cầu Rồng.png'),
      file('Cầu Rồng xưa.JPG'),
      file('Cầu Rồng 1932.JPG'),
      file('Tượng phật Cầu Rồng.jpg'),
      file('Cầu Rồng.svg'),
      file('Bãi biển Mỹ Khê.jpg'),
    ],
  };
  assert.deepEqual(viWikiPage(index, page).images, [
    'File:Cầu Rồng.jpg',
    'File:Toàn cảnh cầu Rồng 2020.jpeg',
  ]);
  assert.equal(
    viWikiPage(index, {
      ...page,
      original: { source: 'https://upload.wikimedia.org/wikipedia/vi/0/01/local.jpg' },
    }).pageimage,
    undefined,
  );
  assert.equal(viWikiPage(index, { ...article, pageimage: 'Bản_đồ_Cầu_Rồng.png' }), null);
});
test('follows split article image lists, verifies Commons storage and keeps body-only candidates', async () => {
  const calls = [];
  const geo = [{ title: article.title, lat: poi.latitude, lon: poi.longitude }];
  const result = await articlePages(index, geo, async (params) => {
    calls.push(params);
    if (params.prop === 'imageinfo')
      return [
        {
          query: {
            pages: [
              shared('Cầu Rồng 1.jpg'),
              { ...shared('Cầu Rồng 2.jpg'), imagerepository: 'local' },
              {
                ...shared('Cầu Rồng 3.jpg'),
                imageinfo: [{ url: 'https://example.org/photo.jpg' }],
              },
            ],
          },
        },
      ];
    return [
      {
        query: { pages: [{ ...article, pageimage: undefined, images: [file('Cầu Rồng 1.jpg')] }] },
      },
      {
        query: {
          pages: [
            {
              pageid: 42,
              ns: 0,
              title: article.title,
              images: [file('Cầu Rồng 2.jpg'), file('Cầu Rồng 3.jpg')],
            },
          ],
        },
      },
    ];
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].pilicense, 'free');
  assert.equal(result.length, 1);
  assert.equal(result[0].pageimage, undefined);
  assert.deepEqual(result[0].images, ['File:Cầu Rồng 1.jpg']);
});
test('never queries pages based on distance alone and suppresses unauthenticated body files', async () => {
  const matches = [{ title: 'Other Place', lat: poi.latitude, lon: poi.longitude }];
  assert.deepEqual(await articlePages(index, matches, () => assert.fail('unrelated query')), []);
  const data = await articlePages(
    index,
    [{ ...matches[0], title: article.title }],
    async ({ prop }) => [
      {
        query: {
          pages:
            prop === 'imageinfo'
              ? []
              : [{ ...article, pageimage: undefined, images: [file('Cầu Rồng 1.jpg')] }],
        },
      },
    ],
  );
  assert.deepEqual(data, []);
});
