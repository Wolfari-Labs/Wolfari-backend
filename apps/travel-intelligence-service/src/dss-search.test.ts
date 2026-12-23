import { describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { readPlaceSelection, type PlaceSnapshot } from '@wolfari/common';
import type { DatabaseProvider } from '@wolfari/database';
import { normalizePlaceSearch, PlacesService } from './places.service';
import { searchCatalog } from './poi-catalog';
import { scopeExternalPlaces } from './dss-search';
import * as boundary from './dss-catalog-boundary';

const request = {
  actor_user_id: '10000000-0000-4000-8000-000000000001',
  trip_id: '10000000-0000-4000-8000-000000000002',
  coordinates: { latitude: 16, longitude: 108 },
  category: 'cafe',
  query: 'cafe',
};
const providerPlace: PlaceSnapshot = {
  provider: 'GEOAPIFY',
  provider_place_id: 'geo-id',
  name: 'Test café',
  latitude: 16,
  longitude: 108,
  categories: [],
  address: 'irrelevant',
  attribution: 'unit fixture',
  fetched_at: '2026-12-01T00:00:00Z',
};
const region = { code: '48', boundary_revision: 'fixture-boundary-v1' };

describe('DSS Places discovery scope', () => {
  it('normalizes supported codes and rejects unsupported explicit scope', () => {
    expect(normalizePlaceSearch(request).dssRegions).toBeUndefined();
    expect(
      normalizePlaceSearch({ ...request, dss_region_codes: ['48', '01', '48'] }).dssRegions,
    ).toEqual(['01', '48']);
    expect(() => normalizePlaceSearch({ ...request, dss_region_codes: ['01', '99'] })).toThrow(
      'UNSUPPORTED_DSS_SCOPE',
    );
  });

  it.each([
    { name: 'text, national and fuzzy', query: 'abc', statements: 4 },
    { name: 'nearby', query: '', statements: 1 },
    { name: 'bbox', query: '', bbox: [107.99, 15.99, 108.01, 16.01] as const, statements: 1 },
  ])('binds province in $name before ranking and limiting', async (scenario) => {
    const query = vi.fn(async (...[sql]: [string, unknown[]?]) => ({
      rows: sql.includes('FROM poi_snapshots') ? [{ id: 'snapshot', created_at: new Date() }] : [],
    }));
    await searchCatalog({ query } as unknown as DatabaseProvider, {
      query: scenario.query,
      latitude: 16,
      longitude: 108,
      radius: 5000,
      codes: ['cafe'],
      dssRegions: ['48'],
      bbox: scenario.bbox,
    });
    // Suggestions for an empty answer look outside the scope on purpose; they return no places.
    const calls = query.mock.calls.filter(([sql, params]) => sql.includes('FROM pois') &&
      params?.some((value) => Array.isArray(value) && value.length === 1 && value[0] === 'cafe'));
    expect(calls).toHaveLength(scenario.statements);
    for (const [sql, params] of calls) {
      const n = Number(/p\.province_code = ANY\(\$(\d+)::text\[\]\)/.exec(sql)?.[1]);
      expect(params?.[n - 1]).toEqual(['48']);
      expect(sql.search(/p\.province_code = ANY/)).toBeLessThan(sql.lastIndexOf('ORDER BY'));
    }
  });

  it('keeps signed results bound to the verified provider coordinate and skips unassigned points', () => {
    const unknown = { ...providerPlace, latitude: 0, longitude: 0 };
    const outside = { ...providerPlace, latitude: 21, address: 'Đà Nẵng' };
    const rows = scopeExternalPlaces([outside, unknown, providerPlace], ['48'], (lat) =>
      lat === 16 ? region : null,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.planning_facts?.region.value).toEqual(region);
    expect(rows[0]?.planning_facts?.canonical_key).toBeNull();
    expect(scopeExternalPlaces([providerPlace], ['48'])).toEqual([]);
    expect(scopeExternalPlaces([outside], undefined)).toEqual([outside]);
  });

  it('filters cached geocodes before a selection token is issued', async () => {
    const key = 'c'.repeat(64);
    const spy = vi.spyOn(boundary, 'loadConfiguredDssBoundary').mockResolvedValue({
      byPoint: (lat: number) => (lat === 16 ? region : null),
    } as unknown as boundary.DssBoundaryIndex);
    try {
      const db = {
        query: vi.fn(async (sql: string) => ({
          rows: sql.includes('FROM provider_cache')
            ? [
                {
                  payload: [{ ...providerPlace, latitude: 21 }, providerPlace],
                  fetched_at: new Date(),
                  expires_at: new Date(Date.now() + 100000),
                  status: 'SUCCESS',
                },
              ]
            : [],
        })),
      };
      const service = new PlacesService(
        db as unknown as DatabaseProvider,
        new ConfigService({
          PLACE_SELECTION_SECRET: key,
          DSS_BOUNDARY_DIR: 'test',
        }),
      );
      const response = await service.search({
        ...request,
        geocode: true,
        dss_region_codes: ['48'],
      });
      expect(response.data).toHaveLength(1);
      const [hit] = response.data!;
      expect(hit!.province_code).toBe('48');
      const selected = readPlaceSelection(
        hit!.selection_token!,
        key,
        request.actor_user_id,
        request.trip_id,
      );
      expect(selected.place.planning_facts?.region.value).toEqual(region);
      spy.mockResolvedValue(null);
      const unavailable = await service.search({
        ...request,
        geocode: true,
        dss_region_codes: ['48'],
      });
      expect(unavailable.data).toEqual([]);
      expect(unavailable.meta?.warnings).toContain('DSS_BOUNDARY_UNAVAILABLE');
    } finally {
      spy.mockRestore();
    }
  });
});
