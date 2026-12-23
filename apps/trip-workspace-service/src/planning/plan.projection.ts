import { dayAnchors, savedPlaceCategory, type DayAnchor } from '@wolfari/common';
import { iso, type QueryClient } from '../trip-common';
import { readEffectiveDresscode } from '../dresscode/v11-read-model';
import type { EffectiveDresscode } from '../dresscode/effective-dresscode';

import type { PlanningFacts } from '@wolfari/dss-core';
import { savedPlanningFacts } from './dss-selection';

export type PlanPolicy = 'OWNER_ONLY' | 'ALL_MEMBERS' | 'SELECTED_MEMBERS';
export type ActivityStatus = 'TODO' | 'COMPLETED';
export type EntitySource = 'MANUAL' | 'PROVIDER' | 'DSS';
type DbTime = Date | string;
export interface PlanVersion {
  trip_id: string;
  plan_version: number;
  export_revision: number;
}
export interface AccessRow {
  id: string;
  timezone: string;
  start_at: DbTime;
  end_at: DbTime;
  plan_edit_policy: PlanPolicy;
  plan_version: number;
  export_revision: number;
  archived_at: DbTime | null;
  membership_id: string;
  role: 'OWNER' | 'MEMBER';
  selected_editor: boolean;
}
export interface ActivityRow {
  id: string;
  trip_id: string;
  title: string;
  description: string | null;
  public_description: string | null;
  activity_type: string;
  selected_location_id: string | null;
  starts_at: DbTime | null;
  ends_at: DbTime | null;
  scheduled_date: string | null;
  position: number;
  status: ActivityStatus;
  source: EntitySource;
  completed_by_user_id: string | null;
  completed_at: DbTime | null;
  created_by_user_id: string;
}
export interface LocationRow {
  id: string;
  trip_id: string;
  name: string;
  address: string | null;
  latitude: string | null;
  longitude: string | null;
  provider: string | null;
  provider_place_id: string | null;
  source: EntitySource;
  opening_hours: unknown;
  planning_facts?: PlanningFacts | null;
  fetched_at: DbTime | null;
  metadata: Record<string, unknown>;
}
export interface DressCodeRow {
  id: string;
  trip_id: string;
  scope_type: 'TRIP' | 'DAY' | 'ACTIVITY';
  plan_date: string | null;
  activity_id: string | null;
  label: string;
  description: string | null;
  public_description: string | null;
  reference_image_key?: string | null;
  source: EntitySource;
}
export interface PackingRow {
  id: string;
  trip_id: string;
  name: string;
  quantity: string;
  unit: string | null;
  note: string | null;
  category: string | null;
  assigned_member_id: string | null;
  due_at: DbTime | null;
  status: ActivityStatus;
  source: EntitySource;
  completed_by_user_id: string | null;
  completed_at: DbTime | null;
}
/**
 * Who may mark and unmark a packing item: a plan editor, the person carrying it, or anyone when
 * nobody carries it. The completion command and `can_change_completion` both use this rule.
 */
export function canChangePackingCompletion(
  viewer: { editor: boolean; membershipId: string },
  assignedMemberId: string | null,
): boolean {
  return viewer.editor || !assignedMemberId || assignedMemberId === viewer.membershipId;
}
export type ActivityView = ReturnType<typeof projectActivity>;
export type PackingItemView = ReturnType<typeof projectPackingItem> & {
  can_change_completion?: boolean;
};
export type PlanView = PlanVersion & {
  activities: ActivityView[];
  selected_locations: ReturnType<typeof projectLocation>[];
  dress_codes: ReturnType<typeof projectDressCode>[];
  packing_items: PackingItemView[];
  permissions: { can_read: boolean; can_edit: boolean; can_complete: boolean };
  effective_dresscode?: Record<string, EffectiveDresscode>;
  day_anchors?: DayAnchor[];
};

export const ACCESS_SQL = `SELECT t.id,t.start_at,t.end_at,t.timezone,t.plan_edit_policy,t.plan_version,
  t.export_revision,t.archived_at,m.id AS membership_id,m.role,
  EXISTS (SELECT 1 FROM trip_plan_editors e
          WHERE e.trip_id=t.id AND e.trip_member_id=m.id) AS selected_editor
  FROM trips t JOIN trip_members m ON m.trip_id=t.id AND m.user_id=$2 AND m.left_at IS NULL
  WHERE t.id=$1 AND t.deleted_at IS NULL`;
export const ACTIVITY_COLUMNS = `id,trip_id,title,description,public_description,activity_type,
  selected_location_id,starts_at,ends_at,to_char(scheduled_date,'YYYY-MM-DD') AS scheduled_date,position,status,source,
  completed_by_user_id,completed_at,created_by_user_id`;
export const LOCATION_METADATA_KEYS: readonly string[] = ['attribution'];
const time = (value: DbTime | null) => (value === null ? null : iso(value));

export function projectActivity(row: ActivityRow, version: number) {
  return {
    ...row,
    starts_at: time(row.starts_at),
    ends_at: time(row.ends_at),
    completed_at: time(row.completed_at),
    plan_version: version,
  };
}
export function projectLocation(row: LocationRow, version: number) {
  const metadata = Object.fromEntries(
    Object.entries(row.metadata).filter(([key]) => LOCATION_METADATA_KEYS.includes(key)),
  );
  return {
    ...row,
    planning_facts: savedPlanningFacts(row),
    category: savedPlaceCategory(row.metadata.categories),
    fetched_at: time(row.fetched_at),
    metadata,
    plan_version: version,
  };
}
/** Which saved place stands for each trip day; a day without a known place stays empty. */
export function projectDayAnchors(
  trip: Pick<AccessRow, 'start_at' | 'end_at' | 'timezone'>,
  lists: Pick<PlanView, 'activities' | 'selected_locations'>,
): DayAnchor[] {
  const instant = (value: string | null) => (value === null ? null : Date.parse(value));
  const coordinate = (value: string | null) => (value === null ? null : Number(value));
  return dayAnchors({
    timezone: trip.timezone,
    starts_at: Date.parse(iso(trip.start_at)),
    ends_at: Date.parse(iso(trip.end_at)),
    activities: lists.activities.map((row) => ({
      id: row.id,
      activity_type: row.activity_type,
      selected_location_id: row.selected_location_id,
      starts_at: instant(row.starts_at),
      ends_at: instant(row.ends_at),
      scheduled_date: row.scheduled_date,
      position: row.position,
    })),
    locations: lists.selected_locations.map((row) => ({
      id: row.id,
      latitude: coordinate(row.latitude),
      longitude: coordinate(row.longitude),
      category: row.category,
    })),
  });
}
export function projectDressCode(row: DressCodeRow, version: number) {
  const { reference_image_key, ...publicRow } = row;
  return {
    ...publicRow,
    ...(reference_image_key ? { reference_image_available: true } : {}),
    plan_version: version,
  };
}
export function projectPackingItem(row: PackingRow, version: number) {
  return {
    ...row,
    due_at: time(row.due_at),
    completed_at: time(row.completed_at),
    plan_version: version,
  };
}
export async function readPlanLists(client: QueryClient, tripId: string, version: number) {
  const activities = await client.query<ActivityRow>(
    `SELECT ${ACTIVITY_COLUMNS} FROM activities WHERE trip_id=$1 ORDER BY position,id`,
    [tripId],
  );
  const locations = await client.query<LocationRow>(
    `SELECT id,trip_id,name,address,
    latitude::text,longitude::text,provider,provider_place_id,source,opening_hours,fetched_at,metadata,planning_facts
    FROM selected_locations WHERE trip_id=$1 ORDER BY position NULLS LAST,created_at,id`,
    [tripId],
  );
  const dress = await client.query<DressCodeRow>(
    `SELECT id,trip_id,scope_type,
    to_char(plan_date,'YYYY-MM-DD') AS plan_date,activity_id,label,description,public_description,reference_image_key,source
    FROM dress_codes WHERE trip_id=$1
    ORDER BY CASE scope_type WHEN 'TRIP' THEN 0 WHEN 'DAY' THEN 1 ELSE 2 END,plan_date,created_at,id`,
    [tripId],
  );
  const packing = await client.query<PackingRow>(
    `SELECT id,trip_id,name,quantity::text,unit,note,
    category,assigned_member_id,due_at,status,source,completed_by_user_id,completed_at
    FROM packing_items WHERE trip_id=$1 ORDER BY created_at,id`,
    [tripId],
  );
  const effective = await readEffectiveDresscode(client, tripId);
  return {
    activities: activities.rows.map((row) => projectActivity(row, version)),
    selected_locations: locations.rows.map((row) => projectLocation(row, version)),
    dress_codes: dress.rows.map((row) => projectDressCode(row, version)),
    packing_items: packing.rows.map((row) => projectPackingItem(row, version)),
    ...(Object.keys(effective).length ? { effective_dresscode: effective } : {}),
  };
}
