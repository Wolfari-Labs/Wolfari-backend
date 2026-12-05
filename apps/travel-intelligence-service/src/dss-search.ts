import type { PlaceSnapshot } from '@wolfari/common';
import { DSS_SCOPE, type PlanningFacts, type Region } from '@wolfari/dss-core';

const supported = new Set<string>(DSS_SCOPE);

export function dssSearchRegions(codes?: readonly string[]): readonly string[] | undefined {
  if (!codes?.length) return undefined;
  if (!Array.isArray(codes) || codes.some((code) => !supported.has(code))) {
    throw new Error('UNSUPPORTED_DSS_SCOPE');
  }
  return [...new Set(codes)].sort();
}

export function dssCatalogScopeSql(regions: readonly string[] | undefined, index: number): string {
  return regions ? ` AND p.province_code = ANY($${index}::text[])` : '';
}

export function scopeExternalPlaces(
  places: readonly PlaceSnapshot[],
  regions: readonly string[] | undefined,
  byPoint?: (latitude: number, longitude: number) => Region | null,
): PlaceSnapshot[] {
  if (!regions) return [...places];
  if (!byPoint) return [];
  return places.flatMap((place) => {
    const { latitude, longitude } = place;
    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      Math.abs(latitude) > 90 ||
      Math.abs(longitude) > 180 ||
      (latitude === 0 && longitude === 0)
    )
      return [];
    const region = byPoint(latitude, longitude);
    if (!region || !regions.includes(region.code)) return [];
    const provider = {
      source: place.provider,
      record_id: place.provider_place_id,
      revision: null,
      attribution: place.attribution,
      license: null,
      fetched_at: place.fetched_at,
    };
    const missing = {
      value: null,
      origin: 'PROVIDER',
      status: 'NOT_FETCHED',
      evidence: null,
      stale: null,
    } as const;
    const facts: PlanningFacts = {
      version: 'dss-facts-v1',
      canonical_key: null,
      catalog_revision: null,
      coordinates: {
        origin: 'PROVIDER',
        status: 'SOURCE_SUPPORTED',
        stale: null,
        evidence: provider,
        value: { latitude, longitude, quality: 'PROVIDER_REPORTED', pileup: false },
      },
      region: {
        origin: 'PROVIDER',
        status: 'SOURCE_SUPPORTED',
        stale: null,
        value: region,
        evidence: {
          source: 'boundary',
          record_id: region.code,
          revision: region.boundary_revision,
          attribution: 'thanglequoc/vietnamese-provinces-database',
          license: 'MIT',
          fetched_at: null,
        },
      },
      hours: missing,
      duration_minutes: missing,
    };
    return [{ ...place, planning_facts: facts }];
  });
}
