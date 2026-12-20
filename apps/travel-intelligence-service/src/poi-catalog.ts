import { dssCatalogScopeSql } from './dss-search';
import type { PlanningFacts, Field, Hours } from '@wolfari/dss-core';
import type { PlaceSnapshot } from '@wolfari/common';
import type { DatabaseProvider } from '@wolfari/database';

/** A POI row from the active snapshot (travel_db V003–V005). */
export type CatalogPoi = {
  /** pois.id of the active snapshot (used to attach POI-IMAGES photos). */
  poi_id: string;
  wolfari_key: string;
  tier: number;
  name_vi: string;
  name_en: string | null;
  aliases: string[];
  category: string;
  latitude: number;
  longitude: number;
  coord_verified: boolean;
  address: string | null;
  typical_duration_min: number | null;
  activity_type: string | null;
  dress_code_hint: string | null;
  attribution: string | null;
  province_code: string | null;
  confidence: number | null;
  source_dataset: string | null;
  source_release: string | null;
  fetched_at: Date | null;
  coord_pileup: boolean;
  planning_facts?: PlanningFacts | null;
  opening_hours?: string | null;
  license?: string;
  snapshot_version?: string;
  snapshot_at: Date;
  sim: number | null;
  distance_m: number;
  /** Query equals the name, English name or an alias once accents are removed. */
  exact: boolean;
  /** Golden POI whose text contains the query or matches it exactly: always ranked first. */
  golden_hit: boolean;
};
type Queryable = Pick<DatabaseProvider, 'query'> & Partial<Pick<DatabaseProvider, 'withTransaction'>>;

/**
 * pg's pool.query has no AbortSignal. Lease only this read's connection so that an abandoned
 * viewport never returns a busy client to the pool. statement_timeout also bounds server work
 * if PostgreSQL notices the disconnected socket only after the current statement finishes.
 * Only catalogue reads use this lease. The fuzzy fallback sets a transaction-local threshold
 * in a read-only transaction, which PostgreSQL rolls back on a discarded connection.
 */
export function catalogReader(database: DatabaseProvider, signal?: AbortSignal): Queryable {
  if (!signal || !database.pool) return database;
  type ReadClient = Parameters<Parameters<DatabaseProvider['withTransaction']>[0]>[0];
  const read = async <T>(work: (client: ReadClient) => Promise<T>): Promise<T> => {
    signal.throwIfAborted();
    const client = await database.pool.connect();
    if (signal.aborted) {
      client.release();
      signal.throwIfAborted();
    }
    let discarded = false;
    const discard = () => {
      if (discarded) return;
      discarded = true;
      client.release(true);
    };
    // pg-pool removes its idle error listener on checkout. A dead socket also rejects
    // the in-flight query, but its separate error event needs a listener until release.
    client.once('error', discard);
    signal.addEventListener('abort', discard, { once: true });
    try {
      const result = await work(client);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      discard();
      throw error;
    } finally {
      signal.removeEventListener('abort', discard);
      client.removeListener('error', discard);
      if (!discarded) client.release();
    }
  };
  return {
    query<T extends Record<string, unknown>>(sql: string, values: unknown[] = []) {
      return read((client) => client.query<T>(sql, values));
    },
    withTransaction(work) {
      return read(async (client) => {
        await client.query('BEGIN READ ONLY');
        signal.throwIfAborted();
        const result = await work(client);
        signal.throwIfAborted();
        await client.query('COMMIT');
        return result;
      });
    },
  };
}

export type ActiveSnapshot = { id: string; version: string; created_at: Date; release: string | null };

export const CATALOG_ATTRIBUTION = '© OpenStreetMap contributors';
/** A catalogue hit counts as "good enough" to skip Geoapify at this similarity. */
export const GOOD_SIMILARITY = 0.3;
/** Text search looks this far around the trip/map centre before going nationwide. */
export const LOCAL_TEXT_RADIUS_M = 50_000;
export const DEFAULT_LIMIT = 20;
export const DEFAULT_BBOX_LIMIT = 150;
export const VIEWPORT_LIMIT = 10;
export const MAX_LIMIT = 300;
/** A map frame may span at most this many degrees in each direction. */
export const MAX_BBOX_DEGREES = 2;

/** The active snapshot, read on every request (activation needs no restart). */
export async function activeSnapshot(db: Queryable): Promise<ActiveSnapshot | null> {
  const { rows } = await db.query<ActiveSnapshot>(
    `SELECT id, version, created_at, manifest->>'release' AS release
     FROM poi_snapshots WHERE is_active LIMIT 1`,
  );
  return rows[0] ?? null;
}

const DISTANCE_SQL = `(2 * 6371000 * asin(sqrt(
  power(sin(radians(p.latitude::float8 - $LAT) / 2), 2) +
  cos(radians($LAT)) * cos(radians(p.latitude::float8)) *
  power(sin(radians(p.longitude::float8 - $LON) / 2), 2))))`;
const COLUMNS = `p.id AS poi_id, p.wolfari_key, p.tier, p.name_vi, p.name_en, p.aliases, p.category,
  p.latitude::float8 AS latitude, p.longitude::float8 AS longitude, p.coord_verified, p.address,
  p.typical_duration_min, p.activity_type, p.dress_code_hint, p.attribution, p.province_code,
  p.confidence::float8 AS confidence, p.source_dataset, p.source_release, p.fetched_at, p.coord_pileup,
  p.planning_facts, p.opening_hours, p.license`;

/** Fuzzy fallback threshold: 0.6 (default) pulls ~100k GIN candidates for short common words. */
export const FUZZY_WORD_SIMILARITY = 0.7;
/**
 * Text search inside one snapshot ($5), optionally inside a lat/lon box ($7–$10).
 * contains: accent-folded substring (LIKE), served by GIN (snapshot_id, search_text).
 * fuzzy: word similarity `<%` (pg_trgm.word_similarity_threshold), also GIN; only as a fallback.
 */
function textSql(boxed: boolean, regions: readonly string[] | undefined, short: boolean, fuzzy = false) {
  // A two-letter substring has no complete trigram for the LIKE index. strpos checks the same
  // literal without a full GIN scan. pg_trgm's word_similarity maximises over all extents,
  // including the whole text, so a second similarity pass cannot raise this short word's score.
  // Keep all matching candidates. Sort only their keys and join the wide fields after LIMIT.
  const literal = short ? 'strpos(p.search_text, q.t) > 0' : "p.search_text LIKE '%' || q.pattern || '%'";
  const score = short
    ? 'word_similarity(q.t, p.search_text)'
    : 'GREATEST(similarity(p.search_text, q.t), word_similarity(q.t, p.search_text))';
  const rank = 'golden_hit DESC, exact DESC, golden_tier DESC, sim DESC, distance_m, confidence DESC, wolfari_key';
  return `WITH q AS (${short ? 'SELECT lower($1::text) AS t' : `
  SELECT t, replace(replace(replace(t, '\\', '\\\\'), '%', '\\%'), '_', '\\_') AS pattern
  FROM (SELECT lower(unaccent($1::text)) AS t) raw`}
), best AS MATERIALIZED (
SELECT *, (golden_tier${fuzzy ? ' AND (exact OR contains)' : ''}) AS golden_hit FROM (
  SELECT p.id, p.wolfari_key, p.tier IN (1, 2, 3) AS golden_tier, p.confidence::float8 AS confidence,
    ${score}::float8 AS sim,
    ${DISTANCE_SQL.replaceAll('$LAT', '$3').replaceAll('$LON', '$4')} AS distance_m,
    ${fuzzy ? literal : 'true'} AS contains,
    (lower(unaccent(p.name_vi)) = q.t OR
      (p.name_en IS NOT NULL AND lower(unaccent(p.name_en)) = q.t) OR
      (cardinality(p.aliases) > 0 AND EXISTS (
        SELECT 1 FROM unnest(p.aliases) n WHERE lower(unaccent(n)) = q.t
      ))) AS exact
  FROM pois p CROSS JOIN q
  WHERE p.discoverable AND p.snapshot_id = $5 AND p.category = ANY($2::text[])
    ${dssCatalogScopeSql(regions, boxed ? 11 : 7)}
    ${boxed ? 'AND p.latitude BETWEEN $7 AND $8 AND p.longitude BETWEEN $9 AND $10' : ''}
    AND ${fuzzy ? 'q.t <% p.search_text' : literal}
) hit
ORDER BY ${rank}
LIMIT $6
)
SELECT ${COLUMNS}, b.sim, b.distance_m, b.contains, b.exact, b.golden_hit
FROM best b JOIN pois p ON p.id = b.id
ORDER BY b.${rank.replaceAll(', ', ', b.')}`;
}

/**
 * A scoped search is literal, not fuzzy. search_text includes short addresses, so use it only
 * as an indexed prefilter. Rank actual names and aliases, then fetch the wide POI rows. In
 * particular a two-character search never runs trigram scoring over all matching addresses.
 * The nationwide branch deliberately has no reference point.
 */
function scopedNameSql(viewport: boolean, regions: readonly string[] | undefined, short: boolean) {
  // A two-character infix contains no complete trigram. Check the folded literal
  // directly instead of walking the entire trigram index for a nationwide lookup.
  // Most rows only have a Vietnamese name. Expand alternative labels only when present.
  // PostgreSQL LEAST ignores nulls, preserving matches found exclusively in an alias.
  const filter = short ? 'strpos(p.search_text, q.t) > 0' : "p.search_text LIKE '%' || q.pattern || '%'";
  return `WITH q AS MATERIALIZED (
  SELECT t, replace(replace(replace(t, '\\', '\\\\'), '%', '\\%'), '_', '\\_') AS pattern
  FROM (SELECT lower(unaccent($1::text)) AS t) raw
), best AS MATERIALIZED (
  SELECT p.id, p.wolfari_key, p.tier, p.confidence, hit.name_rank
  FROM pois p CROSS JOIN q
  CROSS JOIN LATERAL (
    SELECT LEAST(
      CASE WHEN vi = q.t THEN 0 WHEN starts_with(vi, q.t) THEN 1
           WHEN strpos(vi, q.t) > 0 THEN 2 END,
      CASE WHEN p.name_en IS NOT NULL OR cardinality(p.aliases) > 0 THEN (
        SELECT min(CASE WHEN n = q.t THEN 0 WHEN starts_with(n, q.t) THEN 1
                        WHEN strpos(n, q.t) > 0 THEN 2 END)
        FROM (SELECT lower(unaccent(name)) AS n
              FROM unnest(ARRAY[p.name_en::text] || p.aliases) AS labels(name)
              WHERE name IS NOT NULL OFFSET 0) names
      ) END
    ) AS name_rank
    FROM (SELECT lower(unaccent(p.name_vi)) AS vi OFFSET 0) primary_label
    OFFSET 0
  ) hit
  WHERE p.discoverable AND p.snapshot_id = $2 AND p.category = ANY($3::text[])
    ${dssCatalogScopeSql(regions, viewport ? 9 : 5)}
    ${viewport ? `AND p.latitude BETWEEN $5 AND $6 AND p.longitude BETWEEN $7 AND $8
    AND (NOT p.coord_pileup OR p.tier IN (1, 2, 3))` : ''}
    AND ${filter}
    AND hit.name_rank IS NOT NULL
  ORDER BY hit.name_rank, p.tier, p.confidence DESC, p.wolfari_key
  LIMIT $4
)
SELECT ${COLUMNS}, NULL::float8 AS sim, (b.name_rank = 0) AS exact,
       (b.tier IN (1, 2, 3)) AS golden_hit, 0::float8 AS distance_m
FROM best b JOIN pois p ON p.id = b.id
ORDER BY b.name_rank, b.tier, b.confidence DESC, b.wolfari_key`;
}

/** No text: catalogue points within radius_m of the centre, by tier then distance. */
const nearbySql = (regions: readonly string[] | undefined) => `SELECT * FROM (
  SELECT ${COLUMNS}, NULL::float8 AS sim, false AS exact, false AS golden_hit,
    ${DISTANCE_SQL.replaceAll('$LAT', '$2').replaceAll('$LON', '$3')} AS distance_m
  FROM pois p
  WHERE p.discoverable AND p.snapshot_id = $9 AND p.category = ANY($1::text[])
    ${dssCatalogScopeSql(regions, 11)}
    AND p.latitude BETWEEN $5 AND $6 AND p.longitude BETWEEN $7 AND $8
) near
WHERE distance_m <= $4
ORDER BY tier, distance_m, wolfari_key
LIMIT $10`;

/** Map frame: lowest tier first, then confidence; coordinate pile-ups stay off the map. */
const bboxSql = (regions: readonly string[] | undefined) => `SELECT ${COLUMNS}, NULL::float8 AS sim, false AS exact, false AS golden_hit,
    ${DISTANCE_SQL.replaceAll('$LAT', '$2').replaceAll('$LON', '$3')} AS distance_m
  FROM pois p
  WHERE p.discoverable AND p.snapshot_id = $1 AND p.category = ANY($4::text[])
    ${dssCatalogScopeSql(regions, 10)}
    AND p.latitude BETWEEN $5 AND $6 AND p.longitude BETWEEN $7 AND $8
    AND (NOT p.coord_pileup OR p.tier IN (1, 2, 3))
  ORDER BY p.tier, p.confidence DESC, p.wolfari_key
  LIMIT $9`;

export interface CatalogQuery {
  scope?: 'viewport' | 'nationwide';
  query: string;
  latitude: number;
  longitude: number;
  radius: number;
  /** Taxonomy codes to search (already resolved from the public category groups). */
  codes: readonly string[];
  dssRegions?: readonly string[];
  limit?: number;
  /** Map frame [minLon, minLat, maxLon, maxLat]. Only explicit viewport keeps the text. */
  bbox?: readonly [number, number, number, number];
}
export interface CatalogResult {
  snapshot: ActiveSnapshot | null;
  rows: CatalogPoi[];
  truncated: boolean;
}

/** Search order: golden hit, exact name, golden tier, similarity, distance, confidence, key. */
export function compareHits(a: CatalogPoi, b: CatalogPoi): number {
  const golden = (p: CatalogPoi) => (p.tier <= 3 ? 1 : 0);
  return (
    Number(b.golden_hit) - Number(a.golden_hit) ||
    Number(b.exact) - Number(a.exact) ||
    golden(b) - golden(a) ||
    (b.sim ?? 0) - (a.sim ?? 0) ||
    a.distance_m - b.distance_m ||
    (b.confidence ?? 1) - (a.confidence ?? 1) ||
    a.wolfari_key.localeCompare(b.wolfari_key)
  );
}
const isGood = (p: CatalogPoi) => p.golden_hit || p.exact || (p.sim ?? 0) >= GOOD_SIMILARITY;
/** Degrees of latitude/longitude spanned by `meters` around a latitude. */
function box(latitude: number, meters: number) {
  const dLat = meters / 111320;
  const dLon = meters / (111320 * Math.max(Math.cos((latitude * Math.PI) / 180), 0.01));
  return { dLat, dLon };
}

export async function searchCatalog(
  db: Queryable,
  input: CatalogQuery,
  signal?: AbortSignal,
): Promise<CatalogResult> {
  signal?.throwIfAborted();
  const empty = { snapshot: null, rows: [], truncated: false };
  if (!input.codes.length) return empty;
  const snapshot = await activeSnapshot(db);
  signal?.throwIfAborted();
  if (!snapshot) return empty;
  const codes = [...input.codes];
  const regions = input.dssRegions;
  const scopeParam = regions ? [[...regions]] : [];
  const at = (rows: Omit<CatalogPoi, 'snapshot_at'>[]) =>
    rows.map((row) => ({ ...row, snapshot_version: snapshot.version, snapshot_at: snapshot.created_at }) as CatalogPoi);

  const text = input.query.replace(/\s+/g, ' ').trim();
  const viewport = input.scope === 'viewport';
  if ((viewport && !input.bbox) || (input.scope === 'nationwide' && (!text || input.bbox)))
    throw new Error('VALIDATION_FAILED');
  const limit = viewport
    ? Math.min(input.limit ?? VIEWPORT_LIMIT, VIEWPORT_LIMIT)
    : Math.min(input.limit ?? (input.bbox ? DEFAULT_BBOX_LIMIT : DEFAULT_LIMIT), MAX_LIMIT);
  if (text && input.scope) {
    const bbox = input.bbox;
    const { rows } = await db.query<CatalogPoi>(scopedNameSql(viewport, regions, [...text].length === 2), [
      text,
      snapshot.id,
      codes,
      viewport ? limit + 1 : limit,
      ...(bbox ? [bbox[1], bbox[3], bbox[0], bbox[2]] : []),
      ...scopeParam,
    ]);
    return { snapshot, rows: at(rows.slice(0, limit)), truncated: viewport && rows.length > limit };
  }
  if (input.bbox) {
    const [minLon, minLat, maxLon, maxLat] = input.bbox;
    const rows = at(
      (
        await db.query<CatalogPoi>(bboxSql(regions), [
          snapshot.id,
          (minLat + maxLat) / 2,
          (minLon + maxLon) / 2,
          codes,
          minLat,
          maxLat,
          minLon,
          maxLon,
          limit + 1,
          ...scopeParam,
        ])
      ).rows,
    );
    return { snapshot, rows: rows.slice(0, limit), truncated: rows.length > limit };
  }

  if (text) {
    // Spatial filter first (50 km around the centre); nationwide only when that finds < 3 good hits.
    const { dLat, dLon } = box(input.latitude, LOCAL_TEXT_RADIUS_M);
    const base = [text, codes, input.latitude, input.longitude, snapshot.id, limit];
    const short = /^[a-z0-9]{2}$/i.test(text);
    const local = at(
      (
        await db.query<CatalogPoi>(textSql(true, regions, short), [
          ...base,
          input.latitude - dLat,
          input.latitude + dLat,
          input.longitude - dLon,
          input.longitude + dLon,
          ...scopeParam,
        ])
      ).rows,
    );
    signal?.throwIfAborted();
    const merged = new Map<string, CatalogPoi>();
    const add = (rows: CatalogPoi[]) => {
      for (const row of rows) if (!merged.has(row.wolfari_key)) merged.set(row.wolfari_key, row);
      return [...merged.values()].filter(isGood).length >= 3;
    };
    const done = () => ({
      snapshot,
      rows: [...merged.values()].sort(compareHits).slice(0, limit),
      truncated: false,
    });
    if (add(local)) return done();
    const nationalParams = [...base, ...scopeParam];
    if (add(at((await db.query<CatalogPoi>(textSql(false, regions, short), nationalParams)).rows))) return done();
    signal?.throwIfAborted();
    // Last resort before Geoapify: fuzzy word match nationwide, stricter threshold for this statement.
    const fuzzySql = textSql(false, regions, short, true);
    const fuzzy = db.withTransaction
      ? await db.withTransaction(async (client) => {
          signal?.throwIfAborted();
          await client.query(`SET LOCAL pg_trgm.word_similarity_threshold = ${FUZZY_WORD_SIMILARITY}`);
          signal?.throwIfAborted();
          return (await client.query<CatalogPoi>(fuzzySql, nationalParams)).rows;
        })
      : (await db.query<CatalogPoi>(fuzzySql, nationalParams)).rows;
    add(at(fuzzy));
    return done();
  }
  const { dLat, dLon } = box(input.latitude, input.radius);
  const rows = at(
    (
      await db.query<CatalogPoi>(nearbySql(regions), [
        codes,
        input.latitude,
        input.longitude,
        input.radius,
        input.latitude - dLat,
        input.latitude + dLat,
        input.longitude - dLon,
        input.longitude + dLon,
        snapshot.id,
        limit,
        ...scopeParam,
      ])
    ).rows,
  );
  return { snapshot, rows, truncated: false };
}

/** Signed-selection snapshot for a catalogue hit; provider_place_id = wolfari_key. */
export function catalogSnapshot(poi: CatalogPoi): PlaceSnapshot {
  const evidence = { source: poi.source_dataset ?? 'golden', record_id: poi.wolfari_key,
    revision: poi.source_release, license: poi.license ?? null, attribution: poi.attribution,
    fetched_at: poi.fetched_at?.toISOString() ?? null };
  const field = <T>(value:T | null, status:Field<T>['status']):Field<T> =>
    ({ value, origin:'PROVIDER', status, evidence, stale:null });
  const facts:PlanningFacts = poi.planning_facts ?? {
    version:'dss-facts-v1', canonical_key:poi.wolfari_key, catalog_revision:poi.snapshot_version ?? null,
    coordinates:field({ latitude:poi.latitude, longitude:poi.longitude, pileup:poi.coord_pileup,
      quality:poi.coord_pileup ? 'SUSPECT' : 'PROVIDER_REPORTED' },'SOURCE_SUPPORTED'),
    region:field<never>(null,'UNKNOWN'),
    hours:field<Hours>(poi.opening_hours ? {raw:poi.opening_hours,timezone:'Asia/Ho_Chi_Minh',
      kind:'ACCESS',parser_version:null,windows:[],exceptions:[]} : null,'UNKNOWN'),
    duration_minutes:field(poi.typical_duration_min, poi.typical_duration_min ? 'SOURCE_SUPPORTED' : 'NOT_FETCHED'),
  };
  return {
    planning_facts: facts,
    provider: 'WOLFARI',
    provider_place_id: poi.wolfari_key,
    name: poi.name_vi,
    address: poi.address ?? '',
    latitude: poi.latitude,
    longitude: poi.longitude,
    categories: [poi.category],
    fetched_at: poi.planning_facts ? poi.fetched_at?.toISOString() ?? null : new Date(poi.fetched_at ?? poi.snapshot_at).toISOString(),
    attribution: poi.attribution ?? CATALOG_ATTRIBUTION,
  };
}

/** Lowercase, strip Vietnamese diacritics (đ → d) and punctuation. */
export function foldName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
export function distanceMeters(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((bLat - aLat) * rad) / 2) ** 2 +
    Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(((bLon - aLon) * rad) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}
/** Geoapify hit duplicates a catalogue POI: within 75 m and the same name once accents are removed. */
export function duplicatesCatalog(place: PlaceSnapshot, catalog: readonly CatalogPoi[]): boolean {
  const name = foldName(place.name);
  if (!name) return false;
  return catalog.some((poi) => {
    if (distanceMeters(place.latitude, place.longitude, poi.latitude, poi.longitude) > 75)
      return false;
    return [poi.name_vi, poi.name_en ?? '', ...poi.aliases].some((candidate) => {
      const other = foldName(candidate);
      if (!other) return false;
      if (other === name) return true;
      const [short, long] = other.length < name.length ? [other, name] : [name, other];
      return short.length >= 4 && ` ${long} `.includes(` ${short} `);
    });
  });
}
