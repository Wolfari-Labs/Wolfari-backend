import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { DatabaseProvider } from '@wolfari/database';
import {
  catalogReader,
  catalogSnapshot,
  compareHits,
  distanceMeters,
  duplicatesCatalog,
  foldName,
  searchCatalog,
  type CatalogPoi,
} from './poi-catalog';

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
  sim: 1,
  distance_m: 2500,
  exact: true,
  golden_hit: true,
};
const overture = (key: string, over: Partial<CatalogPoi> = {}): CatalogPoi => ({
  ...choHan,
  wolfari_key: key,
  tier: 9,
  source_dataset: 'overture',
  confidence: 0.8,
  exact: false,
  golden_hit: false,
  sim: 0.5,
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
/** Fake DB: first query answers the active snapshot, later ones return `rows` per call. */
function fakeDb(...results: CatalogPoi[][]) {
  const query = vi.fn(async (sql: string) =>
    sql.includes('FROM poi_snapshots') ? { rows: [SNAPSHOT] } : { rows: results.shift() ?? [] },
  );
  return { query, db: { query } as unknown as DatabaseProvider };
}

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
  it('ranks golden hits first, then exact name, tier, similarity, distance, confidence', () => {
    const exactOv = overture('ov-exact', { exact: true, sim: 1 });
    const strong = overture('ov-strong', { sim: 0.9 });
    const near = overture('ov-near', { sim: 0.5, distance_m: 10 });
    const sorted = [near, strong, exactOv, choHan].sort(compareHits).map((p) => p.wolfari_key);
    expect(sorted).toEqual(['dn-cho-han', 'ov-exact', 'ov-strong', 'ov-near']);
  });
  it('returns nothing without codes or without an active snapshot', async () => {
    const none = fakeDb();
    const base = { latitude: 16.0544, longitude: 108.2022, radius: 5000, query: '' };
    expect((await searchCatalog(none.db, { ...base, codes: [] })).rows).toEqual([]);
    expect(none.query).not.toHaveBeenCalled();
    const query = vi.fn(async () => ({ rows: [] }));
    const empty = await searchCatalog({ query } as unknown as DatabaseProvider, { ...base, codes: ['cafe'] });
    expect(empty).toEqual({ snapshot: null, rows: [], truncated: false });
    expect(query).toHaveBeenCalledTimes(1);
  });
  it('filters by the active snapshot id and binds text as a parameter', async () => {
    const { query, db } = fakeDb([choHan, overture('ov-a', { sim: 0.9 }), overture('ov-b', { sim: 0.8 })]);
    const base = { latitude: 16.0544, longitude: 108.2022, radius: 5000 };
    await searchCatalog(db, { ...base, query: "  cho   han%' --", codes: ['restaurant', 'food_street'] });
    const [sql, params] = query.mock.calls[1] as unknown as [string, unknown[]];
    expect(sql).toContain('unaccent($1::text)');
    expect(sql).toContain('p.snapshot_id = $5');
    expect(params.slice(0, 6)).toEqual(["cho han%' --", ['restaurant', 'food_street'], 16.0544, 108.2022, 'snap-1', 20]);
    expect(query).toHaveBeenCalledTimes(2); // 3 good local hits: no nationwide query
  });
  it('widens text search nationwide when the 50 km box has fewer than 3 good hits', async () => {
    const far = overture('ov-hanoi', { sim: 0.8, distance_m: 600000 });
    const { query, db } = fakeDb([], [far]);
    const result = await searchCatalog(db, {
      latitude: 16.0544,
      longitude: 108.2022,
      radius: 5000,
      query: 'ho guom',
      codes: ['nature_area'],
    });
    expect(query).toHaveBeenCalledTimes(4);
    const national = (query.mock.calls[2] as unknown as [string])[0];
    expect(national).not.toContain('BETWEEN $7');
    expect(national).toContain('LIKE');
    expect((query.mock.calls[3] as unknown as [string])[0]).toContain('<% p.search_text');
    expect(result.rows.map((r) => r.wolfari_key)).toEqual(['ov-hanoi']);
  });
  it.each(['ph', 'ca'])('keeps the full legacy candidate set and rank order for %s', async (term) => {
    const rows = [choHan, overture('ov-a'), overture('ov-b')];
    const { query, db } = fakeDb(rows);
    await searchCatalog(db, {
      query: term, latitude: 21.0285, longitude: 105.8542, radius: 5000,
      codes: ['cafe', 'restaurant'], dssRegions: ['01'], limit: 8,
    });
    const [sql, params] = query.mock.calls[1] as unknown as [string, unknown[]];
    expect(params.slice(0, 6)).toEqual([term, ['cafe', 'restaurant'], 21.0285, 105.8542, 'snap-1', 8]);
    expect(params[10]).toEqual(['01']);
    const [candidates, details] = sql.split('LIMIT $6');
    expect(candidates).toContain('p.province_code = ANY($11');
    expect(candidates).toContain('p.latitude BETWEEN $7 AND $8 AND p.longitude BETWEEN $9 AND $10');
    expect(candidates).toContain('strpos(p.search_text, q.t) > 0');
    expect(candidates).toContain('word_similarity(q.t, p.search_text)');
    expect(candidates).not.toMatch(/\bsimilarity\(|\bLIMIT\b|p\.planning_facts/);
    const by = 'golden_hit DESC, exact DESC, golden_tier DESC, sim DESC, distance_m, confidence DESC, wolfari_key';
    expect(candidates).toContain('ORDER BY ' + by);
    expect(details).toContain('p.planning_facts');
    expect(details).toContain('ORDER BY b.' + by.replaceAll(', ', ', b.'));
  });
  it('nearby search binds codes, centre, radius and snapshot id', async () => {
    const { query, db } = fakeDb([]);
    await searchCatalog(db, { latitude: 16.0544, longitude: 108.2022, radius: 5000, query: '', codes: ['cafe'] });
    const nearby = query.mock.calls[1] as unknown as [string, unknown[]];
    expect(nearby[1].slice(0, 4)).toEqual([['cafe'], 16.0544, 108.2022, 5000]);
    expect(nearby[1][8]).toBe('snap-1');
  });
  it('bbox search hides coordinate pile-ups and reports truncation', async () => {
    const rows = [overture('ov-1'), overture('ov-2'), overture('ov-3')];
    const { query, db } = fakeDb(rows);
    const result = await searchCatalog(db, {
      latitude: 0,
      longitude: 0,
      radius: 5000,
      query: 'ignored',
      codes: ['cafe'],
      limit: 2,
      bbox: [108.1, 16.0, 108.3, 16.1],
    });
    const [sql, params] = query.mock.calls[1] as unknown as [string, unknown[]];
    expect(sql).toContain('NOT p.coord_pileup OR p.tier IN (1, 2, 3)');
    expect(params[8]).toBe(3);
    expect(result.rows).toHaveLength(2);
    expect(result.truncated).toBe(true);
  });

  it('filters the whole viewport by name, alias, group and province before taking 10 + 1', async () => {
    const { query, db } = fakeDb(Array.from({ length: 11 }, (_, i) => overture(String(i))));
    const result = await searchCatalog(db, {
      scope: 'viewport', query: '  cà   phê%_ ', latitude: 21, longitude: 105, radius: 5000,
      bbox: [105.8481, 21.0283, 105.8524, 21.0311], codes: ['cafe'], dssRegions: ['01'],
    });
    expect(query).toHaveBeenCalledTimes(2);
    const [sql, params] = query.mock.calls[1] as unknown as [string, unknown[]];
    expect(params).toEqual(['cà phê%_', 'snap-1', ['cafe'], 11, 21.0283, 21.0311, 105.8481, 105.8524, ['01']]);
    const beforeLimit = sql.split('LIMIT $4')[0]!;
    for (const test of ['p.discoverable', 'p.snapshot_id = $2', 'p.category = ANY($3', 'p.province_code = ANY($9',
      'p.latitude BETWEEN $5 AND $6', 'p.longitude BETWEEN $7 AND $8', 'NOT p.coord_pileup',
      'p.name_vi', 'p.name_en', 'p.aliases', 'unaccent', 'hit.name_rank IS NOT NULL']) {
      expect(beforeLimit).toContain(test);
    }
    expect(sql).not.toContain('cà phê');
    expect(sql).not.toContain('word_similarity');
    expect(result.rows).toHaveLength(10);
    expect(result.truncated).toBe(true);
  });

  it('does not rank a nationwide name search around a city or widen to fuzzy matches', async () => {
    const { query, db } = fakeDb([]);
    const result = await searchCatalog(db, {
      scope: 'nationwide', query: 'ph', latitude: 16, longitude: 108, radius: 5000,
      codes: ['tourism'], dssRegions: ['01'], limit: 8,
    });
    expect(query).toHaveBeenCalledTimes(2);
    const [sql, params] = query.mock.calls[1] as unknown as [string, unknown[]];
    expect(params).toEqual(['ph', 'snap-1', ['tourism'], 8, ['01']]);
    expect(sql).toContain('p.province_code = ANY($5');
    expect(sql).not.toMatch(/BETWEEN|asin\(|similarity\(/);
    expect(sql).toContain('strpos(p.search_text, q.t) > 0');
    expect(sql).toContain('lower(unaccent(p.name_vi)) AS vi');
    expect(sql).toContain('p.name_en IS NOT NULL OR cardinality(p.aliases) > 0');
    expect(sql).toContain('unnest(ARRAY[p.name_en::text] || p.aliases)');
    expect(result.truncated).toBe(false);
  });

  it('stops between the local and national statements when cancellation arrives', async () => {
    const abort = new AbortController();
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FROM poi_snapshots')) return { rows: [SNAPSHOT] };
      abort.abort();
      return { rows: [] };
    });
    await expect(searchCatalog({ query } as unknown as DatabaseProvider, {
      query: 'ph', latitude: 16, longitude: 108, radius: 5000, codes: ['cafe'],
    }, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(query).toHaveBeenCalledTimes(2);
  });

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
