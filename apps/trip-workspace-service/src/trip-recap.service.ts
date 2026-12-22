import { Injectable } from '@nestjs/common';
import { DatabaseProvider } from '@wolfari/database';
import { fail, uuid } from './trip-common';

export type RecapPhase = 'NOT_STARTED' | 'IN_PROGRESS' | 'ENDED';
export interface TripRecap {
  phase: RecapPhase;
  activities_planned: number;
  activities_confirmed: number | null;
  places_planned: number;
  places_confirmed: number | null;
  places_without_activity: number;
  packing_planned: number;
  packing_confirmed: number | null;
  members_current: number;
  members_left: number;
}
type RecapRow = {
  start_at: Date | string;
  end_at: Date | string;
  archived_at: Date | string | null;
} & Record<
  | 'activities_planned'
  | 'activities_completed'
  | 'places_planned'
  | 'places_linked'
  | 'places_completed'
  | 'packing_planned'
  | 'packing_completed'
  | 'members_current'
  | 'members_left',
  number
>;
export interface TripStats {
  total: number;
  upcoming: number;
  ongoing: number;
  completed: number;
  archived: number;
  days_travelled: number;
}

const RECAP_SQL = `SELECT t.start_at,t.end_at,t.archived_at,a.*,l.*,p.*,g.*
  FROM trips t
  JOIN trip_members m ON m.trip_id=t.id AND m.user_id=$2 AND m.left_at IS NULL
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS activities_planned,
      count(*) FILTER (WHERE status='COMPLETED')::int AS activities_completed
    FROM activities WHERE trip_id=t.id) a
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS places_planned,
      count(*) FILTER (WHERE linked)::int AS places_linked,
      count(*) FILTER (WHERE completed)::int AS places_completed
    FROM (
      SELECT EXISTS (SELECT 1 FROM activities x WHERE x.trip_id=t.id
          AND x.selected_location_id=s.id) AS linked,
        EXISTS (SELECT 1 FROM activities x WHERE x.trip_id=t.id
          AND x.selected_location_id=s.id AND x.status='COMPLETED') AS completed
      FROM selected_locations s WHERE s.trip_id=t.id) places) l
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS packing_planned,
      count(*) FILTER (WHERE status='COMPLETED')::int AS packing_completed
    FROM packing_items WHERE trip_id=t.id) p
  CROSS JOIN LATERAL (
    SELECT count(DISTINCT user_id) FILTER (WHERE left_at IS NULL)::int AS members_current,
      (count(DISTINCT user_id)-count(DISTINCT user_id) FILTER (WHERE left_at IS NULL))::int
        AS members_left
    FROM trip_members WHERE trip_id=t.id) g
  WHERE t.id=$1 AND t.deleted_at IS NULL`;

// "moment" is when the Trip stopped moving: archiving a Trip before it starts means no day was
// travelled. Days are calendar days in the Trip's own timezone; end_at is exclusive.
const STATS_SQL = `WITH mine AS (
    SELECT t.start_at,t.end_at,t.archived_at,t.timezone,LEAST(now(),t.archived_at) AS moment
    FROM trips t JOIN trip_members m ON m.trip_id=t.id AND m.user_id=$1 AND m.left_at IS NULL
    WHERE t.deleted_at IS NULL),
  days AS (
    SELECT *,(start_at AT TIME ZONE timezone)::date AS first_day,
      GREATEST(1,((end_at-interval '1 millisecond') AT TIME ZONE timezone)::date
        -(start_at AT TIME ZONE timezone)::date+1) AS total_days
    FROM mine)
  SELECT count(*)::int AS total,
    count(*) FILTER (WHERE archived_at IS NULL AND start_at>now())::int AS upcoming,
    count(*) FILTER (WHERE archived_at IS NULL AND start_at<=now() AND end_at>now())::int AS ongoing,
    count(*) FILTER (WHERE archived_at IS NULL AND start_at<=now() AND end_at<=now())::int AS completed,
    count(*) FILTER (WHERE archived_at IS NOT NULL)::int AS archived,
    COALESCE(sum(CASE
      WHEN moment<start_at THEN 0
      WHEN moment>=end_at THEN total_days
      ELSE LEAST(total_days,GREATEST(1,(moment AT TIME ZONE timezone)::date-first_day+1))
    END),0)::int AS days_travelled
  FROM days`;

export function recapPhase(
  trip: Pick<RecapRow, 'start_at' | 'end_at' | 'archived_at'>,
  now = new Date(),
): RecapPhase {
  const archived = trip.archived_at === null ? Infinity : new Date(trip.archived_at).getTime();
  const moment = Math.min(now.getTime(), archived);
  if (moment < new Date(trip.start_at).getTime()) return 'NOT_STARTED';
  return moment >= new Date(trip.end_at).getTime() ? 'ENDED' : 'IN_PROGRESS';
}

/** Nothing planned means there is nothing to confirm (null); planned but unconfirmed is 0. */
export function projectRecap(row: RecapRow, now = new Date()): TripRecap {
  return {
    phase: recapPhase(row, now),
    activities_planned: row.activities_planned,
    activities_confirmed: row.activities_planned ? row.activities_completed : null,
    places_planned: row.places_planned,
    // A place is only confirmed through an activity there, so unlinked places stay unknown.
    places_confirmed: row.places_linked ? row.places_completed : null,
    places_without_activity: row.places_planned - row.places_linked,
    packing_planned: row.packing_planned,
    packing_confirmed: row.packing_planned ? row.packing_completed : null,
    members_current: row.members_current,
    members_left: row.members_left,
  };
}

@Injectable()
export class TripRecapService {
  constructor(private readonly database: DatabaseProvider) {}

  async recap(raw: { actor_user_id?: unknown; trip_id?: unknown }): Promise<TripRecap> {
    const actor = uuid(raw.actor_user_id),
      tripId = uuid(raw.trip_id);
    const row = (await this.database.query<RecapRow>(RECAP_SQL, [tripId, actor])).rows[0];
    return row ? projectRecap(row) : fail('RESOURCE_NOT_FOUND', 404);
  }

  async stats(raw: { actor_user_id?: unknown }): Promise<TripStats> {
    return (await this.database.query<TripStats>(STATS_SQL, [uuid(raw.actor_user_id)])).rows[0]!;
  }
}
