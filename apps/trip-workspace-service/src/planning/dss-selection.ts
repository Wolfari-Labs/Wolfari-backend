import type { Field, Hours, PlanningFacts } from '@wolfari/dss-core';
import type { LocationRow } from './plan.projection';

/** Old rows can contain manual adjustments even when a provider ID is still present. */
export function savedPlanningFacts(row: LocationRow): PlanningFacts {
  if (row.planning_facts) return row.planning_facts;
  const origin = row.source === 'MANUAL' ? 'USER_OVERRIDE' : 'LEGACY_UNVERIFIED';
  const field = <T>(value: T | null): Field<T> => ({
    value,
    origin,
    status: 'UNKNOWN',
    evidence: null,
    stale: null,
  });
  const hours =
    row.opening_hours == null
      ? null
      : {
          raw:
            typeof row.opening_hours === 'string'
              ? row.opening_hours
              : JSON.stringify(row.opening_hours),
          kind: 'ACCESS' as const,
          timezone: 'Asia/Ho_Chi_Minh',
          windows: [],
          exceptions: [],
          parser_version: null,
        };
  return {
    version: 'dss-facts-v1',
    canonical_key: row.provider === 'WOLFARI' ? row.provider_place_id : null,
    catalog_revision: null,
    region: field<never>(null),
    hours: field<Hours>(hours),
    duration_minutes: field<number>(null),
    coordinates: field(
      row.latitude === null || row.longitude === null
        ? null
        : {
            latitude: Number(row.latitude),
            longitude: Number(row.longitude),
            pileup: false,
            quality: row.source === 'MANUAL' ? 'USER_REPORTED' : 'LEGACY_UNVERIFIED',
          },
    ),
  };
}
