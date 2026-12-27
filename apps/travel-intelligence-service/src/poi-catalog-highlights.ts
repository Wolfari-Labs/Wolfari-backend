import { POI_SEARCH_CATEGORIES, type PlaceSearchCategory } from '@wolfari/common';
import {
  ALL_CODES,
  Params,
  activeRelease,
  activeSnapshot,
  curationSql,
  excludedKeys,
  readPage,
  type Candidate,
  type CatalogPoi,
  type CatalogResult,
  EMPTY_RESULT,
  type Queryable,
} from './poi-catalog';

export const DEFAULT_HIGHLIGHTS = 12;
export const MAX_HIGHLIGHTS = 30;
/** Hotels, stations and small detours have priority 1: useful once saved, never worth suggesting. */
const MIN_PRIORITY = 2;
const FOOD: readonly string[] = [...POI_SEARCH_CATEGORIES.restaurant, ...POI_SEARCH_CATEGORIES.cafe];
/** Places to eat among the sights when no group was asked for. */
const FOOD_PLACES = 2;

export type HighlightQuery = {
  province: string;
  limit: number;
  /** One group only. Every profiled place counts without it, with a few places to eat. */
  group?: PlaceSearchCategory;
  /** Catalogue keys already saved in the trip; their whole entity is left out. */
  exclude?: readonly string[];
  /** Months of the trip, 1 to 12. Places that are out of season in all of them are left out. */
  months?: readonly number[];
};
/** What the planning profile adds to a card. */
export type HighlightProfile = { priority: number; area: string | null; tip: string | null; duration_min: number };
export type HighlightResult = CatalogResult & { profiles: Map<string, HighlightProfile> };
export type HighlightCandidate = Candidate & HighlightProfile;

/**
 * Most important first. Among equals, the next place is the one whose kind and area were shown least,
 * so that a short list is neither six temples nor one street.
 */
export function varyHighlights<T extends Pick<HighlightCandidate, 'priority' | 'category' | 'area'>>(
  rows: readonly T[], limit: number, food = Infinity,
): T[] {
  const left = [...rows].sort((a, b) => b.priority - a.priority);
  const shown: T[] = [];
  const count = (same: (row: T) => boolean) => shown.filter(same).length;
  while (left.length && shown.length < limit) {
    const equals = left.filter((row) => row.priority === left[0]!.priority);
    const repeats = (row: T) => count((other) => other.category === row.category) + count((other) => other.area === row.area);
    const next = equals.reduce((best, row) => (repeats(row) < repeats(best) ? row : best));
    left.splice(left.indexOf(next), 1);
    if (!FOOD.includes(next.category) || count((row) => FOOD.includes(row.category)) < food) shown.push(next);
  }
  return shown;
}

/** Profiled places of one province in the active release; empty where nobody wrote profiles yet. */
export async function readHighlights(db: Queryable, input: HighlightQuery, signal?: AbortSignal): Promise<HighlightResult> {
  const nothing = { ...EMPTY_RESULT, profiles: new Map<string, HighlightProfile>() };
  signal?.throwIfAborted();
  const snapshot = await activeSnapshot(db);
  if (!snapshot) return nothing;
  signal?.throwIfAborted();
  const { id: release, moved } = await activeRelease(db, snapshot.id);
  if (!release) return { ...nothing, snapshot };
  signal?.throwIfAborted();
  // A post office or a market hall filed as a shop is a sight once somebody wrote a profile for it.
  const codes: readonly string[] = input.group ? POI_SEARCH_CATEGORIES[input.group] : ALL_CODES;
  const params = new Params();
  const curation = curationSql(params, release, 'p');
  const { rows } = await db.query<HighlightCandidate>(
    `SELECT p.id, p.wolfari_key, p.tier, p.category, p.confidence::float8 AS confidence, p.latitude::float8 AS latitude,
       p.longitude::float8 AS longitude, NULL::float8 AS distance_m, ${curation.columns}, h.area, h.tip, h.duration_min
     FROM poi_planning h JOIN pois p ON p.snapshot_id = ${params.add(snapshot.id)} AND p.wolfari_key = h.wolfari_key AND p.discoverable
       ${curation.joins}
     WHERE h.release_id = ${params.add(release)} AND h.province_code = ${params.add(input.province)} AND h.main_key IS NULL
       AND h.priority >= ${MIN_PRIORITY} AND c.explore_status IS DISTINCT FROM 'EXCLUDED' AND p.category = ANY(${params.add([...codes])}::text[])${
       input.months ? `\n       AND (h.season IS NULL OR h.season && ${params.add([...input.months])}::smallint[])` : ''}
     ORDER BY h.priority DESC, p.tier, p.wolfari_key`, params.values);
  signal?.throwIfAborted();
  const saved = await excludedKeys(db, input.exclude, release);
  signal?.throwIfAborted();
  const fresh = rows.filter((row) => !saved.keys.has(row.wolfari_key) && !(row.entity_id && saved.entities.has(row.entity_id)));
  const chosen = varyHighlights(fresh, input.limit, input.group ? undefined : FOOD_PLACES);
  const page = await readPage(db, chosen.map((row) => ({ row, keys: [row.wolfari_key] })), { snapshot: snapshot.id, release, codes, moved }, snapshot);
  signal?.throwIfAborted();
  const profiles = new Map(chosen.map(({ wolfari_key, priority, area, tip, duration_min }) => [wolfari_key, { priority, area, tip, duration_min }]));
  return { ...nothing, snapshot, release, rows: page.filter((poi: CatalogPoi) => profiles.has(poi.wolfari_key)), matches: fresh.length, profiles };
}
