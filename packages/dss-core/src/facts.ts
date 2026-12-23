export type FieldStatus =
  'UNKNOWN' | 'NOT_FETCHED' | 'NOT_AVAILABLE' | 'PARSE_FAILED' | 'CONFLICT' | 'SOURCE_SUPPORTED';
export type Origin = 'USER_OVERRIDE' | 'LEGACY_UNVERIFIED' | 'PROVIDER';
export interface SourceEvidence {
  source: string;
  record_id: string;
  revision: string | null;
  license: string | null;
  attribution: string | null;
  fetched_at: string | null;
  evidence_hash?: string;
}
export interface Field<T> {
  value: T | null;
  origin: Origin;
  status: FieldStatus;
  evidence: SourceEvidence | null;
  stale: boolean | null;
}
export interface Region {
  code: string;
  boundary_revision: string;
}
export interface Coordinates {
  latitude: number;
  longitude: number;
  quality: 'ENTRANCE' | 'PROVIDER_REPORTED' | 'SUSPECT' | 'USER_REPORTED' | 'LEGACY_UNVERIFIED';
  pileup: boolean;
}
export interface Hours {
  raw: string;
  kind: 'ACCESS' | 'SHOW' | 'SERVICE' | 'LAST_ADMISSION';
  timezone: string;
  parser_version: string | null;
  /** Low-confidence hours: preferred when a visit is placed, never a reason to reject it. */
  estimated?: boolean;
  windows: readonly { weekday: number; start_minute: number; end_minute: number }[];
  exceptions: readonly {
    date: string;
    windows: readonly { start_minute: number; end_minute: number }[];
  }[];
}
export interface PlanningFacts {
  version: 'dss-facts-v1';
  canonical_key: string | null;
  catalog_revision: string | null;
  coordinates: Field<Coordinates>;
  region: Field<Region>;
  hours: Field<Hours>;
  duration_minutes: Field<number>;
}
export function resolveFacts(saved: PlanningFacts, catalog: PlanningFacts | null): PlanningFacts {
  if (!catalog || !saved.canonical_key || saved.canonical_key !== catalog.canonical_key)
    return saved;
  function choose<T>(previous: Field<T>, next: Field<T>) {
    if (previous.origin !== 'PROVIDER' || next.origin !== 'PROVIDER') return previous;
    if (previous.value !== null && next.value === null) return previous;
    return next;
  }
  return {
    ...saved,
    catalog_revision: catalog.catalog_revision,
    coordinates: choose(saved.coordinates, catalog.coordinates),
    region: choose(saved.region, catalog.region),
    hours: choose(saved.hours, catalog.hours),
    duration_minutes: choose(saved.duration_minutes, catalog.duration_minutes),
  };
}
/** Both lookup callbacks read the same pinned catalog and boundary revisions. */
export function resolveRegion(
  saved: PlanningFacts,
  revision: string,
  byIdentity: (key: string) => Region | null,
  byPoint: (latitude: number, longitude: number) => Region | null,
): Region | null {
  const valid = (region: Region | null) =>
    region && region.boundary_revision === revision && /^\d{2}$/.test(region.code);
  if (
    saved.region.status === 'SOURCE_SUPPORTED' &&
    saved.region.evidence?.source &&
    saved.region.evidence.record_id &&
    valid(saved.region.value)
  )
    return saved.region.value;
  const exact = saved.canonical_key && byIdentity(saved.canonical_key);
  if (exact && valid(exact)) return exact;
  const point = saved.coordinates.value;
  if (
    !point ||
    point.quality === 'SUSPECT' ||
    point.pileup ||
    !Number.isFinite(point.latitude) ||
    !Number.isFinite(point.longitude) ||
    Math.abs(point.latitude) > 90 ||
    Math.abs(point.longitude) > 180 ||
    (point.latitude === 0 && point.longitude === 0)
  )
    return null;
  const region = byPoint(point.latitude, point.longitude);
  return valid(region) ? region : null;
}
