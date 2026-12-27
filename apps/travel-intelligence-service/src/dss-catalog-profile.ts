import type { Coordinates, Field, PlanningProfile, Region } from '@wolfari/dss-core';

/** Location that the active curation release gives a record whose source pin is wrong. */
type Location = { latitude: number; longitude: number; province_code: string; access?: boolean };
/** Catalogue and curation columns of one place. Absent without an active release or decision. */
export type ProfileRow = {
  wolfari_key: string;
  province_code: string | null;
  latitude?: number | null;
  longitude?: number | null;
  coord_pileup?: boolean | null;
  attribution?: string | null;
  license?: string | null;
  location?: Location | null;
  explore_status?: string | null;
  approved_on?: string | null;
  priority?: PlanningProfile['priority'] | null;
  area?: string | null;
  duration_min?: number | null;
  preferred?: PlanningProfile['preferred'] | null;
  season?: number[] | null;
  meals?: PlanningProfile['meals'] | null;
  indoor?: boolean | null;
  ticket_vnd_min?: number | null;
  ticket_vnd_max?: number | null;
  tip?: string | null;
  profile_source?: string | null;
};
/** Joined by dss-catalog.ts as p (pois), r (active release), c (poi_curation) and pl (poi_planning). */
export const PROFILE_COLUMNS = `p.latitude::float8 AS latitude,p.longitude::float8 AS longitude,p.coord_pileup,p.attribution,p.license,
            c.evidence->'location' AS location,c.explore_status,r.approved_on::text AS approved_on,
            pl.priority,pl.area,pl.duration_min,pl.preferred,pl.season,pl.meals,pl.indoor,
            pl.ticket_vnd_min::float8 AS ticket_vnd_min,pl.ticket_vnd_max::float8 AS ticket_vnd_max,pl.tip,pl.source AS profile_source`;

const sourced = <T>(value: T, source: string, row: ProfileRow, credit = false): Field<T> => ({
  value,
  origin: 'PROVIDER',
  status: 'SOURCE_SUPPORTED',
  stale: null,
  evidence: {
    source,
    record_id: row.wolfari_key,
    revision: null,
    license: credit ? (row.license ?? null) : null,
    attribution: credit ? (row.attribution ?? null) : null,
    fetched_at: null,
  },
});

export function placeProfile(row: ProfileRow): PlanningProfile | null {
  if (!row.priority) return null;
  return {
    priority: row.priority,
    area: row.area ?? null,
    preferred: row.preferred ?? [],
    season: row.season ?? null,
    meals: row.meals ?? [],
    indoor: row.indoor ?? null,
    ticket_vnd:
      row.ticket_vnd_min == null || row.ticket_vnd_max == null
        ? null
        : { min: row.ticket_vnd_min, max: row.ticket_vnd_max },
    tip: row.tip ?? null,
  };
}
/** The team accepted this record. One that the release leaves out is a decision, not an approval. */
export const isApproved = (row: ProfileRow) =>
  Boolean(row.approved_on) && (Boolean(row.priority) || row.explore_status !== 'EXCLUDED');

export const profileDuration = (row: ProfileRow): Field<number> | null =>
  row.duration_min ? sourced(row.duration_min, 'wolfari-team', row) : null;

/** The corrected pin, or the source pin when the snapshot has no typed facts to state it. */
export function catalogPoint(row: ProfileRow, typed: boolean): Field<Coordinates> | null {
  const { location } = row;
  if (location)
    return sourced(
      {
        latitude: location.latitude,
        longitude: location.longitude,
        // A profile gives the gate, parking or pier that a vehicle can reach.
        quality: location.access ? 'ENTRANCE' : 'PROVIDER_REPORTED',
        pileup: false,
      },
      'wolfari-curation',
      row,
    );
  if (typed || typeof row.latitude !== 'number' || typeof row.longitude !== 'number') return null;
  return sourced(
    {
      latitude: row.latitude,
      longitude: row.longitude,
      quality: row.coord_pileup ? 'SUSPECT' : 'PROVIDER_REPORTED',
      pileup: row.coord_pileup === true,
    },
    'wolfari-catalog',
    row,
    true,
  );
}

/**
 * Province recorded for the place. Province polygons end 90-200 m before the shoreline, so a beach
 * or a pier resolves by its record and not by where its pin falls.
 */
export function catalogRegion(
  row: ProfileRow,
  boundary: { has(code: string): boolean; revision: string },
): Field<Region> | null {
  const code = row.location?.province_code ?? row.province_code;
  return code && boundary.has(code)
    ? sourced({ code, boundary_revision: boundary.revision }, 'wolfari-catalog', row)
    : null;
}
