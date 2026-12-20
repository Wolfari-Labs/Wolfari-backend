import { resolveFacts, resolveRegion, type PlanningFacts, type Region } from '@wolfari/dss-core';
import type { DssBoundaryIndex } from './dss-catalog-boundary';

type Database = {
  query<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
};
type Boundary = Pick<DssBoundaryIndex, 'has' | 'revision' | 'byPoint'>;
type Snapshot = { id: string };
type Row = {
  wolfari_key: string;
  category: string | null;
  planning_facts: PlanningFacts | null;
  province_code: string | null;
};
type Input = { occurrenceId: string; facts: PlanningFacts };
type RegionSource = 'SAVED' | 'CATALOG_IDENTITY' | 'POLYGON' | 'UNRESOLVED';
const statuses = new Set([
  'UNKNOWN',
  'NOT_FETCHED',
  'NOT_AVAILABLE',
  'PARSE_FAILED',
  'CONFLICT',
  'SOURCE_SUPPORTED',
]);
const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const nullableText = (v: unknown) => v === null || typeof v === 'string';
const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const range = (v: unknown, lo: number, hi: number) =>
  number(v) && Number.isInteger(v) && v >= lo && v <= hi;
const window = (v: unknown) =>
  object(v) &&
  range(v.start_minute, 0, 1439) &&
  range(v.end_minute, 1, 1440) &&
  Number(v.end_minute) > Number(v.start_minute);

function catalogFacts(row: Row, boundary: Boundary): PlanningFacts | null {
  const f = row.planning_facts;
  if (f === null) return null; // Existing legacy snapshots have no typed facts.
  if (
    f.version !== 'dss-facts-v1' ||
    f.canonical_key !== row.wolfari_key ||
    typeof f.catalog_revision !== 'string' ||
    !f.catalog_revision
  )
    throw Error('Invalid catalog planning identity');
  for (const field of [f.coordinates, f.region, f.duration_minutes, f.hours]) {
    if (
      !object(field) ||
      !Object.hasOwn(field, 'value') ||
      field.origin !== 'PROVIDER' ||
      !statuses.has(field.status) ||
      !(field.stale === null || typeof field.stale === 'boolean')
    )
      throw Error('Invalid catalog field');
    const e = field.evidence;
    if (
      e !== null &&
      (!object(e) ||
        !e.source ||
        typeof e.source !== 'string' ||
        !e.record_id ||
        typeof e.record_id !== 'string' ||
        ![e.revision, e.license, e.attribution, e.fetched_at].every(nullableText))
    )
      throw Error('Invalid source evidence');
    if (field.status === 'SOURCE_SUPPORTED' && (field.value === null || e === null))
      throw Error('Missing source evidence');
  }
  const p = f.coordinates.value,
    r = f.region.value,
    d = f.duration_minutes.value,
    h = f.hours.value;
  if (
    p !== null &&
    (!object(p) ||
      !number(p.latitude) ||
      !number(p.longitude) ||
      Math.abs(p.latitude) > 90 ||
      Math.abs(p.longitude) > 180 ||
      (p.latitude === 0 && p.longitude === 0) ||
      !['ENTRANCE', 'PROVIDER_REPORTED', 'SUSPECT'].includes(p.quality) ||
      typeof p.pileup !== 'boolean')
  )
    throw Error('Invalid catalog coordinates');
  if (
    r !== null &&
    (!object(r) ||
      typeof r.code !== 'string' ||
      r.code !== row.province_code ||
      typeof r.boundary_revision !== 'string' ||
      !boundary.has(r.code))
  )
    throw Error('Invalid catalog region');
  if (d !== null && (!number(d) || d <= 0)) throw Error('Invalid catalog duration');
  if (
    h !== null &&
    (!object(h) ||
      typeof h.raw !== 'string' ||
      typeof h.timezone !== 'string' ||
      !h.timezone ||
      !nullableText(h.parser_version) ||
      !['ACCESS', 'SHOW', 'SERVICE', 'LAST_ADMISSION'].includes(h.kind) ||
      !Array.isArray(h.windows) ||
      !h.windows.every((w) => window(w) && range(w.weekday, 1, 7)) ||
      !Array.isArray(h.exceptions) ||
      !h.exceptions.every(
        (e) =>
          object(e) &&
          typeof e.date === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(e.date) &&
          Array.isArray(e.windows) &&
          e.windows.every(window),
      ))
  )
    throw Error('Invalid catalog hours');
  return f;
}
function supportedRegion(facts: PlanningFacts, boundary: Boundary) {
  const field = facts.region,
    value = field.value;
  return value &&
    field.status === 'SOURCE_SUPPORTED' &&
    field.evidence?.source &&
    field.evidence.record_id &&
    (field.evidence.source !== 'boundary' || field.evidence.revision === boundary.revision) &&
    value.boundary_revision === boundary.revision &&
    boundary.has(value.code)
    ? value
    : null;
}

/** One active snapshot lookup per preview. Explicit complete candidates are for isolated validation. */
export async function pinDssCatalog(
  db: Database,
  boundary: Boundary,
  candidateId?: string,
) {
  const { rows } = await db.query<Snapshot>(
    `SELECT id FROM poi_snapshots WHERE
    ${candidateId === undefined ? 'is_active' : 'id=$1::uuid'} AND coalesce(manifest->>'status','complete')='complete'`,
    candidateId === undefined ? [] : [candidateId],
  );
  if (rows.length > 1 || (candidateId !== undefined && rows.length !== 1))
    throw Error('Catalog snapshot unavailable');
  const snapshotId = rows[0]?.id ?? null;
  return {
    snapshotId,
    boundaryRevision: boundary.revision,
    async resolve(inputs: readonly Input[]) {
      const keys = [
        ...new Set(inputs.map((i) => i.facts.canonical_key).filter((x): x is string => Boolean(x))),
      ];
      if (new Set(inputs.map((i) => i.occurrenceId)).size !== inputs.length)
        throw Error('Duplicate occurrence ID');
      const categories = new Map<string, string>();
      const catalog = new Map<string, PlanningFacts>();
      if (snapshotId && keys.length) {
        // Left join distinguishes a pruned snapshot from a valid snapshot with no matching key.
        const result = await db.query<Row>(
          `SELECT p.wolfari_key,p.planning_facts,p.province_code,p.category
          FROM poi_snapshots s LEFT JOIN pois p ON p.snapshot_id=s.id AND p.wolfari_key=ANY($2::text[])
          WHERE s.id=$1 AND coalesce(s.manifest->>'status','complete')='complete'`,
          [snapshotId, keys],
        );
        if (!result.rows.length) throw Error('Pinned catalog snapshot unavailable');
        for (const row of result.rows) {
          if (!row.wolfari_key) continue;
          if (row.category) categories.set(row.wolfari_key, row.category);
          const f = catalogFacts(row, boundary);
          if (f) catalog.set(row.wolfari_key, f);
        }
      }
      return inputs.map(({ occurrenceId, facts: saved }) => {
        const live = saved.canonical_key ? (catalog.get(saved.canonical_key) ?? null) : null;
        const merged = resolveFacts(saved, live);
        // A user can deliberately clear a pin. Do not recover a provider region by identity.
        const protectedPoint = saved.coordinates.origin === 'USER_OVERRIDE' ||
          (saved.coordinates.origin === 'LEGACY_UNVERIFIED' && saved.coordinates.value !== null);
        const userRegion = saved.region.origin === 'USER_OVERRIDE';
        const mayBorrow = !protectedPoint && !userRegion;
        const oldRegion = (!protectedPoint || userRegion) && supportedRegion(saved, boundary);
        // Keep original non-provider fields in the returned facts. The separately resolved region
        // is a preview observation; a moved or legacy pin cannot borrow the catalog's location.
        const unknown = {
          value: null,
          status: 'UNKNOWN' as const,
          origin: 'PROVIDER' as const,
          evidence: null,
          stale: null,
        };
        const regionInput = { ...merged, region: oldRegion ? saved.region : unknown };
        const identityRegion = live && mayBorrow ? supportedRegion(live, boundary) : null;
        const region = resolveRegion(
          regionInput,
          boundary.revision,
          () => identityRegion,
          (lat, lon) => boundary.byPoint(lat, lon),
        );
        const regionSource: RegionSource = oldRegion
          ? 'SAVED'
          : identityRegion
            ? 'CATALOG_IDENTITY'
            : region
              ? 'POLYGON'
              : 'UNRESOLVED';
        let resolvedField = saved.region;
        if (saved.region.origin === 'PROVIDER') {
          resolvedField = unknown;
          if (region) {
            if (regionSource === 'POLYGON') {
              resolvedField = {
                value: region,
                origin: 'PROVIDER',
                status: 'SOURCE_SUPPORTED',
                stale: null,
                evidence: {
                  source: 'boundary',
                  record_id: region.code,
                  revision: boundary.revision,
                  license: 'MIT',
                  attribution: 'thanglequoc/vietnamese-provinces-database',
                  fetched_at: null,
                },
              };
            } else resolvedField = oldRegion ? saved.region : live!.region;
          }
        }
        return {
          occurrenceId,
          facts: { ...merged, region: resolvedField },
          resolvedRegion: region as Region | null,
          regionSource,
          taxonomy: saved.canonical_key ? categories.get(saved.canonical_key) ?? null : null,
          snapshotId,
          boundaryRevision: boundary.revision,
        };
      });
    },
  };
}
