import assert from 'node:assert/strict';
import test from 'node:test';
import { categoryMatches, rankedTitles } from './categories.mjs';

test('keeps bridge numbers when choosing between separate crossings', () => {
  const places = ['Cầu Tân Thuận', 'Cầu Tân Thuận 2'].map((name_vi, key) => ({
    name_vi,
    key,
    province_code: '79',
  }));
  const rows = [
    {
      title: 'Category:Bridges in Ho Chi Minh City',
      categories: [],
      files: ['File:Cầu Tân Thuận 2.jpg'],
    },
  ];
  assert.deepEqual(
    categoryMatches(places, [], rows).direct.map((r) => r.key),
    [1],
  );
});

const pagoda = { key: 'hn-1', name_vi: 'Chùa Bà Ngô', province_code: '01', aliases: [] };
const tree = [
  {
    title: 'Category:Pagodas in Hanoi',
    categories: ['Category:Bà Ngô Pagoda', 'Category:Another Pagoda'],
    files: ['File:Chùa Bà Ngô, Hà Nội 01.JPG', 'File:Chùa Bà Ngô Thượng.jpg'],
  },
];

test('uses the region and translates a full site name without conflating nearby names', () => {
  const { groups, direct } = categoryMatches(
    [pagoda, { ...pagoda, key: 'hcm-1', province_code: '79' }],
    [],
    tree,
  );
  assert.deepEqual(groups, [
    {
      key: 'hn-1',
      province_code: '01',
      category: 'Bà Ngô Pagoda',
      evidence: 'Category:Pagodas in Hanoi',
      titles: [],
    },
  ]);
  assert.equal(direct.length, 1);
  assert.deepEqual(direct[0].titles, ['File:Chùa Bà Ngô, Hà Nội 01.JPG']);
  assert.equal(direct[0].category, 'Pagodas in Hanoi');
});

test('checks ambiguity before excluding linked POIs, including district-qualified duplicates', () => {
  const duplicate = { ...pagoda, key: 'hn-2', name_vi: 'Chùa Bà Ngô - Thanh Trì - Hà Nội' };
  assert.deepEqual(categoryMatches([pagoda, duplicate], [{ key: 'hn-2' }], tree), {
    groups: [],
    direct: [],
  });
  assert.deepEqual(categoryMatches([pagoda], [{ key: 'hn-1' }], tree), { groups: [], direct: [] });
  assert.equal(
    categoryMatches([pagoda], [{ key: 'other', commons_category: 'Ba Ngo Pagoda' }], tree).groups
      .length,
    0,
  );
  assert.deepEqual(categoryMatches([{ ...pagoda, coord_pileup: true }], [], tree), {
    groups: [],
    direct: [],
  });
});

test('rejects unrecognised geographic parents, imprecise names and ambiguous accents', () => {
  assert.deepEqual(
    categoryMatches([pagoda], [], [{ ...tree[0], title: 'Category:Photos in Hanoi' }]),
    { groups: [], direct: [] },
  );
  assert.deepEqual(categoryMatches([{ ...pagoda, name_vi: 'Chùa' }], [], tree), {
    groups: [],
    direct: [],
  });
  assert.deepEqual(categoryMatches([{ ...pagoda, name_vi: 'Chùa Bà Ngõ' }], [], tree), {
    groups: [],
    direct: [],
  });
});

test('supports English name order and specific districts without matching a different type', () => {
  const site = { ...pagoda, key: 'hcm-dinh', province_code: '79', name_vi: 'Đình Thần Bình Đức' };
  const rows = [
    {
      title: 'Category:Communal houses in Ho Chi Minh City',
      categories: ['Category:Communal House of Bình Đức', 'Category:Bình Đức Pagoda'],
      files: [],
    },
  ];
  assert.deepEqual(
    categoryMatches([site], [], rows).groups.map((r) => r.category),
    ['Communal House of Bình Đức'],
  );
});

test('prefers views to details, wrong subjects, diagrams and unsupported files, with a bounded shortlist', () => {
  const titles = [
    'File:Tô Lịch River.jpg',
    'File:Tô Lịch Bridge - overview.jpg',
    'File:Cầu Tô Lịch.jpg',
    'File:Tô Lịch Bridge - poster.png',
    'File:Tô Lịch Bridge.svg',
    'File:Cầu Tô Lịch.jpg',
    'File:Tô Lịch Bridge, 1968.jpg',
    'File:Other bridge.jpg',
  ];
  assert.deepEqual(rankedTitles(titles, { proper: 'tô lịch', type: 'cau', english: 'bridge' }), [
    'File:Tô Lịch Bridge - overview.jpg',
    'File:Cầu Tô Lịch.jpg',
  ]);
  assert.equal(
    rankedTitles(Array.from({ length: 20 }, (_, i) => 'File:View ' + i + '.jpg')).length,
    5,
  );
});
