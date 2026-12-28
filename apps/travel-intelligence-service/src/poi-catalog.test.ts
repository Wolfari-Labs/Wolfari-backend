import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { DatabaseProvider } from '@wolfari/database';
import {
  catalogReader,
  catalogSnapshot,
  distanceMeters,
  duplicatesCatalog,
  mergeEntities,
  readCatalogPlace,
  searchCatalog,
  spreadCategories,
  BROWSE_POOL,
  type CatalogPoi,
  type CatalogQuery,
  type MovedPlace,
} from './poi-catalog';
import { foldName } from './poi-query';

const choHan: CatalogPoi = {
  poi_id: '00000000-0000-4000-8000-000000000001',
  wolfari_key: 'dn-cho-han',
  tier: 1,
  name_vi: 'Chợ Hàn',
  name_en: 'Han Market',
  aliases: ['Cho Han'],
  category: 'market',
  latitude: 16.068352,
  longitude: 108.224283,
  coord_verified: false,
  address: null,
  typical_duration_min: 60,
  activity_type: 'SHOPPING',
  dress_code_hint: null,
  attribution: '© OpenStreetMap contributors',
  province_code: '48',
  confidence: 1,
  source_dataset: null,
  source_release: null,
  fetched_at: null,
  coord_pileup: false,
  snapshot_at: new Date('2026-11-18T11:26:28Z'),
  distance_m: 2500,
};
const overture = (key: string, over: Partial<CatalogPoi> = {}): CatalogPoi => ({
  ...choHan,
  wolfari_key: key,
  tier: 9,
  source_dataset: 'overture',
  confidence: 0.8,
  ...over,
});
const geo = (name: string, latitude: number, longitude: number) => ({
  provider: 'GEOAPIFY' as const,
  provider_place_id: name,
  name,
  address: '',
  latitude,
  longitude,
  categories: [],
  fetched_at: '2026-11-18T00:00:00Z',
  attribution: 'Geoapify',
});
const SNAPSHOT = { id: 'snap-1', version: 'v', created_at: new Date(), release: null };
type Row = CatalogPoi & {
  id: string; priority: number | null; explore_status: string | null; role: string | null; relation: string | null; parent_id: string | null;
  canonical: boolean; local_hit: boolean; entity_names: string[] | null; sim: number | null;
};
const row = (key: string, name: string, over: Partial<Row> = {}): Row => ({
  ...overture(key), id: `id-${key}`, poi_id: `id-${key}`, name_vi: name, name_en: null, aliases: [], category: 'restaurant',
  explore_status: null, role: null, relation: null, parent_id: null, entity_id: null, canonical: false,
  local_hit: false, entity_names: null, sim: null, priority: null, ...over,
});
type Fake = {
  release?: string | Error;
  moved?: MovedPlace[];
  /** Answers of the candidate statements, in order. */
  pools?: (Row[] | Error)[];
  /** Records the wide page statement can return besides those of `pools`. */
  extra?: Row[];
  saved?: string[];
};
/** Answers each statement by what it reads; `candidates` keeps the ranked-list statements. */
function fakeDb({ release, moved, pools = [], extra = [], saved = [] }: Fake = {}) {
  const all = [...pools.flatMap((pool) => (pool instanceof Error ? [] : pool)), ...extra];
  const left = [...pools];
  const candidates: { sql: string; params: unknown[] }[] = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []): Promise<{ rows: unknown[] }> => {
    if (sql.includes('FROM poi_snapshots')) return { rows: [SNAPSHOT] };
    if (sql.includes('FROM poi_curation_releases')) {
      if (release instanceof Error) throw release;
      return { rows: release ? [{ id: release, moved }] : [] };
    }
    if (sql.includes('AS merged_count')) {
      const ids = params[1] as string[];
      return { rows: ids.map((id) => ({
        entity_id: id,
        canonical_key: all.find((r) => r.entity_id === id && r.canonical)?.wolfari_key ?? '',
        name_vi: all.find((r) => r.entity_id === id && r.canonical)?.entity_names?.[0] ?? '',
        merged_count: all.filter((r) => r.entity_id === id).length,
      })) };
    }
    if (sql.startsWith('SELECT entity_id FROM poi_entity_members')) return { rows: saved.map((entity_id) => ({ entity_id })) };
    if (sql.includes('p.planning_facts')) {
      const keys = params.at(-1) as string[];
      return { rows: all.filter((r) => keys.includes(r.wolfari_key)) };
    }
    candidates.push({ sql, params });
    const next = left.shift() ?? [];
    if (next instanceof Error) throw next;
    return { rows: next };
  });
  return { query, candidates, db: { query } as unknown as DatabaseProvider };
}
const nationwide = { scope: 'nationwide', radius: 5000, codes: ['restaurant', 'nature_area', 'market', 'attraction', 'cafe'] } as const;
const keys = (result: { rows: CatalogPoi[] }) => result.rows.map((r) => r.wolfari_key);

describe('well-known places in a name search', () => {
  it.each(['Huế', 'Hue', 'Huế'.normalize('NFD')])('prefers the city for %s without dropping other matches', async (query) => {
    const pool = [
      row('street', 'Phố đi bộ Nguyễn Huệ', { category: 'attraction', province_code: '79', aliases: ['Nguyen Hue'], tier: 1, priority: 5 }),
      row('citadel', 'Đại Nội Huế', { category: 'attraction', province_code: '46' }),
    ];
    const search = (cursor?: string) => searchCatalog(fakeDb({ pools: [pool] }).db, { ...nationwide, query, limit: 1, cursor });
    const first = await search();
    expect(keys(first)).toEqual(['citadel']);
    expect(keys(await search(first.next_cursor!))).toEqual(['street']);
  });
  const sight = (key: string, name: string, over: Partial<Row> = {}) => row(key, name, { category: 'temple', explore_status: 'ELIGIBLE', role: 'DESTINATION', ...over });
  it('puts the profiled place above others of the same name, and above longer names that hold the query', async () => {
    const pool = [sight('ov-village', 'Chùa Linh Ứng'), sight('ov-main', 'Chùa Linh Ứng', { priority: 5 }), sight('ov-minor', 'Chùa Linh Ứng', { priority: 2 })];
    expect(keys(await searchCatalog(fakeDb({ release: 'r1', pools: [pool] }).db, { ...nationwide, codes: ['temple'], query: 'Chùa Linh Ứng' })))
      .toEqual(['ov-main', 'ov-minor', 'ov-village']);
    const longer = [sight('ov-shop', 'Lăng Bác Nhỏ', { category: 'attraction' }), sight('ov-tomb', 'Lăng Bác, Ba Đình, Quảng trường', { category: 'historic', priority: 5 })];
    expect(keys(await searchCatalog(fakeDb({ release: 'r1', pools: [longer] }).db, { ...nationwide, codes: ['historic', 'attraction'], query: 'Lăng Bác' }))[0]).toBe('ov-tomb');
  });
  it('puts a profiled place before one that only carries its area in the name', async () => {
    const hub = (key: string, name: string, over: Partial<Row>) => row(key, name, { category: 'transport_hub', ...over });
    const pool = [hub('ov-wrong', 'Sân bay quốc tế Đà Nẵng', { province_code: '79', confidence: 0.99 }),
      hub('ov-airport', 'Da Nang International Airport', { province_code: '48', entity_id: 'e', canonical: true, explore_status: 'ELIGIBLE', priority: 1,
        entity_names: ['Da Nang International Airport', 'cang hang khong san bay da nang'] })];
    expect(keys(await searchCatalog(fakeDb({ release: 'r1', pools: [pool] }).db, { ...nationwide, codes: ['transport_hub'], query: 'Sân bay Đà Nẵng' })))
      .toEqual(['ov-airport', 'ov-wrong']);
  });
  it('shows the main record of a place when a hidden duplicate matches first', async () => {
    const copy = sight('ov-copy', 'Chùa Linh Ứng', { entity_id: 'e', relation: 'SAME', explore_status: 'EXCLUDED' });
    const main = sight('dn-main', 'Chùa Linh Ứng (Bãi Bụt Sơn Trà)', { entity_id: 'e', canonical: true, tier: 1, priority: 5, entity_names: ['Chùa Linh Ứng (Bãi Bụt Sơn Trà)', 'chua linh ung'] });
    const borrowed = sight('ov-borrowed', 'Phủ Chủ Tịch - Chùa Linh Ứng', { explore_status: 'EXCLUDED' });
    const found = await searchCatalog(fakeDb({ release: 'r1', pools: [[borrowed, copy, main]] }).db, { ...nationwide, codes: ['temple'], query: 'Chùa Linh Ứng' });
    expect(keys(found)).toEqual(['dn-main', 'ov-borrowed']);
  });
});

describe('a name typed without choosing a group', () => {
  const free: CatalogQuery = { ...nationwide, codes: ['park', 'temple'], otherCodes: ['park', 'temple', 'restaurant', 'cafe', 'accommodation'], query: '' };
  /** Categories that the statement is limited to; others only affect the order. */
  const codesOf = (call: { sql: string; params: unknown[] }) =>
    call.params[Number(/p\.snapshot_id = \$\d+\s+AND \(?p\.category = ANY\(\$(\d+)/.exec(call.sql)![1]) - 1];
  it('goes straight to the kind of place it says', async () => {
    const f = fakeDb({ pools: [[row('ov-park', 'Cà phê công viên', { category: 'park' }), row('ov-cong', 'Cộng Cà Phê', { category: 'cafe' })]] });
    expect(keys(await searchCatalog(f.db, { ...free, query: 'Cộng cà phê' }))[0]).toBe('ov-cong');
    expect(f.candidates).toHaveLength(1);
    expect(codesOf(f.candidates[0]!)).toEqual(free.otherCodes);
    const mall = fakeDb({ pools: [[row('ov-mall', 'Vincom Plaza', { category: 'shopping' })]] });
    await searchCatalog(mall.db, { ...free, query: 'Vincom Plaza' });
    expect(codesOf(mall.candidates[0]!)).toContain('shopping');
  });
  it('stays with sights when one of them is meant, and looks further otherwise', async () => {
    const pagoda = fakeDb({ pools: [[row('ov-pagoda', 'Chùa Một Cột', { category: 'temple' })]] });
    await searchCatalog(pagoda.db, { ...free, query: 'Chùa Một Cột' });
    expect(pagoda.candidates.map(codesOf)).toEqual([free.codes]);
    const chain = fakeDb({ pools: [[row('ov-park', 'Khu Highlands Xanh Cũ', { category: 'park' })], [], [row('ov-coffee', 'Highlands Coffee', { category: 'cafe' })]] });
    const found = await searchCatalog(chain.db, { ...free, query: 'Phượng Highlands' });
    expect(chain.candidates.some((call) => (codesOf(call) as string[]).includes('cafe'))).toBe(true);
    expect(found.suggestions).toEqual([]);
  });
  it('finds a sight that the catalogue files as a shop or a service, as well as a sight', async () => {
    const office = row('ov-office', 'Bưu Điện Trung Tâm Sài Gòn', { category: 'traveler_service', priority: 5, explore_status: 'ELIGIBLE', role: 'DESTINATION' });
    const f = fakeDb({ release: 'r1', pools: [[row('ov-park', 'Bưu Điện Sài Gòn Park', { category: 'park' }), office]] });
    expect(keys(await searchCatalog(f.db, { ...free, query: 'Bưu điện Sài Gòn' }))[0]).toBe('ov-office');
    expect(f.candidates[0]!.sql).toMatch(/OR \(p\.category <> ALL[\s\S]*FROM poi_planning/);
    const chosen = fakeDb({ release: 'r1', pools: [[]] });
    await searchCatalog(chosen.db, { ...free, otherCodes: undefined, query: 'Bưu điện Sài Gòn' });
    expect(chosen.candidates[0]!.sql).not.toMatch(/OR \(p\.category <> ALL/);
  });
  it('waits for a third letter before reading other groups', async () => {
    const f = fakeDb({ pools: [[row('ov-park', 'Phú Park', { category: 'park' })]] });
    await searchCatalog(f.db, { ...free, query: 'ph' });
    expect(f.candidates.map(codesOf)).toEqual([free.codes]);
  });
  it('never widens an explicit group or a map frame', async () => {
    const f = fakeDb({ pools: [[row('ov-park', 'Vườn Cộng Cà Phê', { category: 'park' })]] });
    await searchCatalog(f.db, { ...free, otherCodes: undefined, query: 'Cộng cà phê' });
    expect(f.candidates.map(codesOf)).toEqual([free.codes]);
    const frame = fakeDb({ pools: [[]] });
    await searchCatalog(frame.db, { ...free, scope: undefined, bbox: [108.1, 16.0, 108.3, 16.1] });
    expect(frame.candidates.map(codesOf)).toEqual([free.codes]);
  });
});

describe('POI catalogue helpers', () => {
  it('folds Vietnamese accents including đ', () => {
    expect(foldName('Đèo Hải Vân')).toBe('deo hai van');
    expect(foldName('  Chợ   Hàn! ')).toBe('cho han');
  });
  it('measures short distances in metres', () =>
    expect(Math.round(distanceMeters(16.0, 108.0, 16.001, 108.0))).toBe(111));
  it('treats a nearby same-name Geoapify hit as a duplicate', () => {
    expect(duplicatesCatalog(geo('Cho Han', 16.0687, 108.2245), [choHan])).toBe(true);
    expect(duplicatesCatalog(geo('Han Market', 16.0684, 108.2243), [choHan])).toBe(true);
    expect(duplicatesCatalog(geo('Chợ Hàn Đà Nẵng', 16.0684, 108.2243), [choHan])).toBe(true);
  });
  it('keeps far away or differently named Geoapify hits', () => {
    expect(duplicatesCatalog(geo('Chợ Hàn', 16.07, 108.2243), [choHan])).toBe(false);
    expect(duplicatesCatalog(geo('Cafe Mộc', 16.0684, 108.2243), [choHan])).toBe(false);
  });
  it('signs golden with snapshot time and Overture with its fetch time', () => {
    expect(catalogSnapshot(choHan)).toEqual({
      planning_facts: expect.objectContaining({ canonical_key: 'dn-cho-han',
        duration_minutes: expect.objectContaining({value:60,status:'SOURCE_SUPPORTED'}),
        hours: expect.objectContaining({value:null,status:'UNKNOWN'}) }),
      provider: 'WOLFARI',
      provider_place_id: 'dn-cho-han',
      name: 'Chợ Hàn',
      address: '',
      latitude: 16.068352,
      longitude: 108.224283,
      categories: ['market'],
      fetched_at: '2026-11-18T11:26:28.000Z',
      attribution: '© OpenStreetMap contributors',
    });
    const fetched = new Date('2026-11-18T14:30:00Z');
    expect(catalogSnapshot(overture('ov-1', { fetched_at: fetched })).fetched_at).toBe(
      '2026-11-18T14:30:00.000Z',
    );
  });
  it('returns nothing without codes or without an active snapshot', async () => {
    const none = fakeDb();
    const base = { latitude: 16.0544, longitude: 108.2022, radius: 5000, query: '' };
    expect((await searchCatalog(none.db, { ...base, codes: [] })).rows).toEqual([]);
    expect(none.query).not.toHaveBeenCalled();
    const query = vi.fn(async () => ({ rows: [] }));
    const empty = await searchCatalog({ query } as unknown as DatabaseProvider, { ...base, codes: ['cafe'] });
    expect(empty).toMatchObject({ snapshot: null, rows: [], truncated: false, next_cursor: null });
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe('name search', () => {
  it('binds words, snapshot, group and province before the short list is cut', async () => {
    const { db, candidates } = fakeDb({ pools: [[row('a', 'Hồ Gươm')]] });
    await searchCatalog(db, { ...nationwide, query: "  Hồ - Gươm%' --", dssRegions: ['01'] });
    const [{ sql, params }] = candidates as [{ sql: string; params: unknown[] }];
    expect(sql).not.toContain('Gươm');
    expect(params).toEqual(expect.arrayContaining(['ho guom', 'snap-1', [...nationwide.codes], ['01']]));
    expect(params.filter((p) => typeof p === 'string' && /^\(\^\|.*(ho|guom)/.test(p))).toHaveLength(2);
    const beforeLimit = sql.split('LIMIT 200')[0]!;
    for (const test of ['p.discoverable', 'p.snapshot_id = $', 'p.category = ANY($', 'p.province_code = ANY($', 'p.search_text ~ $'])
      expect(beforeLimit).toContain(test);
    expect(sql).not.toMatch(/BETWEEN|asin\(|p\.planning_facts/);
  });
  it('puts the place itself before businesses that carry or mention its name', async () => {
    const { db } = fakeDb({ pools: [[
      row('mention', 'Nhà hàng Hồ Tây View', { confidence: 0.99 }),
      row('shop', 'Bánh Tôm Hồ Tây', { confidence: 0.99, tier: 3 }),
      row('same-name', 'Hồ Tây', { confidence: 0.95 }),
      row('lake', 'Hồ Tây', { category: 'nature_area', confidence: 0.4 }),
    ]] });
    expect(keys(await searchCatalog(db, { ...nationwide, query: 'ho tay' })).slice(0, 2)).toEqual(['lake', 'same-name']);
  });
  it('finds a name whatever its punctuation, and reads the area at the end as a place filter', async () => {
    const target = row('ben-thanh', 'Chợ Bến Thành', { category: 'market', province_code: '79' });
    const other = row('other', 'Chợ Bến Thành', { category: 'market', province_code: '01' });
    for (const query of ['Chợ Bến Thành', 'cho ben-thanh', 'CHỢ  BẾN.THÀNH, Quận 1', 'chợ bến thành - TP.HCM']) {
      const { db, candidates } = fakeDb({ pools: [[other, target]] });
      const result = await searchCatalog(db, { ...nationwide, query });
      expect(result.rows.map((r) => r.name_vi), query).toContain('Chợ Bến Thành');
      if (/Quận|HCM/.test(query)) {
        expect(result.rows[0]!.wolfari_key).toBe('ben-thanh');
        expect(candidates[0]!.params).toContainEqual(['79']);
      }
    }
  });
  it('keeps a real name that contains a place name whole', async () => {
    const { db } = fakeDb({ pools: [[
      row('hotel', 'Bảo tàng Cổ Vật', { category: 'attraction', province_code: '48' }),
      row('museum', 'Bảo tàng Đà Nẵng', { category: 'attraction', province_code: '48' }),
    ]] });
    expect(keys(await searchCatalog(db, { ...nationwide, query: 'Bảo tàng Đà Nẵng' }))[0]).toBe('museum');
  });
  it('widens beyond a known point only when the place itself is not there, and says so', async () => {
    const lake = row('lake', 'Hồ Tây', { category: 'nature_area', distance_m: 600000 });
    const shops = [1, 2, 3].map((n) => row(`shop-${n}`, `Bánh Tôm Hồ Tây ${n}`, { distance_m: n * 1000 }));
    const near = { latitude: 16.0544, longitude: 108.2022, radius: 5000, codes: nationwide.codes, query: 'hồ tây' };
    const far = fakeDb({ pools: [shops, [lake]] });
    const widened = await searchCatalog(far.db, near);
    expect(far.candidates).toHaveLength(2);
    expect(far.candidates[0]!.sql).toContain('BETWEEN');
    expect(far.candidates[1]!.sql).not.toContain('BETWEEN');
    expect(widened.rows[0]!.wolfari_key).toBe('lake');
    expect(widened.area).toEqual({ kind: 'AROUND', latitude: 16.0544, longitude: 108.2022, radius_m: 50000, widened: true });

    const local = fakeDb({ pools: [[{ ...lake, distance_m: 900 }, ...shops]] });
    expect((await searchCatalog(local.db, near)).area).toMatchObject({ widened: false });
    expect(local.candidates).toHaveLength(1);

    // Same name, but only guesthouses: the resort itself is in another province.
    const guesthouses = [1, 2].map((n) => row(`stay-${n}`, 'Bà Nà Hills', { category: 'accommodation', distance_m: n * 1000 }));
    const cable = row('cable', 'Cáp treo Bà Nà Hills Travel', { distance_m: 3000 });
    const resort = row('resort', 'Sun World Bà Nà Hills', { category: 'nature_area', tier: 1, distance_m: 600000 });
    const borrowed = fakeDb({ pools: [[...guesthouses, cable], [resort]] });
    const found = await searchCatalog(borrowed.db, { ...near, codes: [...near.codes, 'accommodation'], query: 'Bà Nà Hills' });
    expect(found.area).toMatchObject({ widened: true });
    expect(found.rows[0]!.wolfari_key).toBe('resort');

    const noodles = [1, 2, 3].map((n) => row(`pho-${n}`, 'Phở', { distance_m: n * 1000 }));
    const nearby = fakeDb({ pools: [noodles] });
    expect((await searchCatalog(nearby.db, { ...near, query: 'phở' })).area).toMatchObject({ widened: false });
  });
  it('uses no centre nationwide and falls back to parts of words, never to similar spelling', async () => {
    const { db, candidates } = fakeDb();
    const result = await searchCatalog(db, { ...nationwide, codes: ['cafe'], query: 'xyzt' });
    expect(result).toMatchObject({ rows: [], truncated: false, area: { kind: 'NATIONWIDE', widened: false } });
    expect(result.area).not.toHaveProperty('latitude');
    expect(candidates[1]!.sql).toContain('LIKE');
    // The two later statements only look for suggestions.
    expect(candidates.slice(0, 2).every(({ sql }) => !sql.includes('<%'))).toBe(true);
  });
  it('explains an empty answer without changing the search', async () => {
    const elsewhere = [row('ov-hn', 'Hồ Gươm', { category: 'nature_area', province_code: '01' })];
    const area = fakeDb({ pools: [[], [], elsewhere] });
    const other = await searchCatalog(area.db, { ...nationwide, codes: ['nature_area'], query: 'Hồ Gươm', dssRegions: ['48'] });
    expect(other.rows).toEqual([]);
    expect(other.suggestions).toEqual([{ reason: 'OTHER_AREA', province_code: '01', count: 1 }]);

    const group = fakeDb({ pools: [[], [], elsewhere] });
    expect((await searchCatalog(group.db, { ...nationwide, codes: ['cafe'], query: 'Hồ Gươm' })).suggestions)
      .toEqual([{ reason: 'OTHER_GROUP', category_group: 'tourism', count: 1 }]);

    const spelling = fakeDb({ pools: [[], [], [], [
      row('long', 'Trung Tâm Thông Tin Văn Hóa Hồ Gươm', { sim: 0.8 }), row('short', 'Hồ Gươm', { sim: 0.8 }),
    ]] });
    expect((await searchCatalog(spelling.db, { ...nationwide, codes: ['cafe'], query: 'ho guomm' })).suggestions[0])
      .toEqual({ reason: 'SIMILAR_NAME', name: 'Hồ Gươm', count: 1 });
  });
  it('runs no candidate statement for a query without letters or digits', async () => {
    const { db, candidates } = fakeDb();
    expect(await searchCatalog(db, { ...nationwide, query: '%_' })).toMatchObject({ rows: [], suggestions: [] });
    expect(candidates).toEqual([]);
  });
  it('searches a wide frame by name', async () => {
    const { db, candidates } = fakeDb({ pools: [[row('a', 'Hồ Gươm', { category: 'nature_area' })]] });
    const result = await searchCatalog(db, { ...nationwide, scope: 'viewport', query: 'ho guom', bbox: [102, 8, 110, 24] });
    expect(candidates[0]!.params).toEqual(expect.arrayContaining([102, 8, 110, 24]));
    expect(result.area).toEqual({ kind: 'FRAME', widened: false });
    expect(keys(result)).toEqual(['a']);
  });
  it('stops between the local and national statements when cancellation arrives', async () => {
    const abort = new AbortController();
    const { db, candidates } = fakeDb();
    const query = vi.fn(async (sql: string, params?: unknown[]) => {
      const result = await db.query(sql, params);
      if (candidates.length) abort.abort();
      return result;
    });
    await expect(searchCatalog({ query } as unknown as DatabaseProvider, {
      query: 'ph', latitude: 16, longitude: 108, radius: 5000, codes: ['cafe'],
    }, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(candidates).toHaveLength(1);
  });
});

describe('browsing', () => {
  const frame: CatalogQuery = { query: '', radius: 5000, codes: ['cafe'], bbox: [108.1, 16.0, 108.3, 16.1] };
  it('binds codes, centre, radius and snapshot around a point', async () => {
    const { db, candidates } = fakeDb();
    await searchCatalog(db, { latitude: 16.0544, longitude: 108.2022, radius: 5000, query: '', codes: ['cafe'] });
    expect(candidates[0]!.params).toEqual(expect.arrayContaining([['cafe'], 16.0544, 108.2022, 5000, 'snap-1']));
  });
  it('hides coordinate pile-ups, ignores text without a scope and reports truncation', async () => {
    const { db, candidates } = fakeDb({ pools: [['1', '2', '3'].map((n) => row(n, `Quán ${n}`))] });
    const result = await searchCatalog(db, { ...frame, query: 'ignored', limit: 2 });
    expect(candidates[0]!.sql).toContain('NOT p.coord_pileup OR p.tier IN (1, 2, 3)');
    expect(candidates[0]!.sql).toContain(`LIMIT ${BROWSE_POOL + 1}`);
    expect(JSON.stringify(candidates[0]!.params)).not.toContain('ignored');
    expect(result.rows).toHaveLength(2);
    expect(result.truncated).toBe(true);
    expect(result.next_cursor).toEqual(expect.any(String));
  });
  it('finds the eleventh place when the first ten are already saved', async () => {
    const pool = Array.from({ length: 11 }, (_, i) => row(`p${i}`, `Quán ${i}`));
    const { db } = fakeDb({ pools: [pool, pool] });
    const input = { ...frame, scope: 'viewport' as const };
    const first = await searchCatalog(db, input);
    expect(first.rows).toHaveLength(10);
    const rest = await searchCatalog(db, { ...input, exclude: keys(first) });
    expect(keys(rest)).toEqual(['p10']);
    expect(rest).toMatchObject({ truncated: false, next_cursor: null });
  });
  it('continues after a page without repeats, also when a place was saved in between', async () => {
    const pool = Array.from({ length: 25 }, (_, i) => row(`p${String(i).padStart(2, '0')}`, `Quán ${i}`));
    const { db } = fakeDb({ pools: [pool, pool, pool] });
    const input = { ...frame, limit: 10 };
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 3; page++) {
      const result = await searchCatalog(db, { ...input, cursor, ...(seen.length ? { exclude: seen.slice(0, 1) } : {}) });
      seen.push(...keys(result));
      cursor = result.next_cursor ?? undefined;
    }
    expect(seen).toEqual(pool.map((r) => r.wolfari_key));
    expect(cursor).toBeUndefined();
  });
  it('rejects a cursor from another list or a malformed one', async () => {
    const pool = ['1', '2', '3'].map((n) => row(n, `Quán ${n}`));
    const { db } = fakeDb({ pools: [pool, pool] });
    const { next_cursor } = await searchCatalog(db, { ...frame, limit: 1 });
    await expect(searchCatalog(db, { ...frame, limit: 1, codes: ['bar'], cursor: next_cursor! })).rejects.toThrow('PLACES_CURSOR_STALE');
    await expect(searchCatalog(db, { ...frame, cursor: 'abc' })).rejects.toThrow('VALIDATION_FAILED');
  });
  it('shows at most three of a kind in a row of ten while others are available', () => {
    const cards = [...Array.from({ length: 8 }, (_, i) => row(`c${i}`, 'x', { category: 'cafe' })),
      ...Array.from({ length: 8 }, (_, i) => row(`t${i}`, 'x', { category: ['museum', 'temple', 'park'][i % 3]! }))]
      .map((r) => ({ row: r, keys: [r.wolfari_key] }));
    const top = spreadCategories(cards as never[]).slice(0, 10).map(({ row: r }) => (r as unknown as Row).category);
    expect(top.filter((c) => c === 'cafe')).toHaveLength(3);
    expect(spreadCategories(cards as never[])).toHaveLength(cards.length);
    const golden = cards.map((c) => ({ ...c, row: { ...c.row, tier: 1 } }));
    expect(spreadCategories(golden as never[])).toEqual(golden);
  });
});

describe('active curation release', () => {
  const same = { relation: 'SAME', entity_id: 'e-guom', explore_status: 'ELIGIBLE' } as const;
  const lake = row('ov-lake', 'Hồ Hoàn Kiếm', { ...same, category: 'nature_area', canonical: true, relation: null, entity_names: ['Hồ Hoàn Kiếm', 'ho guom'] });
  const copy = row('ov-copy', 'Hoan Kiem Lake', { ...same, category: 'nature_area', entity_names: ['Hồ Hoàn Kiếm', 'ho guom'] });
  it('filters and orders a browsed frame by the decisions', async () => {
    const { db, candidates } = fakeDb({ release: 'r1' });
    await searchCatalog(db, { query: '', radius: 5000, codes: ['cafe'], bbox: [108.1, 16.0, 108.3, 16.1] });
    const { sql, params } = candidates[0]!;
    expect(params).toContain('r1');
    expect(sql).toContain("c.explore_status IS DISTINCT FROM 'EXCLUDED'");
    expect(sql).toContain("m.relation IS DISTINCT FROM 'ACCESS_POINT'");
    expect(sql).toMatch(/ORDER BY \(c\.explore_status IS NOT DISTINCT FROM 'REVIEW'\), p\.tier, \(c\.explore_status IS DISTINCT FROM 'ELIGIBLE'\)/);
  });
  it('finds an entity by a name only curation knows and shows one card for its records', async () => {
    const { db, candidates } = fakeDb({ release: 'r1', pools: [[copy, row('shop', 'Hồ Gươm Xanh'), lake]] });
    const result = await searchCatalog(db, { ...nationwide, query: 'Hồ Gươm' });
    expect(candidates[0]!.sql).toContain('FROM poi_entities');
    expect(keys(result)).toEqual(['ov-lake', 'shop']);
    expect(result.rows[0]).toMatchObject({ entity_id: 'e-guom', merged_count: 2 });
    expect(result.release).toBe('r1');
  });
  it('shows and signs the reviewed name of an entity, keeping the source name as another label', async () => {
    const west = row('ov-west', 'West Lake', { entity_id: 'e-tay', canonical: true, category: 'nature_area', entity_names: ['Hồ Tây', 'ho tay'] });
    const [poi] = (await searchCatalog(fakeDb({ release: 'r1', pools: [[west]] }).db, { ...nationwide, query: 'Hồ Tây' })).rows;
    expect(poi).toMatchObject({ name_vi: 'Hồ Tây', aliases: ['West Lake'] });
    expect(catalogSnapshot(poi!).name).toBe('Hồ Tây');
  });
  it('merges before the limit and leaves out the whole entity of a saved copy', async () => {
    const pool = [lake, copy, row('b', 'Quán B'), row('c', 'Quán C')];
    const frame: CatalogQuery = { scope: 'viewport', query: '', radius: 5000, codes: nationwide.codes, bbox: [105.8, 21, 105.9, 21.1] };
    const page = await searchCatalog(fakeDb({ release: 'r1', pools: [pool] }).db, { ...frame, limit: 3 });
    expect(keys(page)).toEqual(['ov-lake', 'b', 'c']);
    const saved = fakeDb({ release: 'r1', pools: [pool], saved: ['e-guom'] });
    expect(keys(await searchCatalog(saved.db, { ...frame, exclude: ['ov-copy'] }))).toEqual(['b', 'c']);
  });
  it('keeps a nearby record when the main record of its entity lies outside the radius', async () => {
    const around = { latitude: 21.03, longitude: 105.85, radius: 1000, query: '', codes: nationwide.codes };
    const near = { ...copy, latitude: 21.03, longitude: 105.85 };
    const run = async (latitude: number) =>
      keys(await searchCatalog(
        fakeDb({ release: 'r1', pools: [[near]], extra: [{ ...lake, latitude, longitude: 105.85 }] }).db, around));
    expect(await run(21.2)).toEqual(['ov-copy']);
    expect(await run(21.031)).toEqual(['ov-lake']);
  });
  it('still finds an excluded record by name, below the real place', async () => {
    const { db } = fakeDb({ release: 'r1', pools: [[
      row('fake', 'Văn Miếu', { category: 'attraction', explore_status: 'EXCLUDED', role: 'SERVICE', tier: 3 }),
      row('real', 'Văn Miếu', { category: 'attraction', explore_status: 'ELIGIBLE', confidence: 0.3 }),
    ]] });
    const result = await searchCatalog(db, { ...nationwide, query: 'văn miếu' });
    expect(keys(result)).toEqual(['real', 'fake']);
    expect(result.rows[1]).toMatchObject({ curation_role: 'SERVICE' });
  });
  it('shows a left-out pagoda only when it is asked for', async () => {
    const pool = [
      row('pagoda', 'Chùa Bình An', { category: 'temple', explore_status: 'EXCLUDED' }),
      row('misfiled', 'Nhà thờ Bình An', { explore_status: 'EXCLUDED' }),
      row('known', 'Chùa Bình An Lớn', { category: 'temple', explore_status: 'ELIGIBLE' }),
      row('a', 'Quán Bình An'), row('b', 'Bình An Quán'),
    ];
    const find = async (query: string, rows = pool) => keys(await searchCatalog(fakeDb({ release: 'r1', pools: [rows] }).db, { ...nationwide, query }));
    expect((await find('Bình An')).sort()).toEqual(['a', 'b', 'known']);
    expect(await find('chùa Bình An')).toContain('pagoda');
    expect(await find('binh an pagoda', [row('en', 'Chùa Bình An', { category: 'temple', explore_status: 'EXCLUDED', name_en: 'Binh An Pagoda' })])).toEqual(['en']);
    // Too few other answers: still found, after them.
    expect(await find('Bình An', pool.slice(0, 4))).toEqual(['known', 'a', 'misfiled', 'pagoda']);
    expect(await find('Bình An', [...pool, row('exact', 'Bình An', { category: 'temple', explore_status: 'EXCLUDED' })])).toContain('exact');
  });
  it('keeps components after their parent', () => {
    const rows = [row('part', 'Tháp Rùa', { parent_id: 'e-guom', relation: 'COMPONENT' }), row('x', 'X'), lake];
    expect(mergeEntities(rows as never[]).map(({ row: r }) => (r as unknown as Row).wolfari_key)).toEqual(['x', 'ov-lake', 'part']);
  });
  it('works as before when the release cannot be read', async () => {
    const pool = [row('a', 'Hồ Gươm', { category: 'nature_area' })];
    const missing = fakeDb({ release: Object.assign(Error('relation does not exist'), { code: '42P01' }), pools: [pool] });
    expect(await searchCatalog(missing.db, { ...nationwide, query: 'ho guom' })).toMatchObject({ release: null, rows: [{ wolfari_key: 'a' }] });
    const broken = fakeDb({ release: 'r1', pools: [Error('poi_curation is gone'), pool] });
    const result = await searchCatalog(broken.db, { ...nationwide, query: 'ho guom' });
    expect(result).toMatchObject({ release: null, rows: [{ wolfari_key: 'a' }] });
    expect(broken.candidates[1]!.sql).not.toContain('poi_curation');
  });
  it('reads one place by key as that record, not as its entity', async () => {
    const { db } = fakeDb({ release: 'r1', pools: [[copy]], extra: [lake] });
    const { poi, release } = await readCatalogPlace(db, 'ov-copy');
    expect(poi).toMatchObject({ wolfari_key: 'ov-copy', entity_id: 'e-guom', merged_count: 2 });
    expect(release).toBe('r1');
    expect((await readCatalogPlace(fakeDb().db, 'ov-gone')).poi).toBeNull();
  });
});

describe('catalogue connection', () => {
  it('discards only the busy connection on abort and releases a finished one normally', async () => {
    const abort = new AbortController();
    const release = vi.fn();
    const query = vi.fn().mockResolvedValueOnce({ rows: [] }).mockImplementationOnce(async () => {
      abort.abort();
      throw Error('cancelled statement');
    });
    const client = Object.assign(new EventEmitter(), { release, query });
    const db = { pool: { connect: async () => client } };
    const reader = catalogReader(db as unknown as DatabaseProvider, abort.signal);
    await reader.query('first');
    await expect(reader.query('second')).rejects.toThrow('cancelled statement');
    expect(release.mock.calls).toEqual([[], [true]]);
    await expect(reader.query('third')).rejects.toMatchObject({ name: 'AbortError' });
    expect(query).toHaveBeenCalledTimes(2);
    expect(client.listenerCount('error')).toBe(0);
  });
  it('does not start SQL if cancellation arrived while waiting for the pool', async () => {
    const abort = new AbortController();
    const client = Object.assign(new EventEmitter(), { release: vi.fn(), query: vi.fn() });
    const db = { pool: { connect: async () => {
      abort.abort();
      return client;
    } } };
    const reader = catalogReader(db as unknown as DatabaseProvider, abort.signal);
    await expect(reader.query('never submitted')).rejects.toMatchObject({ name: 'AbortError' });
    expect(client.query).not.toHaveBeenCalled();
    expect(client.release.mock.calls).toEqual([[]]);
  });
  it('handles socket errors and discards a failed lease exactly once', async () => {
    const client = Object.assign(new EventEmitter(), { release: vi.fn(), query: vi.fn() });
    client.query.mockImplementationOnce(async () => {
      const error = Error('connection terminated');
      client.emit('error', error);
      throw error;
    });
    const db = { pool: { connect: async () => client } };
    const reader = catalogReader(db as unknown as DatabaseProvider, new AbortController().signal);
    await expect(reader.query('failed')).rejects.toThrow('connection terminated');
    expect(client.release.mock.calls).toEqual([[true]]);
    expect(client.listenerCount('error')).toBe(0);
  });
  it.each([false, true])('keeps the fuzzy threshold transaction local (cancel %s)', async (cancel) => {
    const abort = new AbortController();
    const query = vi.fn(async (sql: string) => {
      if (cancel && sql === 'SELECT fuzzy') abort.abort();
      return { rows: [] };
    });
    const client = Object.assign(new EventEmitter(), { release: vi.fn(), query });
    const db = { pool: { connect: async () => client } };
    const reader = catalogReader(db as unknown as DatabaseProvider, abort.signal);
    const run = reader.withTransaction!(async (lease) => {
      await lease.query('SET LOCAL pg_trgm.word_similarity_threshold = 0.7');
      await lease.query('SELECT fuzzy');
    });
    if (cancel) await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    else await expect(run).resolves.toBeUndefined();
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      'BEGIN READ ONLY', 'SET LOCAL pg_trgm.word_similarity_threshold = 0.7', 'SELECT fuzzy',
      ...(cancel ? [] : ['COMMIT']),
    ]);
    expect(client.release.mock.calls).toEqual(cancel ? [[true]] : [[]]);
    expect(client.listenerCount('error')).toBe(0);
  });
});

describe('places whose source pin is wrong', () => {
  const wrong = row('hill', 'Đồi Tức Dụp', { category: 'attraction', latitude: 10.456, longitude: 106.37, province_code: '82', coord_pileup: true, address: 'cũ' });
  const other = { wolfari_key: 'lake', latitude: 11.869, longitude: 108.951, province_code: '56', address: 'Bác Ái' };
  const moved = [{ wolfari_key: 'hill', latitude: 10.37561, longitude: 104.9567, province_code: '91', address: 'Tri Tôn, An Giang' }, other];
  const bbox = [104.9, 10.3, 105, 10.4] as const;
  it('lists the record in the frame of its corrected place and signs that place', async () => {
    const f = fakeDb({ release: 'r1', moved, pools: [[wrong]] });
    const found = await searchCatalog(f.db, { query: '', bbox, radius: 5000, codes: ['attraction'] });
    const { sql, params } = f.candidates[0]!;
    expect(sql).toContain('coalesce(moved.latitude, p.latitude::float8)');
    expect(sql).toMatch(/p\.latitude BETWEEN .* OR p\.wolfari_key = ANY\(\$\d+::text\[\]\)\) AND p\.wolfari_key <> ALL/s);
    expect(params).toContainEqual(['hill']);
    expect(params).toContainEqual(['lake']);
    expect(found.rows[0]).toMatchObject({ latitude: 10.37561, longitude: 104.9567, province_code: '91', address: 'Tri Tôn, An Giang', coord_pileup: false });
    expect(catalogSnapshot(found.rows[0]!)).toMatchObject({ latitude: 10.37561, longitude: 104.9567,
      planning_facts: { coordinates: { value: { latitude: 10.37561, longitude: 104.9567, quality: 'PROVIDER_REPORTED' } } } });
  });
  it('reads the corrected place by key', async () => {
    const f = fakeDb({ release: 'r1', moved, pools: [[wrong]] });
    expect((await readCatalogPlace(f.db, 'hill')).poi).toMatchObject({ latitude: 10.37561, province_code: '91' });
  });
  it('leaves statements unchanged for a release without corrections', async () => {
    const f = fakeDb({ release: 'r1', pools: [[wrong]] });
    await searchCatalog(f.db, { query: '', bbox, radius: 5000, codes: ['attraction'] });
    expect(f.candidates[0]!.sql).not.toContain('moved');
  });
});
