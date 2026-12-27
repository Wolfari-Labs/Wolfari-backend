import { afterEach, describe, it, expect, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import { readPlaceSelection } from '@wolfari/common';
import { TravelV1 } from '@wolfari/contracts/grpc';
import { PlacesService, geoapifyPlaces, normalizePlaceSearch } from './places.service';
const request = {
  actor_user_id: '10000000-0000-4000-8000-000000000001',
  trip_id: '10000000-0000-4000-8000-000000000002',
  query: '',
  coordinates: { latitude: 16.0544, longitude: 108.2022 },
  radius_m: 5000,
};
const item = {
  place_id: 'a'.repeat(600),
  name: 'Hoi An',
  lat: 16.0544,
  lon: 108.2022,
  categories: ['tourism'],
};
afterEach(() => vi.unstubAllGlobals());
describe('Geoapify adapter', () => {
  it('preserves longitude/latitude and long provider IDs without invented metadata', () => {
    const p = geoapifyPlaces({ features: [{ properties: item }] }, '2026-11-12T00:00:00Z')[0];
    expect(p).toMatchObject({
      latitude: 16.0544,
      longitude: 108.2022,
      provider_place_id: item.place_id,
    });
    expect(p).not.toHaveProperty('rating');
  });
  it.each([
    { radius_m: 20001 },
    { radius_m: 1 },
    { radius_m: 1.5 },
    { coordinates: { latitude: 108, longitude: 16 } },
    { category: 'unknown' },
    { geocode: true, query: '' },
  ])('rejects invalid search %j', (patch) =>
    expect(() => normalizePlaceSearch({ ...request, ...patch })).toThrow(),
  );
  it('allows centers outside demo area', () =>
    expect(
      normalizePlaceSearch({ ...request, coordinates: { latitude: 48, longitude: 2 } }).longitude,
    ).toBe(2));
  it('filters malformed coordinates', () =>
    expect(geoapifyPlaces({ results: [{ ...item, lat: NaN }] }, 'now')).toEqual([]));
  it('coalesces identical requests, persists cache and uses lon,lat filter', async () => {
    const db = {
      query: vi.fn(async (sql: string) =>
        sql.startsWith('SELECT') ? { rows: [] } : { rows: [], rowCount: 1 },
      ),
    };
    const fetcher = vi.fn(
      async () => new Response(JSON.stringify({ features: [{ properties: item }] })),
    );
    vi.stubGlobal('fetch', fetcher);
    const svc = new PlacesService(
      db as unknown as DatabaseProvider,
      new ConfigService({
        GEOAPIFY_API_KEY: 'unit-private',
        PLACE_SELECTION_SECRET: 's'.repeat(64),
      }),
    );
    const [a, b] = await Promise.all([svc.search(request), svc.search(request)]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(a.data).toHaveLength(1);
    expect(b.data).toHaveLength(1);
    expect(String((fetcher.mock.calls as unknown[][])[0]![0])).toContain(
      'circle%3A108.2022%2C16.0544%2C5000',
    );
  });
  it.each([401, 429, 500])('labels upstream error %s without invented places', async (status) => {
    const db = { query: vi.fn(async () => ({ rows: [], rowCount: 1 })) };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status })),
    );
    const svc = new PlacesService(
      db as unknown as DatabaseProvider,
      new ConfigService({
        GEOAPIFY_API_KEY: 'unit-private',
        PLACE_SELECTION_SECRET: 's'.repeat(64),
      }),
    );
    const result = await svc.search(request);
    expect(result.data).toEqual([]);
    expect(result.meta?.warnings).toHaveLength(1);
  });
  it.each([false, true])('keeps a shared provider request alive only while someone waits (cancel both %s)', async (both) => {
    const db = { query: vi.fn(async () => ({ rows: [], rowCount: 1 })) };
    const svc = new PlacesService(db as unknown as DatabaseProvider, new ConfigService({
      GEOAPIFY_API_KEY: 'unit-private', PLACE_SELECTION_SECRET: 's'.repeat(64),
    }));
    let resolveFetch!: (value: Response) => void;
    let providerSignal!: AbortSignal;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const fetcher = vi.fn((_url: URL, options: { signal: AbortSignal }) =>
      new Promise<Response>((resolve, reject) => {
        resolveFetch = resolve;
        providerSignal = options.signal;
        providerSignal.addEventListener('abort', () => reject(providerSignal.reason), { once: true });
        markStarted();
      }),
    );
    vi.stubGlobal('fetch', fetcher);
    const first = new AbortController(), second = new AbortController();
    const input = { ...request, query: 'Hội An', geocode: true };
    const one = svc.search(input, first.signal);
    const two = svc.search(input, second.signal);
    await started;
    first.abort();
    await expect(one).rejects.toMatchObject({ name: 'AbortError' });
    expect(providerSignal.aborted).toBe(false);
    if (both) {
      second.abort();
      await expect(two).rejects.toMatchObject({ name: 'AbortError' });
      expect(providerSignal.aborted).toBe(true);
    } else {
      resolveFetch(new Response(JSON.stringify({ features: [{ properties: item }] })));
      expect((await two).data).toHaveLength(1);
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('MAP-POI catalogue merge', () => {
  const secret = 's'.repeat(64);
  const poi = (key: string, extra: Record<string, unknown> = {}) => ({
    id: key,
    wolfari_key: key,
    tier: 1,
    name_vi: key,
    name_en: null,
    aliases: [],
    category: 'market',
    latitude: 16.068352,
    longitude: 108.224283,
    coord_verified: false,
    address: null,
    typical_duration_min: 60,
    activity_type: 'SHOPPING',
    dress_code_hint: null,
    attribution: '© OpenStreetMap contributors',
    snapshot_at: new Date('2026-11-18T11:26:28Z'),
    sim: null,
    distance_m: 100,
    ...extra,
  });
  const service = (catalog: unknown[] | Error, fetcher: () => Promise<Response>) => {
    const db = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM poi_snapshots WHERE is_active'))
          return {
            rows: [{ id: 'snap', version: 'golden-test', created_at: new Date('2026-11-18T11:26:28Z'), release: null }],
          };
        if (sql.includes('FROM pois')) {
          if (catalog instanceof Error) throw catalog;
          return { rows: catalog };
        }
        return sql.trimStart().startsWith('SELECT') ? { rows: [] } : { rows: [], rowCount: 1 };
      }),
    };
    vi.stubGlobal('fetch', vi.fn(fetcher));
    return new PlacesService(
      db as unknown as DatabaseProvider,
      new ConfigService({ GEOAPIFY_API_KEY: 'unit-private', PLACE_SELECTION_SECRET: secret }),
    );
  };
  const geoapify = (name: string, lat: number, lon: number) =>
    new Response(
      JSON.stringify({ features: [{ properties: { place_id: `g-${name}`, name, lat, lon } }] }),
    );

  it('returns curated results first with MAP-POI fields; 3 good hits skip Geoapify', async () => {
    const svc = service(
      [
        poi('dn-cho-han', { name_vi: 'Chợ Hàn' }),
        poi('dn-cho-han-2', { name_vi: 'Chợ Hàn 2' }),
        poi('dn-cho-han-3', { name_vi: 'Khu ăn uống Chợ Hàn' }),
      ],
      async () => geoapify('x', 16, 108),
    );
    const result = await svc.search({ ...request, query: 'cho han' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(result.meta).toMatchObject({ provider: 'WOLFARI', warnings: [], stale: false });
    expect(result.data![0]).toMatchObject({
      id: 'dn-cho-han',
      name: 'Chợ Hàn',
      provider: 'WOLFARI',
      category: 'market',
      category_label: 'Chợ',
      tier: 1,
      coord_verified: false,
      typical_duration_min: 60,
      activity_type: 'SHOPPING',
      dress_code_hint: '',
      categories: ['market'],
      attribution: '© OpenStreetMap contributors',
    });
    const token = readPlaceSelection(
      result.data![0]!.selection_token!,
      secret,
      request.actor_user_id,
      request.trip_id,
    );
    expect(token.place).toMatchObject({ provider: 'WOLFARI', provider_place_id: 'dn-cho-han' });
  });
  it('appends de-duplicated Geoapify results when fewer than 3 good catalogue hits', async () => {
    const svc = service(
      [poi('dn-cho-han', { name_vi: 'Chợ Hàn' })],
      async () =>
        new Response(
          JSON.stringify({
            features: [
              { properties: { place_id: 'dup', name: 'Cho Han', lat: 16.0684, lon: 108.2243 } },
              { properties: { place_id: 'new', name: 'Han Coffee', lat: 16.07, lon: 108.23 } },
            ],
          }),
        ),
    );
    const result = await svc.search({ ...request, query: 'cho han' });
    expect(result.data!.map((p) => [p.id, p.provider, p.tier])).toEqual([
      ['dn-cho-han', 'WOLFARI', 1],
      ['new', 'GEOAPIFY', 9],
    ]);
    expect(result.data![1]).toMatchObject({ category: '', coord_verified: false });
    expect(result.meta?.provider).toBe('WOLFARI+GEOAPIFY');
  });
  it('does not offer a saved place again under its Geoapify name', async () => {
    const svc = service([poi('dn-cho-han', { name_vi: 'Chợ Hàn' })], async () =>
      geoapify('Cho Han', 16.0684, 108.2243),
    );
    const result = await svc.search({ ...request, query: 'cho han', exclude_ids: ['dn-cho-han'] });
    expect(globalThis.fetch).toHaveBeenCalled();
    expect(result.data).toEqual([]);
  });
  it('keeps catalogue results when Geoapify fails', async () => {
    const svc = service([poi('dn-cau-rong')], async () => new Response('', { status: 429 }));
    const result = await svc.search({ ...request, query: 'cau rong' });
    expect(result.data!.map((p) => p.id)).toEqual(['dn-cau-rong']);
    expect(result.meta).toMatchObject({
      provider: 'WOLFARI',
      status: TravelV1.ProviderStatus.PROVIDER_STATUS_SUCCESS,
      warnings: ['PROVIDER_RATE_LIMITED'],
    });
  });
  it('lists nearby catalogue points without q and only falls back when none', async () => {
    const near = service([poi('dn-cho-han')], async () => geoapify('x', 16, 108));
    expect((await near.search(request)).meta?.provider).toBe('WOLFARI');
    expect(globalThis.fetch).not.toHaveBeenCalled();
    const empty = service([], async () => geoapify('Hoi An', 16.0544, 108.2022));
    const result = await empty.search(request);
    expect(result.meta?.provider).toBe('GEOAPIFY');
    expect(result.data).toHaveLength(1);
  });
  it('degrades to Geoapify when the catalogue is unavailable', async () => {
    const svc = service(new Error('relation "pois" does not exist'), async () =>
      geoapify('Hoi An', 16.0544, 108.2022),
    );
    const result = await svc.search({ ...request, query: 'hoi an' });
    expect(result.data!.map((p) => p.provider)).toEqual(['GEOAPIFY']);
  });
  it('caps merged results at 20', async () => {
    const many = Array.from({ length: 20 }, (_, i) => poi(`dn-${i}`, { name_vi: `Quán X ${i}` }));
    const svc = service(many, async () => geoapify('extra', 16.1, 108.3));
    expect((await svc.search({ ...request, query: 'x' })).data).toHaveLength(20);
  });

  const bbox = { min_longitude: 108.1, min_latitude: 16, max_longitude: 108.3, max_latitude: 16.1 };
  it('preserves signed POIs with a separate warning when photo lookup fails', async () => {
    const db = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM poi_snapshots'))
          return { rows: [{ id: 'snap', version: 'test-v1', created_at: new Date() }] };
        if (sql.includes('FROM poi_media_batches')) return { rows: [{ id: 'photo-batch' }] };
        if (sql.includes('JOIN poi_media')) throw Error('photo statement timeout');
        if (sql.includes('FROM pois')) return { rows: [poi('dn-cho-han', { poi_id: 'one' })] };
        throw Error('unexpected lookup');
      }),
    };
    const svc = new PlacesService(
      db as unknown as DatabaseProvider,
      new ConfigService({ PLACE_SELECTION_SECRET: secret }),
    );
    const result = await svc.search({ ...request, scope: 'viewport', bbox, query: undefined });
    expect(result.meta).toMatchObject({
      status: TravelV1.ProviderStatus.PROVIDER_STATUS_SUCCESS,
      warnings: ['POI_IMAGES_UNAVAILABLE'],
    });
    expect(result.data).toHaveLength(1);
    expect(result.data![0]!.hero_image).toBeUndefined();
    const selection = readPlaceSelection(
      result.data![0]!.selection_token!, secret, request.actor_user_id, request.trip_id,
    );
    expect(selection.place.provider_place_id).toBe('dn-cho-han');
  });
  it.each([
    { scope: 'viewport', query: 'ph' },
    { scope: 'viewport', bbox, query: ' p ' },
    { scope: 'viewport', bbox, query: '   ' },
    { scope: 'viewport', bbox, limit: 11 },
    { scope: 'nationwide', query: ' ' },
    { scope: 'nationwide', query: 'ph', bbox },
    { scope: 'nationwide', query: 'ph', geocode: true },
    { scope: 'unknown', query: 'ph' },
  ])('rejects invalid explicit scope %j', (patch) => {
    expect(() => normalizePlaceSearch({ ...request, ...patch })).toThrow('VALIDATION_FAILED');
  });
  it('keeps the legacy bbox default of 150 while viewport defaults to ten signed results', async () => {
    const many = Array.from({ length: 50 }, (_, i) => poi('dn-' + i));
    const svc = service(many, async () => { throw Error('unexpected provider'); });
    const legacy = await svc.search({ ...request, query: 'ignored', bbox });
    expect(legacy.data).toHaveLength(50);
    expect(legacy.meta).not.toHaveProperty('scope');
    expect(legacy.meta?.bbox_truncated).toBe(false);
    expect(normalizePlaceSearch({ ...request, query: 'ignored', bbox }).query).toBe('');
    const scoped = await svc.search({ ...request, query: undefined, bbox, scope: 'viewport' });
    expect(scoped.data).toHaveLength(10);
    expect(scoped.meta).toMatchObject({ scope: 'viewport', bbox_truncated: true, provider: 'WOLFARI' });
    const token = scoped.data![0]!.selection_token!;
    expect(readPlaceSelection(token, secret, request.actor_user_id, request.trip_id).place.provider_place_id).toBe('dn-0');
    expect(() => readPlaceSelection(token, secret, request.trip_id, request.actor_user_id)).toThrow();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it.each(['viewport', 'nationwide'])('keeps %s empty, missing and failed snapshots distinct', async (scope) => {
    const input = { ...request, coordinates: undefined, scope, query: 'ph', ...(scope === 'viewport' ? { bbox } : {}) };
    const fetcher = async () => { throw Error('unexpected provider'); };
    const empty = await service([], fetcher).search(input);
    expect(empty.meta).toMatchObject({
      status: TravelV1.ProviderStatus.PROVIDER_STATUS_NO_RESULT, provider: 'WOLFARI', warnings: [], scope,
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    const missing = new PlacesService({ query: async () => ({ rows: [] }) } as unknown as DatabaseProvider,
      new ConfigService({ PLACE_SELECTION_SECRET: secret }));
    for (const svc of [missing, service(Error('statement timeout'), fetcher)]) {
      const result = await svc.search(input);
      expect(result.data).toEqual([]);
      expect(result.meta).toMatchObject({
        status: TravelV1.ProviderStatus.PROVIDER_STATUS_ERROR, provider: 'WOLFARI',
        warnings: ['POI_CATALOG_UNAVAILABLE'], scope,
      });
    }
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe('search area, paging and refresh', () => {
  const secret = 's'.repeat(64);
  const place = (key: string, extra: Record<string, unknown> = {}) => ({
    poi_id: `id-${key}`, wolfari_key: key, tier: 9, name_vi: 'Hồ Gươm', name_en: null, aliases: [],
    category: 'nature_area', latitude: 21.0288, longitude: 105.8525, coord_verified: false, address: null,
    typical_duration_min: null, activity_type: null, dress_code_hint: null, attribution: null, province_code: '01',
    confidence: 0.9, source_dataset: 'overture', distance_m: null, sim: null, ...extra,
  });
  function setup(rows: Record<string, unknown>[], release?: string, config: Record<string, string> = {}) {
    const db = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM poi_snapshots')) return { rows: [{ id: 'snap', version: 'v1', created_at: new Date() }] };
        if (sql.includes('FROM poi_curation_releases')) return { rows: release ? [{ id: release }] : [] };
        if (sql.includes('FROM poi_media_batches')) return { rows: [{ id: 'photos' }] };
        if (sql.includes('AS merged_count')) return { rows: [{ entity_id: 'e1', canonical_key: 'ov-1', merged_count: 3 }] };
        if (sql.includes('JOIN poi_media'))
          return { rows: sql.includes('FROM poi_entity_members') ? [{ poi_id: 'e1', sha256: 'a'.repeat(64), width: 640, height: 480,
            author: null, license_code: 'CC0-1.0', license_url: null, source_url: 'https://example.test', attribution: 'x', source: 'x' }] : [] };
        if (sql.includes('FROM pois')) return { rows: params.includes('ov-gone') ? [] : rows };
        return { rows: [], rowCount: 1 };
      }),
    };
    return { db, svc: new PlacesService(db as unknown as DatabaseProvider,
      new ConfigService({ PLACE_SELECTION_SECRET: secret, ...config })) };
  }
  const unplaced = { ...request, coordinates: undefined };
  it('searches a name nationwide without a position, never asks Geoapify and says so', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const { svc } = setup([place('ov-1')], undefined, { GEOAPIFY_API_KEY: 'unit-private' });
    const result = await svc.search({ ...unplaced, query: 'hồ gươm' });
    expect(result.data!.map((p) => p.id)).toEqual(['ov-1']);
    expect(result.meta?.search_area).toEqual({ kind: 'NATIONWIDE', widened: false });
    expect(fetcher).not.toHaveBeenCalled();
    expect(() => normalizePlaceSearch(unplaced)).toThrow('VALIDATION_FAILED');
  });
  it('accepts a frame wider than 2 degrees for a name only', () => {
    const bbox = { min_longitude: 102, min_latitude: 8, max_longitude: 110, max_latitude: 24 };
    expect(normalizePlaceSearch({ ...unplaced, scope: 'viewport', query: 'hồ gươm', bbox }).bbox).toEqual([102, 8, 110, 24]);
    expect(() => normalizePlaceSearch({ ...unplaced, scope: 'viewport', query: undefined, bbox })).toThrow('VALIDATION_FAILED');
    expect(() => normalizePlaceSearch({ ...unplaced, scope: 'viewport', query: 'hồ gươm', bbox: { ...bbox, max_latitude: 7 } }))
      .toThrow('VALIDATION_FAILED');
  });
  it('bounds and checks saved places and the cursor', () => {
    const named = { ...unplaced, query: 'hồ gươm' };
    expect(normalizePlaceSearch({ ...named, exclude_ids: ['ov-1', 'ov-1'] }).exclude).toEqual(['ov-1']);
    for (const bad of [{ exclude_ids: Array.from({ length: 101 }, (_, i) => `ov-${i}`) }, { exclude_ids: ["'; --"] }, { cursor: 'a b' }])
      expect(() => normalizePlaceSearch({ ...named, ...bad })).toThrow('VALIDATION_FAILED');
  });
  it('re-reads one place with a fresh token bound to the actor and trip', async () => {
    const { svc } = setup([place('ov-1', { id: 'id-ov-1' })]);
    const ids = { actor_user_id: request.actor_user_id, trip_id: request.trip_id };
    const result = await svc.place({ ...ids, place_id: 'ov-1' });
    expect(result!.data).toMatchObject({ id: 'ov-1', name: 'Hồ Gươm', province_name: 'Hà Nội' });
    expect(readPlaceSelection(result!.data!.selection_token!, secret, ids.actor_user_id, ids.trip_id).place.provider_place_id).toBe('ov-1');
    expect(() => readPlaceSelection(result!.data!.selection_token!, secret, ids.trip_id, ids.actor_user_id)).toThrow();
    expect(await svc.place({ ...ids, place_id: 'ov-gone' })).toBeNull();
    await expect(svc.place({ ...ids, place_id: '../x' })).rejects.toThrow('VALIDATION_FAILED');
  });
  it('gives a merged card the photo of the records it stands for', async () => {
    const entity = { entity_id: 'e1', relation: null, canonical: true, explore_status: 'ELIGIBLE', role: 'DESTINATION' };
    const { svc } = setup([place('ov-1', entity)], 'r1');
    const result = await svc.search({ ...unplaced, query: 'hồ gươm' });
    expect(result.data![0]).toMatchObject({
      entity_id: 'e1', merged_count: 3, curation_role: 'DESTINATION', hero_image: { sha256: 'a'.repeat(64) },
    });
    expect(result.meta?.curation_release).toBe('r1');
  });
});

describe('POI-OVERTURE search request', () => {
  const box = { min_longitude: 108.1, min_latitude: 16.0, max_longitude: 108.3, max_latitude: 16.1 };
  it('keeps tourism as the default until the web ships the 4-group UI', () => {
    const q = normalizePlaceSearch({ ...request, category: '' });
    expect(q.groups).toEqual(['tourism']);
    expect(q.codes).not.toContain('restaurant');
    expect(q.geoapify).toBe('tourism');
  });
  it('lets a name without a group reach cafes and restaurants, but not browsing, an address or a chosen group', () => {
    const named = { ...request, query: 'Cộng cà phê' };
    expect(normalizePlaceSearch({ ...named, category: '' }).otherCodes).toEqual(expect.arrayContaining(['beach', 'restaurant', 'cafe', 'accommodation']));
    for (const other of [{ category: '', query: '' }, { category: 'tourism' }, { category: '', geocode: true }])
      expect(normalizePlaceSearch({ ...named, ...other })).not.toHaveProperty('otherCodes');
  });
  it('accepts every documented group and all', () => {
    expect(normalizePlaceSearch({ ...request, category: 'services' }).codes).toEqual(['traveler_service']);
    expect(normalizePlaceSearch({ ...request, category: 'other' }).geoapify).toBe('');
    expect(normalizePlaceSearch({ ...request, category: 'all' }).groups).toHaveLength(11);
    expect(() => normalizePlaceSearch({ ...request, category: 'bank' })).toThrow('VALIDATION_FAILED');
  });
  it('validates bbox and limit', () => {
    const q = normalizePlaceSearch({ ...request, coordinates: undefined, bbox: box, query: 'ignored' });
    expect(q.bbox).toEqual([108.1, 16.0, 108.3, 16.1]);
    expect(q.query).toBe('');
    expect(q).not.toHaveProperty('latitude');
    for (const bad of [
      { ...box, max_longitude: 110.5 },
      { ...box, min_latitude: 16.2 },
      { ...box, min_longitude: Number.NaN },
    ])
      expect(() => normalizePlaceSearch({ ...request, bbox: bad })).toThrow('VALIDATION_FAILED');
    expect(() => normalizePlaceSearch({ ...request, limit: 301 })).toThrow('VALIDATION_FAILED');
    expect(normalizePlaceSearch({ ...request, limit: 300 }).limit).toBe(300);
  });
  it('bbox exploration never calls Geoapify and reports the snapshot', async () => {
    const fetcher = vi.fn(async () => new Response('{"features":[]}'));
    vi.stubGlobal('fetch', fetcher);
    const db = {
      query: vi.fn(async (sql: string) =>
        sql.includes('FROM poi_snapshots')
          ? { rows: [{ id: 's', version: 'golden-overture-vn-x', created_at: new Date(), release: '2026-10-21.0' }] }
          : { rows: [] },
      ),
    };
    const svc = new PlacesService(
      db as unknown as DatabaseProvider,
      new ConfigService({ GEOAPIFY_API_KEY: 'unit-private', PLACE_SELECTION_SECRET: 's'.repeat(64) }),
    );
    const result = await svc.search({ ...request, bbox: box });
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.meta).toMatchObject({
      snapshot_id: 'golden-overture-vn-x',
      data_release: '2026-10-21.0',
      bbox_truncated: false,
    });
  });
});
