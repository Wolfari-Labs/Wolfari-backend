import { createHash } from 'node:crypto';
import { POI_LANDMARK_CATEGORIES, POI_SEARCH_CATEGORIES, poiCategoryGroup } from '@wolfari/common';
import { dssCatalogScopeSql } from './dss-search';
import {
  NAME_MATCH,
  asksForWorship,
  categoryFit,
  foldName,
  isWorshipPlace,
  matchLabel,
  parsePlaceQuery,
  type LabelMatch,
  type PlaceQuery,
} from './poi-query';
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
  /** Metres from the search centre; null when the search has none. */
  distance_m: number | null;
  /** Curation of the active release; absent without one. */
  entity_id?: string | null;
  /** Catalogue records of the same entity shown as this one card. */
  merged_count?: number;
  curation_role?: string | null;
};
export type Queryable = Pick<DatabaseProvider, 'query'> & Partial<Pick<DatabaseProvider, 'withTransaction'>>;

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
/** Text search looks this far around a known centre before going nationwide. */
export const LOCAL_TEXT_RADIUS_M = 50_000;
export const DEFAULT_LIMIT = 20;
export const DEFAULT_BBOX_LIMIT = 150;
export const VIEWPORT_LIMIT = 10;
export const MAX_LIMIT = 300;
/** A map frame may span at most this many degrees in each direction. */
export const MAX_BBOX_DEGREES = 2;
/** Ranked candidates per search. Paging moves inside this list, so it is also the last page. */
export const TEXT_POOL = 200;
export const BROWSE_POOL = 500;
/** Saved places a client may ask to leave out of one search. */
export const MAX_EXCLUDED = 100;

/** The active snapshot, read on every request (activation needs no restart). */
export async function activeSnapshot(db: Queryable): Promise<ActiveSnapshot | null> {
  const { rows } = await db.query<ActiveSnapshot>(
    `SELECT id, version, created_at, manifest->>'release' AS release
     FROM poi_snapshots WHERE is_active LIMIT 1`,
  );
  return rows[0] ?? null;
}

/** Positional parameters in the order they are bound. */
export class Params {
  readonly values: unknown[] = [];
  add(value: unknown) {
    return `$${this.values.push(value)}`;
  }
}
type Point = { latitude: string; longitude: string };
const distanceSql = (at: Point, lat: string, lon: string) => `(2 * 6371000 * asin(sqrt(least(1,
  power(sin(radians(${at.latitude} - ${lat}) / 2), 2) +
  cos(radians(${lat})) * cos(radians(${at.latitude})) *
  power(sin(radians(${at.longitude} - ${lon}) / 2), 2)))))`;
const COLUMNS = `p.id AS poi_id, p.wolfari_key, p.tier, p.name_vi, p.name_en, p.aliases, p.category,
  p.latitude::float8 AS latitude, p.longitude::float8 AS longitude, p.coord_verified, p.address,
  p.typical_duration_min, p.activity_type, p.dress_code_hint, p.attribution, p.province_code,
  p.confidence::float8 AS confidence, p.source_dataset, p.source_release, p.fetched_at, p.coord_pileup,
  p.planning_facts, p.opening_hours, p.license`;
/** Same folding as foldName(). search_text keeps its punctuation, so it is only a prefilter. */
const foldSql = (value: string) =>
  `btrim(regexp_replace(lower(unaccent(${value})), '[^[:alnum:]]+', ' ', 'g'))`;
/**
 * Separators around a word of search_text. An explicit list, not a negated class: pg_trgm turns
 * only small classes into word-boundary trigrams, which is what keeps these searches on the index.
 */
const GAP = `[-[:space:],.;:/()&|+_'"*!?#@~=<>%$–—•·\\[\\]{}]`;

type Frame = readonly [number, number, number, number];
type Filters = {
  snapshot: string;
  release: string | null;
  codes: readonly string[];
  /** Also take sights that the catalogue files under another kind, told by their profile. */
  profiled?: boolean;
  regions?: readonly string[];
  frame?: Frame;
  /** Coordinate pile-ups stay off the map. */
  mapOnly?: boolean;
  /** Records whose source pin is wrong, with the location the active release gives them. */
  moved?: readonly MovedPlace[];
};
/** Kinds that stay what they are, however well known the place: food, drinks and lodging. */
const EVERYDAY: string[] = [...POI_SEARCH_CATEGORIES.restaurant, ...POI_SEARCH_CATEGORIES.cafe,
  ...POI_SEARCH_CATEGORIES.accommodation, ...POI_SEARCH_CATEGORIES.nightlife];
const inFrame = (frame: Frame, at: { latitude: number; longitude: number }) =>
  at.longitude >= frame[0] && at.longitude <= frame[2] && at.latitude >= frame[1] && at.latitude <= frame[3];
function filterSql(params: Params, f: Filters) {
  const moved = f.moved ?? [];
  // A moved record answers by its corrected place. Its few keys are listed next to the plain
  // condition, which therefore keeps using the coordinate index.
  const placed = (condition: string, here: (place: MovedPlace) => boolean) => {
    if (!moved.length) return condition;
    const keys = (inside: boolean) => params.add(moved.filter((m) => here(m) === inside).map((m) => m.wolfari_key));
    return `((${condition}) OR p.wolfari_key = ANY(${keys(true)}::text[])) AND p.wolfari_key <> ALL(${keys(false)}::text[])`;
  };
  const { regions, frame } = f;
  const inRegions = regions
    ? ` AND ${placed(dssCatalogScopeSql(regions, params.values.push([...regions])).replace(/^ AND /, ''),
        (m) => regions.includes(m.province_code))}` : '';
  const framed = frame
    ? ` AND ${placed(`p.latitude BETWEEN ${params.add(frame[1])} AND ${params.add(frame[3])}
    AND p.longitude BETWEEN ${params.add(frame[0])} AND ${params.add(frame[2])}`, (m) => inFrame(frame, m))}`
    : '';
  const pileups = !f.mapOnly ? '' : `\n    AND (NOT p.coord_pileup OR p.tier IN (1, 2, 3)${
    moved.length ? ` OR p.wolfari_key = ANY(${params.add(moved.map((m) => m.wolfari_key))}::text[])` : ''})`;
  const snapshot = params.add(f.snapshot);
  const kind = `p.category = ANY(${params.add([...f.codes])}::text[])`;
  const sights = f.profiled && f.release
    ? ` OR (p.category <> ALL(${params.add(EVERYDAY)}::text[]) AND p.wolfari_key IN (SELECT wolfari_key FROM poi_planning
      WHERE release_id = ${params.add(f.release)} AND main_key IS NULL AND priority >= 2))` : '';
  return `p.discoverable AND p.snapshot_id = ${snapshot}
    AND ${sights ? `(${kind}${sights})` : kind}${inRegions}${framed}${pileups}`;
}
/** Location of a record in SQL: the corrected one when the release has it, else the source pin. */
function locationSql(params: Params, moved: readonly MovedPlace[] = []) {
  if (!moved.length)
    return { join: '', latitude: 'p.latitude::float8', longitude: 'p.longitude::float8', province: 'p.province_code' };
  const list = params.add(JSON.stringify(moved.map(({ wolfari_key, latitude, longitude, province_code }) =>
    ({ wolfari_key, latitude, longitude, province_code }))));
  return {
    join: `LEFT JOIN jsonb_to_recordset(${list}::jsonb) AS moved(wolfari_key text, latitude float8, longitude float8, province_code text)
    ON moved.wolfari_key = p.wolfari_key`,
    latitude: 'coalesce(moved.latitude, p.latitude::float8)',
    longitude: 'coalesce(moved.longitude, p.longitude::float8)',
    province: 'coalesce(moved.province_code, p.province_code)',
  };
}
/** Decisions of the active release for the rows of `row`; a canonical record always has its entity. */
export function curationSql(params: Params, release: string | null, row: string) {
  if (!release)
    return {
      columns: `NULL::text AS explore_status, NULL::text AS role, NULL::text AS relation, NULL::text AS parent_id,
    NULL::text AS entity_id, false AS canonical, NULL::int AS priority`,
      joins: '',
      entity: 'NULL::text',
    };
  const id = params.add(release);
  const entity = `CASE WHEN m.relation = 'SAME' THEN m.entity_id ELSE own.entity_id END`;
  return {
    columns: `c.explore_status, c.role, m.relation, CASE WHEN m.relation = 'COMPONENT' THEN m.entity_id END AS parent_id,
    ${entity} AS entity_id, own.entity_id IS NOT NULL AS canonical, pl.priority`,
    joins: `LEFT JOIN poi_curation c ON c.release_id = ${id} AND c.wolfari_key = ${row}.wolfari_key
  LEFT JOIN poi_entity_members m ON m.release_id = ${id} AND m.wolfari_key = ${row}.wolfari_key
  LEFT JOIN poi_entities own ON own.release_id = ${id} AND own.canonical_key = ${row}.wolfari_key
  LEFT JOIN poi_planning pl ON pl.release_id = ${id} AND pl.wolfari_key = ${row}.wolfari_key AND pl.main_key IS NULL`,
    entity,
  };
}

/** One ranked record before the page is cut; wide columns are read only for the page. */
export type Candidate = {
  id: string;
  wolfari_key: string;
  tier: number;
  category: string;
  confidence: number;
  latitude: number;
  longitude: number;
  distance_m: number | null;
  explore_status: 'ELIGIBLE' | 'REVIEW' | 'EXCLUDED' | null;
  role: string | null;
  relation: string | null;
  parent_id: string | null;
  entity_id: string | null;
  canonical: boolean;
  /** Importance in the planning profile of the place, 5 is a must-see; null without a profile. */
  priority: number | null;
};
type NameCandidate = Candidate & {
  name_vi: string;
  name_en: string | null;
  aliases: string[];
  province_code: string | null;
  /** The address or name carries the district, ward or city typed in the query. */
  local_hit: boolean;
  entity_names: string[] | null;
  sim: number | null;
};
type NameHit = NameCandidate & LabelMatch & { band: number; fit: number };

type NameMode = 'words' | 'inside' | 'fuzzy';
/**
 * Candidates for a name. The index returns records holding every word of the query (without its
 * area) in the name or address, in any order and with any punctuation between them. A coarse order
 * keeps the best TEXT_POOL rows; rankNames() then applies the full rules to that short list.
 */
function nameSql(q: PlaceQuery, f: Filters, mode: NameMode, centre: Centre | null, everywhere = false) {
  const params = new Params();
  const at = locationSql(params, f.moved);
  // Two letters match a tenth of the catalogue: folding every name would take seconds. search_text
  // starts with the name, so its beginning is enough to choose the short list.
  const short = mode === 'words' && !q.area && q.core.join('').length <= 2;
  const core = params.add(q.core.join(' ')), whole = short ? '' : params.add(q.words);
  // The last word may still be being typed, unless an area was typed after it.
  const typing = q.core.length === q.words.length;
  const words = (column: string) =>
    mode === 'fuzzy'
      ? `${core}::text <% ${column}`
      : mode === 'inside'
        ? `${column} LIKE '%' || ${core}::text || '%'`
        : q.core.map((w, i) => `${column} ~ ${params.add(
            `(^|${GAP})${w}${typing && i === q.core.length - 1 ? '' : `(${GAP}|$)`}`)}`).join(' AND ');
  const local = q.area?.local.length
    ? `(' ' || ${foldSql("p.name_vi || ' ' || coalesce(p.address, '')")} || ' ' LIKE ANY (${
        params.add(q.area.local.map((name) => `% ${name} %`))}::text[]))`
    : 'false';
  const area = !q.area || everywhere ? '' : ` AND (l.whole OR ${
    q.area.codes.length ? `${at.province} = ANY(${params.add(q.area.codes)}::text[])` : local})`;
  const distance = centre
    ? distanceSql(at, `${params.add(centre.latitude)}::float8`, `${params.add(centre.longitude)}::float8`)
    : 'NULL::float8';
  const fit = q.types
    ? `CASE WHEN p.category = ANY(${params.add([...q.types])}::text[]) THEN 2
         WHEN p.category = ANY(${params.add([...POI_LANDMARK_CATEGORIES])}::text[]) THEN 1 ELSE 0 END`
    : `CASE WHEN p.category = ANY(${params.add([...POI_LANDMARK_CATEGORIES])}::text[]) THEN 1 ELSE 0 END`;
  const filters = filterSql(params, f);
  const kind = (n: string) => `CASE WHEN ${n} = array_to_string(${whole}::text[], ' ') OR ${n} = ${core} THEN 0
        WHEN strpos(' ' || ${n} || ' ', ' ' || ${core} || ' ') > 0 THEN 1
        WHEN string_to_array(${n}, ' ') @> string_to_array(${core}, ' ') THEN 2
        WHEN strpos(${n}, ${core}) > 0 THEN 3 ELSE 4 END`;
  // Nearly every record has one name. A subquery per row doubles the cost of a common word, so
  // other labels are expanded only for the few hundred records that have them.
  const others = `(p.name_en IS NOT NULL OR cardinality(p.aliases) > 0)`;
  const label = (value: string) => `CASE WHEN ${others} THEN (SELECT ${value}
      FROM (SELECT ${foldSql('name')} AS n FROM unnest(ARRAY[p.name_en::text] || p.aliases) AS labels(name)
        WHERE name IS NOT NULL OFFSET 0) folded) END`;
  const from = short
    ? `CROSS JOIN LATERAL (SELECT CASE WHEN starts_with(p.search_text, ${core} || ' ') THEN 0
      WHEN starts_with(p.search_text, ${core}) THEN 1 ELSE 2 END AS kind, 0 AS size, true AS whole, NULL::float4 AS sim) l`
    : `CROSS JOIN LATERAL (SELECT ${foldSql('p.name_vi')} AS n OFFSET 0) name_vi
    CROSS JOIN LATERAL (SELECT LEAST(${kind('name_vi.n')}, ${label(`min(${kind('n')})`)}) AS kind,
      length(name_vi.n) AS size, (${others} OR string_to_array(name_vi.n, ' ') @> ${whole}::text[]) AS whole,
      ${mode === 'fuzzy' ? `GREATEST(word_similarity(${core}, name_vi.n), ${label(`max(word_similarity(${core}, n))`)})` : 'NULL::float4'} AS sim
      OFFSET 0) l`;
  const columns = `p.id, l.kind, l.sim::float8 AS sim, ${local} AS local_hit, ${distance} AS distance_m`;
  const order = mode === 'fuzzy'
    ? 'sim DESC, fit DESC, distance_m, confidence DESC, wolfari_key'
    : short ? 'golden DESC, kind, fit DESC, distance_m, confidence DESC, wolfari_key'
    : q.generic
      ? 'fit DESC, golden DESC, local_hit DESC, distance_m, kind, confidence DESC, wolfari_key'
      : '(kind = 0) DESC, fit DESC, local_hit DESC, golden DESC, kind, distance_m, size, confidence DESC, wolfari_key';
  const curation = curationSql(params, f.release, 'p');
  // Other names of an entity may be missing from every catalogue record (Hồ Hoàn Kiếm ↔ Hồ Gươm).
  const entities = f.release && mode !== 'fuzzy' ? `
  UNION
  SELECT id, sim, local_hit, distance_m FROM (
    WITH named AS MATERIALIZED (
      SELECT entity_id, canonical_key FROM poi_entities
      WHERE release_id = ${params.add(f.release)} AND ${words('search_text')} LIMIT ${TEXT_POOL}
    ), keys AS (
      SELECT canonical_key AS wolfari_key FROM named
      UNION SELECT m.wolfari_key FROM named n JOIN poi_entity_members m
        ON m.release_id = ${params.add(f.release)} AND m.entity_id = n.entity_id AND m.relation = 'SAME'
    )
    SELECT ${columns.replace('l.kind, l.sim::float8', 'NULL::float8')}
    FROM keys k JOIN pois p ON p.wolfari_key = k.wolfari_key ${at.join}
    WHERE ${filters} LIMIT ${TEXT_POOL}
  ) by_entity` : '';
  const sql = `WITH best AS MATERIALIZED (
  SELECT id, sim, local_hit, distance_m FROM (
    SELECT ${columns}, l.size, p.tier IN (1, 2, 3) AS golden, ${fit} AS fit, p.confidence, p.wolfari_key
    FROM pois p ${at.join} ${from}
    WHERE ${filters}
      AND ${words('p.search_text')}${area}
  ) hit
  ORDER BY ${order}
  LIMIT ${TEXT_POOL}
), found AS (
  SELECT id, sim, local_hit, distance_m FROM best${entities}
)
SELECT p.id, p.wolfari_key, p.tier, p.category, p.confidence::float8 AS confidence, ${at.latitude} AS latitude,
  ${at.longitude} AS longitude, p.name_vi, p.name_en, p.aliases, ${at.province} AS province_code,
  b.sim, b.local_hit, b.distance_m, ${curation.columns},
  ${f.release ? `CASE WHEN e.entity_id IS NOT NULL THEN
    ARRAY[e.name_vi::text, e.name_en::text] || e.aliases || string_to_array(e.search_text, ' | ') END` : 'NULL::text[]'} AS entity_names
FROM found b JOIN pois p ON p.id = b.id ${at.join}
  ${curation.joins}
  ${f.release ? `LEFT JOIN poi_entities e ON e.release_id = ${params.add(f.release)} AND e.entity_id = ${curation.entity}` : ''}`;
  return { sql, values: params.values };
}

/** Place filed as a sight that curation found to be a business, or not worth showing as one. */
const notASight = (p: Candidate) =>
  p.explore_status === 'EXCLUDED' || ((p.role === 'SERVICE' || p.role === 'ACCESS') && p.explore_status !== 'ELIGIBLE');
const curationRank = (p: Candidate) =>
  p.explore_status === 'ELIGIBLE' ? 0 : p.explore_status === null ? 1 : 2;
const LANDMARK = new Set<string>(POI_LANDMARK_CATEGORIES);
const golden = (p: Candidate) => (p.tier <= 3 ? 0 : 1);
/** A place people travel for: golden, or one that the team's profile marks as a main sight. */
const wellKnown = (p: Candidate) => p.tier <= 3 || (p.priority ?? 0) >= 4;
/** A post office or a market hall that people visit, filed as a service or a shop. */
const profiledSight = (p: Candidate) => (p.priority ?? 0) >= 2 && !EVERYDAY.includes(p.category);

/**
 * Bands of a name search, best first:
 * 0 the place itself: exact name and a fitting kind, or a fitting well-known place whose name holds the query;
 * 1 exact name of another kind, or a fitting place whose name is mostly the query;
 * 2 fitting places that only mention the name; 3 other businesses that mention it;
 * 4 the last word is still being typed; 5 the address answers, not the name; 6 similar spelling.
 */
function band(q: PlaceQuery, p: NameCandidate, m: LabelMatch, fit: number): number {
  if (m.match === NAME_MATCH.SIMILAR) return 6;
  if (m.match === NAME_MATCH.ADDRESS) return 5;
  if (m.match >= NAME_MATCH.TYPING) return 4;
  if (q.generic && (q.core.length === q.words.length || m.match === NAME_MATCH.EXACT_IN_AREA))
    return fit === 2 ? (q.area ? 1 : 0) : fit === 1 ? 2 : 3;
  if (m.accents) {
    if (m.match <= NAME_MATCH.EXACT_IN_AREA) return fit ? 0 : 1;
    if (fit && wellKnown(p) && (m.match === NAME_MATCH.PHRASE || m.match === NAME_MATCH.AREA_PHRASE)) return 0;
  }
  if (!fit) return 3;
  return m.coverage >= 0.4 && m.accents && !(q.generic && m.match >= NAME_MATCH.AREA_PHRASE) ? 1 : 2;
}
/**
 * A proper name carried mostly by one kind of business and by no sight of exactly that name is a
 * chain ("Highlands", "Circle K"): that kind then counts as the kind asked for.
 */
function chainKind(hits: readonly { row: NameCandidate; best: LabelMatch }[]): readonly string[] | null {
  const counts = new Map<string, number>();
  let total = 0;
  for (const { row, best } of hits) {
    if (!best.leads || best.match > NAME_MATCH.PHRASE) continue;
    if (LANDMARK.has(row.category) && best.match <= NAME_MATCH.EXACT_IN_AREA) return null;
    counts.set(row.category, (counts.get(row.category) ?? 0) + 1);
    total++;
  }
  const [top] = [...counts].sort((a, b) => b[1] - a[1]);
  return top && top[1] >= 3 && top[1] / total >= 0.6 && !LANDMARK.has(top[0]) ? [top[0]] : null;
}
/**
 * Small worship places share their names with villages and shops ("Bình An", "Phước Lâm"). The ones
 * curation left out answer only when the query asks for a worship place, is exactly their name, or
 * has too few other answers; then they come last.
 */
function quietWorship(q: PlaceQuery, hits: NameHit[]): NameHit[] {
  if (asksForWorship(q)) return hits;
  const quiet = new Set(hits.filter((hit) => hit.explore_status === 'EXCLUDED' &&
    hit.match > NAME_MATCH.EXACT_IN_AREA && isWorshipPlace(hit.category, hit.name_vi)));
  if (!quiet.size) return hits;
  const others = hits.filter((hit) => !quiet.has(hit));
  return others.filter((hit) => hit.match < NAME_MATCH.INSIDE_WORD).length >= THIN_ANSWER ? others : [...others, ...quiet];
}
function rankNames(q: PlaceQuery, rows: readonly NameCandidate[], namesOnly: boolean, everywhere = false): NameHit[] {
  const matched = rows.flatMap((row) => {
    const inArea = everywhere || !q.area || (q.area.codes.length
      ? q.area.codes.includes(row.province_code ?? '')
      : row.local_hit);
    if (row.sim !== null)
      return [{ row, best: { match: NAME_MATCH.SIMILAR, coverage: row.sim, leads: false, accents: true } }];
    let best: LabelMatch | null = null;
    for (const label of [row.name_vi, row.name_en, ...row.aliases, ...(row.entity_names ?? [])]) {
      if (!label) continue;
      const m = matchLabel(q, label, row.province_code, inArea);
      if (!best || m.match < best.match || (m.match === best.match &&
        (Number(m.accents) - Number(best.accents) || m.coverage - best.coverage) > 0)) best = m;
    }
    return best && (best.match !== NAME_MATCH.ADDRESS || (!namesOnly && inArea)) ? [{ row, best }] : [];
  });
  const kinds = q.types ?? chainKind(matched);
  const hits = matched.flatMap(({ row, best }): NameHit[] => {
    const fit = notASight(row) && LANDMARK.has(row.category) ? 0
      : Math.max(categoryFit(kinds, row.category, row.name_vi), profiledSight(row) ? 1 : 0);
    // "Sân bay Đà Nẵng" also lists other airports there, but not a sight that has the word.
    if (q.generic && (best.match === NAME_MATCH.AREA_PHRASE || best.match === NAME_MATCH.AREA_WORDS) && fit < 2) return [];
    return [{ ...row, ...best, fit, band: band(q, row, best, fit) }];
  });
  const exact = (p: NameHit) => (q.generic ? 0 : Math.min(p.match, NAME_MATCH.PHRASE));
  // Band 1: a profiled place first, since it may carry the name only through its duplicates ("Sân bay
  // Đà Nẵng"); then a fitting place that starts with the name ("Văn Miếu Quốc Tử Giám"), then the
  // exact name of another business, then fitting places that carry the name further on.
  const second = (p: NameHit) => (p.fit && p.leads ? 0 : p.match <= NAME_MATCH.EXACT_IN_AREA ? 1 : 2);
  const phrase = (p: NameHit) => (q.generic ? 0 : p.match);
  const share = (p: NameHit) => (q.generic ? 0 : p.coverage >= 0.75 ? 0 : p.coverage >= 0.4 ? 1 : 2);
  return quietWorship(q, hits.sort((a, b) =>
    a.band - b.band ||
    (a.band === 1 ? Number(b.priority !== null) - Number(a.priority !== null) || second(a) - second(b) : 0) ||
    exact(a) - exact(b) ||
    b.fit - a.fit ||
    curationRank(a) - curationRank(b) ||
    golden(a) - golden(b) ||
    (b.priority ?? 0) - (a.priority ?? 0) ||
    Number(b.local_hit) - Number(a.local_hit) ||
    Number(b.leads) - Number(a.leads) ||
    phrase(a) - phrase(b) ||
    share(a) - share(b) ||
    (a.distance_m ?? 0) - (b.distance_m ?? 0) ||
    b.confidence - a.confidence ||
    (a.wolfari_key < b.wolfari_key ? -1 : 1)));
}

/** Map frame or radius without text. EXCLUDED records and access points never enter the list. */
function browseSql(f: Filters, centre: Centre, radius: number | null) {
  const params = new Params();
  const at = locationSql(params, f.moved);
  const distance = distanceSql(at, `${params.add(centre.latitude)}::float8`, `${params.add(centre.longitude)}::float8`);
  const filters = filterSql(params, f);
  const curation = curationSql(params, f.release, 'p');
  const within = radius === null ? '' : ` AND ${distance} <= ${params.add(radius)}`;
  const kept = f.release
    ? ` AND c.explore_status IS DISTINCT FROM 'EXCLUDED' AND m.relation IS DISTINCT FROM 'ACCESS_POINT'` : '';
  const order = f.release
    ? `(c.explore_status IS NOT DISTINCT FROM 'REVIEW'), p.tier, (c.explore_status IS DISTINCT FROM 'ELIGIBLE'),
    (m.relation IS NOT DISTINCT FROM 'COMPONENT')` : 'p.tier';
  const sql = `SELECT p.id, p.wolfari_key, p.tier, p.category, p.confidence::float8 AS confidence,
    ${at.latitude} AS latitude, ${at.longitude} AS longitude, ${distance} AS distance_m, ${curation.columns}
  FROM pois p ${at.join}
  ${curation.joins}
  WHERE ${filters}${within}${kept}
  ORDER BY ${order}, ${radius === null ? 'p.confidence DESC' : 'distance_m'}, p.wolfari_key
  LIMIT ${BROWSE_POOL + 1}`;
  return { sql, values: params.values };
}

type Card<T extends Candidate> = { row: T; keys: string[] };
/**
 * One card per entity at the place of its best record. The canonical record speaks for the
 * entity whenever it passed the same filters. Components wait for their parent.
 */
export function mergeEntities<T extends Candidate>(rows: readonly T[]): Card<T>[] {
  const cards: Card<T>[] = [];
  const byEntity = new Map<string, Card<T>>();
  const waiting = new Map<string, Card<T>[]>();
  const parents = new Set(rows.flatMap((row) => (row.entity_id ? [row.entity_id] : [])));
  for (const row of rows) {
    const known = row.entity_id ? byEntity.get(row.entity_id) : undefined;
    if (known) {
      known.keys.push(row.wolfari_key);
      if (row.canonical && !known.row.canonical) known.row = row;
      continue;
    }
    const card: Card<T> = { row, keys: [row.wolfari_key] };
    if (row.entity_id) byEntity.set(row.entity_id, card);
    const parent = row.parent_id;
    if (parent && parents.has(parent) && !byEntity.has(parent)) {
      waiting.set(parent, [...(waiting.get(parent) ?? []), card]);
      continue;
    }
    cards.push(card);
    if (row.entity_id) cards.push(...(waiting.get(row.entity_id) ?? []));
  }
  return cards;
}
/** At most this many cards of one category in a row of ten while the frame has other kinds. */
const SAME_CATEGORY = 3;
const VARIETY_WINDOW = 10;
/** Spreads categories inside each run of equally ranked cards; golden order is left as curated. */
export function spreadCategories<T extends Candidate>(cards: readonly Card<T>[]): Card<T>[] {
  const group = ({ row }: Card<T>) => `${row.explore_status === 'REVIEW'}:${row.tier}:${row.explore_status === 'ELIGIBLE'}`;
  const out: Card<T>[] = [];
  for (let start = 0; start < cards.length; ) {
    let end = start;
    while (end < cards.length && group(cards[end]!) === group(cards[start]!)) end++;
    const rest = cards.slice(start, end);
    start = end;
    if (rest[0]!.row.tier <= 3) {
      out.push(...rest);
      continue;
    }
    while (rest.length) {
      const recent = out.slice(-(VARIETY_WINDOW - 1)).map(({ row }) => row.category);
      const next = rest.findIndex(({ row }) => recent.filter((c) => c === row.category).length < SAME_CATEGORY);
      out.push(...rest.splice(Math.max(next, 0), 1));
    }
  }
  return out;
}

type Centre = { latitude: number; longitude: number };
export interface CatalogQuery {
  scope?: 'viewport' | 'nationwide';
  query: string;
  /** Both present, or both absent when no position is known. Never a made-up default. */
  latitude?: number;
  longitude?: number;
  radius: number;
  /** Taxonomy codes to search (already resolved from the public category groups). */
  codes: readonly string[];
  /**
   * The caller chose no group: codes that a name may turn to when it says so ("Cộng cà phê"), or
   * when `codes` do not hold the place it names ("Bánh mì Phượng"). Browsing never uses them.
   */
  otherCodes?: readonly string[];
  dssRegions?: readonly string[];
  limit?: number;
  /** Map frame [minLon, minLat, maxLon, maxLat]. Only explicit viewport keeps the text. */
  bbox?: Frame;
  /** Catalogue keys already saved in the trip; their whole entity is left out. */
  exclude?: readonly string[];
  cursor?: string;
}
/** Area really searched, for "Đang tìm quanh …". */
export type SearchedArea = {
  kind: 'AROUND' | 'FRAME' | 'NATIONWIDE';
  latitude?: number;
  longitude?: number;
  radius_m?: number;
  /** A search around a point found too little there and continued nationwide. */
  widened: boolean;
};
export type SearchSuggestion = {
  reason: 'OTHER_GROUP' | 'OTHER_AREA' | 'SIMILAR_NAME';
  category_group?: string;
  province_code?: string;
  name?: string;
  /** Matching records found there; at least this many. */
  count: number;
};
export interface CatalogResult {
  snapshot: ActiveSnapshot | null;
  release: string | null;
  rows: CatalogPoi[];
  /** Matches left out because the trip already has them; read only for a thin answer. */
  saved: CatalogPoi[];
  /** Map frame only: more records match than this page shows. */
  truncated: boolean;
  next_cursor: string | null;
  area: SearchedArea | null;
  /** Why an empty name search is empty, and what would find something. */
  suggestions: SearchSuggestion[];
  /** Cards whose name or address answers the query, on every page. */
  matches: number;
}
export const EMPTY_RESULT: CatalogResult = Object.freeze({
  snapshot: null, release: null, rows: [], saved: [], truncated: false, next_cursor: null, area: null, suggestions: [], matches: 0,
});
/** The list behind a cursor changed (new snapshot, release or search). */
export class StaleCursorError extends Error {
  constructor() {
    super('PLACES_CURSOR_STALE');
  }
}

/** Degrees of latitude/longitude spanned by `meters` around a latitude. */
function box({ latitude, longitude }: Centre, meters: number): Frame {
  const dLat = meters / 111320;
  const dLon = meters / (111320 * Math.max(Math.cos((latitude * Math.PI) / 180), 0.01));
  return [longitude - dLon, latitude - dLat, longitude + dLon, latitude + dLat];
}
/** A record whose source pin is wrong, with the location a release gives it. */
export type MovedPlace = {
  wolfari_key: string; latitude: number; longitude: number; province_code: string; address: string;
};
type ActiveRelease = { id: string | null; moved: readonly MovedPlace[] };
/** Decisions are optional: before V011, or with no active release, search works without them. */
export async function activeRelease(db: Queryable, snapshot: string): Promise<ActiveRelease> {
  try {
    const { rows } = await db.query<{ id: string; moved: MovedPlace[] | null }>(
      `SELECT id, manifest->'moved' AS moved FROM poi_curation_releases
       WHERE snapshot_id = $1 AND is_active LIMIT 1`, [snapshot]);
    return { id: rows[0]?.id ?? null, moved: rows[0]?.moved ?? [] };
  } catch {
    return { id: null, moved: [] };
  }
}

export async function searchCatalog(db: Queryable, input: CatalogQuery, signal?: AbortSignal): Promise<CatalogResult> {
  signal?.throwIfAborted();
  if (!input.codes.length) return EMPTY_RESULT;
  const text = input.query.replace(/\s+/g, ' ').trim();
  const viewport = input.scope === 'viewport';
  if ((viewport && !input.bbox) || (input.scope === 'nationwide' && (!text || input.bbox)))
    throw new Error('VALIDATION_FAILED');
  const snapshot = await activeSnapshot(db);
  signal?.throwIfAborted();
  if (!snapshot) return EMPTY_RESULT;
  const release = await activeRelease(db, snapshot.id);
  signal?.throwIfAborted();
  try {
    return await run(db, input, text, snapshot, release, signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (!release.id || error instanceof StaleCursorError) throw error;
    return run(db, input, text, snapshot, { id: null, moved: [] }, signal);
  }
}

async function run(
  db: Queryable, input: CatalogQuery, text: string, snapshot: ActiveSnapshot, { id: release, moved }: ActiveRelease, signal?: AbortSignal,
): Promise<CatalogResult> {
  const viewport = input.scope === 'viewport';
  const limit = viewport
    ? Math.min(input.limit ?? VIEWPORT_LIMIT, VIEWPORT_LIMIT)
    : Math.min(input.limit ?? (input.bbox ? DEFAULT_BBOX_LIMIT : DEFAULT_LIMIT), MAX_LIMIT);
  const centre = !input.scope && !input.bbox && input.latitude !== undefined && input.longitude !== undefined
    ? { latitude: input.latitude, longitude: input.longitude } : null;
  const tag = createHash('sha256').update(JSON.stringify([snapshot.id, release, input.scope, text, centre,
    input.radius, input.codes, input.otherCodes, input.dssRegions, input.bbox])).digest('base64url').slice(0, 12);
  const offset = input.cursor === undefined ? 0 : readCursor(input.cursor, tag);
  const byName = Boolean(text && (input.scope || !input.bbox));
  const filters: Filters = {
    snapshot: snapshot.id, release, codes: input.codes, profiled: byName && Boolean(input.otherCodes),
    regions: input.dssRegions, frame: input.bbox, mapOnly: !!input.bbox, moved,
  };
  const query = parsePlaceQuery(text);
  const byGroup = () => findNames(db, query, filters, centre, Boolean(input.scope), signal);
  const otherKind = query.types !== null && !query.types.some((code) => input.codes.includes(code));
  let found = !byName ? await browse(db, input, filters, signal) : otherKind && input.otherCodes ? null : await byGroup();
  // Two letters name nothing yet, and reading every kind of business for them is slow.
  if (!found || (byName && input.otherCodes && !found.named && query.core.join('').length > 2)) {
    signal?.throwIfAborted();
    // The kind named by the query is searched even outside the default groups (a mall, a spa).
    filters.codes = [...new Set([...input.codes, ...input.otherCodes!, ...(query.types ?? [])])];
    found = await byGroup();
  }
  signal?.throwIfAborted();

  // Saved places leave the list before the limit. The cursor counts positions in the full list, so
  // saving a place between two pages neither repeats nor skips another one.
  const saved = await excludedKeys(db, input.exclude, release);
  signal?.throwIfAborted();
  const isSaved = ({ row }: Card<Candidate>) =>
    saved.keys.has(row.wolfari_key) || Boolean(row.entity_id && saved.entities.has(row.entity_id));
  const page: Card<Candidate>[] = [];
  let next = offset;
  for (; next < found.cards.length && page.length < limit; next++) {
    const card = found.cards[next]!;
    if (!isSaved(card)) page.push(card);
  }
  const more = found.cards.slice(next).some((card) => !isSaved(card));
  // Browsing around a point promises its radius, which a merged record must keep.
  const within = byName || input.bbox ? undefined
    : { latitude: input.latitude!, longitude: input.longitude!, radius: input.radius };
  const rows = await readPage(db, page, filters, snapshot, within);
  // Another provider tops up a thin answer and must not offer a saved place again.
  const savedRows = found.cards.length < THIN_ANSWER
    ? await readPage(db, found.cards.filter(isSaved), filters, snapshot, within) : [];
  signal?.throwIfAborted();
  const suggestions = byName && !found.cards.length
    ? await suggest(db, query, filters, signal) : [];
  return {
    snapshot, release, rows, saved: savedRows,
    truncated: Boolean(input.bbox) && (more || found.capped),
    next_cursor: more ? writeCursor(tag, next) : null,
    area: found.area,
    suggestions,
    matches: found.cards.length,
  };
}

/**
 * The best local match is what was asked for, not something that borrows its name. One word
 * ("phở", "ca") names no place in particular, so the nearby answer stands.
 */
const isThePlace = (q: PlaceQuery, hit: NameHit) =>
  hit.band === 0 || (hit.band === 1 && q.core.length === 1) || (hit.band === 1 && hit.fit > 0 && (wellKnown(hit) || hit.role === 'DESTINATION'));
/** `named`: the first card is the place that the query names. */
type Found = { cards: Card<Candidate>[]; area: SearchedArea; capped: boolean; named?: boolean };
async function findNames(
  db: Queryable, q: PlaceQuery, filters: Filters, centre: Centre | null, namesOnly: boolean, signal?: AbortSignal,
): Promise<Found> {
  const area: SearchedArea = centre
    ? { kind: 'AROUND', ...centre, radius_m: LOCAL_TEXT_RADIUS_M, widened: false }
    : { kind: filters.frame ? 'FRAME' : 'NATIONWIDE', widened: false };
  if (!q.core.length) return { cards: [], area, capped: false };
  const rows = new Map<string, NameCandidate>();
  let hits: NameHit[] = [];
  const add = async (mode: NameMode, scope: Filters) => {
    signal?.throwIfAborted();
    for (const row of await readNames(db, q, scope, mode, centre)) if (!rows.has(row.id)) rows.set(row.id, row);
    hits = rankNames(q, [...rows.values()], namesOnly);
  };
  const named = () => hits.filter((hit) => hit.match < NAME_MATCH.INSIDE_WORD);
  // Near a known point the local answer is enough only when it is the place itself: a shop named
  // after a lake elsewhere, or a guesthouse called "Bà Nà Hills" in Hà Nội, must not stop the search.
  if (centre) {
    await add('words', { ...filters, frame: box(centre, LOCAL_TEXT_RADIUS_M) });
    if (!(named().length >= 3 && isThePlace(q, hits[0]!))) {
      area.widened = true;
      await add('words', filters);
    }
  } else await add('words', filters);
  if (!named().length && q.core.join(' ').length >= 3) await add('inside', filters);
  if (!namesOnly && !hits.length) await add('fuzzy', filters);
  // A nationwide search for "Huế" should show sights in Huế before a street called
  // "Nguyễn Huệ" elsewhere. Keep the other matches, and order before pagination.
  if (namesOnly && !filters.frame && !filters.regions && q.preferredProvince) {
    const preferred = (hit: NameHit) =>
      Number(hit.province_code === q.preferredProvince && hit.match < NAME_MATCH.TYPING);
    hits.sort((a, b) => preferred(b) - preferred(a));
  }
  return { cards: mergeEntities(hits), area, capped: rows.size >= TEXT_POOL, named: hits.length > 0 && isThePlace(q, hits[0]!) };
}
/** Fuzzy fallback threshold: 0.6 (default) pulls ~100k GIN candidates for short common words. */
export const FUZZY_WORD_SIMILARITY = 0.7;
async function readNames(
  db: Queryable, q: PlaceQuery, filters: Filters, mode: NameMode, centre: Centre | null, everywhere = false,
): Promise<NameCandidate[]> {
  const { sql, values } = nameSql(q, filters, mode, centre, everywhere);
  if (mode !== 'fuzzy' || !db.withTransaction) return (await db.query<NameCandidate>(sql, values)).rows;
  // Stricter threshold for this statement only.
  const rows = await db.withTransaction(async (client) => {
    await client.query(`SET LOCAL pg_trgm.word_similarity_threshold = ${FUZZY_WORD_SIMILARITY}`);
    return (await client.query<NameCandidate>(sql, values)).rows;
  });
  return rows.filter((row) => (row.sim ?? 0) >= FUZZY_WORD_SIMILARITY);
}
async function browse(db: Queryable, input: CatalogQuery, filters: Filters, signal?: AbortSignal): Promise<Found> {
  signal?.throwIfAborted();
  const { bbox } = input;
  const around = { latitude: input.latitude!, longitude: input.longitude! };
  const query = bbox
    ? browseSql(filters, { latitude: (bbox[1] + bbox[3]) / 2, longitude: (bbox[0] + bbox[2]) / 2 }, null)
    : browseSql({ ...filters, frame: box(around, input.radius) }, around, input.radius);
  const { rows } = await db.query<Candidate>(query.sql, query.values);
  const merged = mergeEntities(rows.slice(0, BROWSE_POOL));
  return {
    cards: bbox ? spreadCategories(merged) : merged,
    area: bbox ? { kind: 'FRAME', widened: false } : { kind: 'AROUND', ...around, radius_m: input.radius, widened: false },
    capped: rows.length > BROWSE_POOL,
  };
}

function writeCursor(tag: string, offset: number) {
  return Buffer.from(`${tag}.${offset}`).toString('base64url');
}
function readCursor(cursor: string, tag: string): number {
  const match = /^([\w-]{12})\.(\d{1,4})$/.exec(Buffer.from(cursor, 'base64url').toString('latin1'));
  if (!match) throw new Error('VALIDATION_FAILED');
  if (match[1] !== tag) throw new StaleCursorError();
  return Number(match[2]);
}
export async function excludedKeys(db: Queryable, exclude: readonly string[] | undefined, release: string | null) {
  const keys = new Set(exclude), entities = new Set<string>();
  if (keys.size && release) {
    const { rows } = await db.query<{ entity_id: string }>(
      `SELECT entity_id FROM poi_entity_members
         WHERE release_id = $1 AND wolfari_key = ANY($2::text[]) AND relation = 'SAME'
       UNION SELECT entity_id FROM poi_entities WHERE release_id = $1 AND canonical_key = ANY($2::text[])`,
      [release, [...keys]]);
    for (const row of rows) entities.add(row.entity_id);
  }
  return { keys, entities };
}
/** Fewer matching cards than this lets another provider add results. */
export const THIN_ANSWER = 3;
/**
 * Wide columns of the page. A merged card shows its canonical record when that passes the filters
 * and, when browsing around a point, lies within the radius.
 */
export async function readPage(
  db: Queryable, page: readonly Card<Candidate>[], filters: Filters, snapshot: ActiveSnapshot,
  within?: Centre & { radius: number },
): Promise<CatalogPoi[]> {
  if (!page.length) return [];
  type Entity = { entity_id: string; canonical_key: string; name_vi: string; merged_count: number };
  const entities = new Map<string, Entity>();
  const ids = page.flatMap(({ row }) => (row.entity_id ? [row.entity_id] : []));
  if (filters.release && ids.length) {
    const { rows } = await db.query<Entity>(
      `SELECT e.entity_id, e.canonical_key, e.name_vi, (SELECT count(*) FROM (
           SELECT m.wolfari_key FROM poi_entity_members m
           WHERE m.release_id = e.release_id AND m.entity_id = e.entity_id AND m.relation = 'SAME'
           UNION SELECT e.canonical_key) same)::int AS merged_count
       FROM poi_entities e WHERE e.release_id = $1 AND e.entity_id = ANY($2::text[])`,
      [filters.release, ids]);
    for (const row of rows) entities.set(row.entity_id, row);
  }
  const wanted = page.map(({ row }) => {
    const canonical = row.canonical ? undefined : entities.get(row.entity_id ?? '')?.canonical_key;
    return { row, keys: canonical ? [canonical, row.wolfari_key] : [row.wolfari_key] };
  });
  const params = new Params();
  const where = filterSql(params, filters);
  const { rows } = await db.query<Omit<CatalogPoi, 'snapshot_at' | 'distance_m'>>(
    `SELECT ${COLUMNS} FROM pois p WHERE ${where} AND p.wolfari_key = ANY(${params.add(wanted.flatMap((w) => w.keys))}::text[])`,
    params.values);
  const moved = new Map(filters.moved?.map((place) => [place.wolfari_key, place]));
  // Facts recorded for the wrong pin are rebuilt from the corrected one by catalogSnapshot().
  const byKey = new Map(rows.map((row) => {
    const place = moved.get(row.wolfari_key);
    return [row.wolfari_key, place ? { ...row, ...place, coord_pileup: false, planning_facts: null } : row];
  }));
  return wanted.flatMap(({ row, keys }) => {
    const poi = keys.map((key) => byKey.get(key)).find((found) => found && (!within || found.wolfari_key === row.wolfari_key ||
      distanceMeters(within.latitude, within.longitude, found.latitude, found.longitude) <= within.radius));
    if (!poi) return [];
    // The canonical record speaks for its entity, whose reviewed name replaces a foreign or cluttered one.
    const entity = entities.get(row.entity_id ?? '');
    const named = entity?.canonical_key === poi.wolfari_key && entity.name_vi && entity.name_vi !== poi.name_vi
      ? { name_vi: entity.name_vi, aliases: [...poi.aliases, poi.name_vi] } : {};
    return [{
      ...poi,
      ...named,
      snapshot_version: snapshot.version,
      snapshot_at: snapshot.created_at,
      distance_m: row.distance_m,
      ...(row.entity_id ? { entity_id: row.entity_id, merged_count: entities.get(row.entity_id)?.merged_count ?? 1 } : {}),
      ...(row.role ? { curation_role: row.role } : {}),
    } as CatalogPoi];
  });
}

export const ALL_CODES = Object.values(POI_SEARCH_CATEGORIES).flat() as string[];
const SUGGESTIONS = 3;
/** Runs only for an empty name search; the reader decides whether to follow a suggestion. */
async function suggest(db: Queryable, q: PlaceQuery, filters: Filters, signal?: AbortSignal): Promise<SearchSuggestion[]> {
  if (!q.core.length) return [];
  const { frame } = filters;
  const everywhere: Filters = { ...filters, codes: ALL_CODES, regions: undefined, frame: undefined, mapOnly: false };
  try {
    const limited = filters.codes.length < ALL_CODES.length || frame || filters.regions || q.area;
    const cards = limited
      ? mergeEntities(rankNames(q, await readNames(db, q, everywhere, 'words', null, true), true, true)) : [];
    const inArea = ({ row }: Card<NameHit>) =>
      (!frame || inFrame(frame, row)) &&
      (!filters.regions || filters.regions.includes(row.province_code ?? '')) &&
      (!q.area || (q.area.codes.length ? q.area.codes.includes(row.province_code ?? '') : row.local_hit));
    const inGroup = ({ row }: Card<NameHit>) => filters.codes.includes(row.category);
    const count = (list: Card<NameHit>[], key: (card: Card<NameHit>) => string | null) => {
      const counts = new Map<string, number>();
      for (const card of list) {
        const value = key(card);
        if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
      }
      return [...counts].slice(0, SUGGESTIONS);
    };
    const groups = count(cards.filter((card) => inArea(card) && !inGroup(card)), ({ row }) => poiCategoryGroup(row.category));
    // A named area is what the reader wants; other areas matter only when it has nothing.
    const outside = q.area && groups.length ? [] : cards.filter((card) => !inArea(card));
    const areas = count(outside.some(inGroup) ? outside.filter(inGroup) : outside, ({ row }) => row.province_code);
    if (groups.length || areas.length)
      return [
        ...groups.map(([category_group, n]) => ({ reason: 'OTHER_GROUP' as const, category_group, count: n })),
        ...areas.map(([province_code, n]) => ({ reason: 'OTHER_AREA' as const, province_code, count: n })),
      ];
    signal?.throwIfAborted();
    const similar = rankNames(q, await readNames(db, q, everywhere, 'fuzzy', null, true), true, true);
    const names = new Map(similar.map((hit) => [foldName(hit.name_vi), hit.name_vi]));
    const extra = (name: string) => Math.abs(name.split(' ').length - q.words.length);
    return [...names].sort(([a], [b]) => extra(a) - extra(b)).slice(0, SUGGESTIONS)
      .map(([, name]) => ({ reason: 'SIMILAR_NAME', name, count: 1 }));
  } catch {
    signal?.throwIfAborted();
    return [];
  }
}

/** One record of the active snapshot by its key, for a fresh card and selection token. */
export async function readCatalogPlace(db: Queryable, key: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const snapshot = await activeSnapshot(db);
  signal?.throwIfAborted();
  if (!snapshot) return { snapshot: null, release: null, poi: null };
  const release = await activeRelease(db, snapshot.id);
  signal?.throwIfAborted();
  const read = async ({ id, moved }: ActiveRelease) => {
    const params = new Params();
    const curation = curationSql(params, id, 'p');
    const { rows } = await db.query<Candidate>(
      `SELECT p.id, p.wolfari_key, p.tier, p.category, p.confidence::float8 AS confidence, p.latitude::float8 AS latitude,
         p.longitude::float8 AS longitude, NULL::float8 AS distance_m, ${curation.columns}
       FROM pois p ${curation.joins}
       WHERE p.discoverable AND p.snapshot_id = ${params.add(snapshot.id)} AND p.wolfari_key = ${params.add(key)}`,
      params.values);
    // The caller asked for this very record, so it is never swapped for the canonical one.
    const page = rows.map((row) => ({ row: { ...row, canonical: true }, keys: [row.wolfari_key] }));
    return (await readPage(db, page, { snapshot: snapshot.id, release: id, codes: ALL_CODES, moved }, snapshot))[0] ?? null;
  };
  try {
    return { snapshot, release: release.id, poi: await read(release) };
  } catch (error) {
    signal?.throwIfAborted();
    if (!release.id) throw error;
    return { snapshot, release: null, poi: await read({ id: null, moved: [] }) };
  }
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
