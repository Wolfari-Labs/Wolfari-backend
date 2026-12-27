import { describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { readPlaceSelection } from '@wolfari/common';
import type { DatabaseProvider } from '@wolfari/database';
import { readHighlights, varyHighlights } from './poi-catalog-highlights';
import { PlacesService, normalizeHighlights } from './places.service';

const place = (wolfari_key: string, over: Record<string, unknown> = {}) => ({
  id: `id-${wolfari_key}`, poi_id: `id-${wolfari_key}`, wolfari_key, tier: 9, name_vi: wolfari_key, name_en: null, aliases: [], category: 'historic',
  latitude: 16.05, longitude: 108.2, coord_verified: false, address: null, typical_duration_min: 30, activity_type: null, dress_code_hint: null,
  attribution: null, province_code: '48', confidence: 0.9, source_dataset: 'overture', distance_m: null, explore_status: 'ELIGIBLE', role: 'DESTINATION',
  relation: null, parent_id: null, entity_id: null as string | null, canonical: false, priority: 5, area: 'Hội An', tip: null, duration_min: 60, ...over,
});
type Row = ReturnType<typeof place>;
/** Answers like the database after its WHERE clause: only main records of the province. */
function fakeDb(rows: Row[], { release = 'r1' as string | null, saved = [] as string[] } = {}) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []): Promise<{ rows: unknown[] }> => {
    calls.push({ sql, params });
    if (sql.includes('FROM poi_snapshots')) return { rows: [{ id: 'snap', version: 'v1', created_at: new Date('2026-12-18'), release: null }] };
    if (sql.includes('FROM poi_curation_releases')) return { rows: release ? [{ id: release, moved: [] }] : [] };
    if (sql.includes('FROM poi_planning h')) return { rows };
    if (sql.startsWith('SELECT entity_id FROM poi_entity_members')) return { rows: saved.map((entity_id) => ({ entity_id })) };
    if (sql.includes('AS merged_count')) return { rows: (params[1] as string[]).map((id) => ({
      entity_id: id, canonical_key: rows.find((r) => r.entity_id === id)?.wolfari_key, name_vi: 'Tên đã duyệt', merged_count: 4 })) };
    if (sql.includes('p.planning_facts')) return { rows: rows.filter((r) => (params.at(-1) as string[]).includes(r.wolfari_key)) };
    return { rows: [] };
  });
  return { calls, db: { query } as unknown as DatabaseProvider };
}
const profileCall = (calls: { sql: string; params: unknown[] }[]) => calls.find((call) => call.sql.includes('FROM poi_planning h'))!;
const ids = { actor_user_id: '10000000-0000-4000-8000-000000000001', trip_id: '20000000-0000-4000-8000-000000000001' };

describe('order of highlights', () => {
  const row = (name: string, priority: number, category: string, area: string | null) => ({ name, priority, category, area });
  const names = (rows: { name: string }[]) => rows.map((r) => r.name);
  it('alternates kinds and areas among equally important places, never above a more important one', () => {
    const rows = [row('temple 1', 5, 'temple', 'Hội An'), row('temple 2', 5, 'temple', 'Hội An'), row('beach', 5, 'beach', 'Mỹ Khê'),
      row('temple 3', 5, 'temple', 'Sơn Trà'), row('museum', 4, 'museum', 'Trung tâm')];
    expect(names(varyHighlights(rows, 10))).toEqual(['temple 1', 'beach', 'temple 3', 'temple 2', 'museum']);
    expect(names(varyHighlights([rows[4]!, rows[0]!], 1))).toEqual(['temple 1']);
  });
  it('keeps at most the given number of places to eat', () => {
    const rows = [...['a', 'b', 'c'].map((n) => row(n, 5, n === 'c' ? 'cafe' : 'restaurant', n)), row('sight', 4, 'park', 'd')];
    expect(names(varyHighlights(rows, 4, 2))).toEqual(['a', 'c', 'sight']);
    expect(varyHighlights(rows, 4)).toHaveLength(4);
  });
});

describe('readHighlights', () => {
  it('asks for offered main records of the active release, whatever their category', async () => {
    const { db, calls } = fakeDb([place('dn-a')]);
    const found = await readHighlights(db, { province: '48', limit: 12 });
    const { sql, params } = profileCall(calls);
    expect(sql).toMatch(/h\.main_key IS NULL[\s\S]*h\.priority >= 2[\s\S]*IS DISTINCT FROM 'EXCLUDED'/);
    expect(sql).not.toContain('season');
    expect(params).toEqual(expect.arrayContaining(['r1', 'snap', '48']));
    const codes = params.find(Array.isArray) as string[];
    expect(codes).toEqual(expect.arrayContaining(['beach', 'restaurant', 'shopping', 'traveler_service', 'sports_recreation']));
    expect(found.profiles.get('dn-a')).toEqual({ priority: 5, area: 'Hội An', tip: null, duration_min: 60 });
  });
  it('narrows to one group and leaves out saved places with their whole entity', async () => {
    const { db, calls } = fakeDb([place('dn-a'), place('dn-b', { entity_id: 'e-b' }), place('dn-c')], { saved: ['e-b'] });
    const found = await readHighlights(db, { province: '48', limit: 12, group: 'cafe', exclude: ['dn-a', 'ov-copy-of-b'] });
    expect(found.rows.map((r) => r.wolfari_key)).toEqual(['dn-c']);
    expect(profileCall(calls).params.find(Array.isArray)).toEqual(['cafe']);
  });
  it('leaves out places that are out of season in every month of the trip', async () => {
    const { db, calls } = fakeDb([place('dn-a')]);
    await readHighlights(db, { province: '48', limit: 12, months: [12, 1] });
    const { sql, params } = profileCall(calls);
    expect(sql).toMatch(/h\.season IS NULL OR h\.season && \$\d+::smallint\[\]/);
    expect(params.at(-1)).toEqual([12, 1]);
  });
  it('is empty without an active release', async () => {
    const { db, calls } = fakeDb([place('dn-a')], { release: null });
    expect((await readHighlights(db, { province: '48', limit: 12 })).rows).toEqual([]);
    expect(calls.some((call) => call.sql.includes('poi_planning'))).toBe(false);
  });
});

describe('PlacesService.highlights', () => {
  const secret = 's'.repeat(64);
  const service = (db: DatabaseProvider, values: Record<string, string> = { PLACE_SELECTION_SECRET: secret }) => new PlacesService(db, new ConfigService(values));
  it('gives a card that can be saved, with the reviewed name, visit time and advice', async () => {
    const { db } = fakeDb([place('dn-a', { entity_id: 'e-a', canonical: true, duration_min: 180, tip: 'Đi sớm' })]);
    const result = await service(db).highlights({ ...ids, province_code: '48' });
    expect(result.data![0]).toMatchObject({ area: 'Hội An', priority: 5, tip: 'Đi sớm',
      place: { id: 'dn-a', name: 'Tên đã duyệt', typical_duration_min: 180, merged_count: 4, province_name: 'Đà Nẵng' } });
    const token = result.data![0]!.place!.selection_token!;
    expect(readPlaceSelection(token, secret, ids.actor_user_id, ids.trip_id).place.provider_place_id).toBe('dn-a');
    expect(result.meta).toMatchObject({ snapshot_id: 'v1', curation_release: 'r1', status: 1 });
    expect((await service(fakeDb([]).db).highlights({ ...ids, province_code: '46' })).meta).toMatchObject({ status: 2 });
  });
  it('refuses to work without its secret or a catalogue', async () => {
    await expect(service(fakeDb([]).db, {}).highlights({ ...ids, province_code: '48' })).rejects.toThrow('PROVIDER_NOT_CONFIGURED');
    const none = { query: async () => ({ rows: [] }) } as unknown as DatabaseProvider;
    await expect(service(none).highlights({ ...ids, province_code: '48' })).rejects.toThrow('POI_CATALOG_UNAVAILABLE');
  });
  it('checks the request', () => {
    expect(normalizeHighlights({ ...ids, province_code: '48' })).toEqual({ province: '48', limit: 12 });
    expect(normalizeHighlights({ ...ids, province_code: '48', limit: 30, category: 'cafe', exclude_ids: ['ov-1', 'ov-1'] }))
      .toEqual({ province: '48', limit: 30, group: 'cafe', exclude: ['ov-1'] });
    for (const bad of [{ province_code: '' }, { province_code: '99' }, { limit: 0 }, { limit: 31 }, { limit: 1.5 }, { category: 'all' }, { category: 'bank' },
      { exclude_ids: ["'; --"] }, { exclude_ids: Array.from({ length: 101 }, (_, i) => `ov-${i}`) }, { trip_id: 'x' },
      { from_date: '2027-01-02' }, { to_date: '2027-01-02' }, { from_date: '2027-01-03', to_date: '2027-01-02' }, { from_date: '2027-02-28', to_date: '2027-02-30' }])
      expect(() => normalizeHighlights({ ...ids, province_code: '48', ...bad }), JSON.stringify(bad)).toThrow('VALIDATION_FAILED');
  });
  it('turns the trip dates into months', () => {
    const months = (from_date: string, to_date: string) => normalizeHighlights({ ...ids, province_code: '48', from_date, to_date }).months;
    expect(months('2027-01-02', '2027-01-04')).toEqual([1]);
    expect(months('2026-12-30', '2027-02-01')).toEqual([12, 1, 2]);
    expect(months('2026-05-01', '2029-05-01')).toHaveLength(12);
  });
});
