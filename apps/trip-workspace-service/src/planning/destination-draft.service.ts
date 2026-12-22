import { Injectable } from '@nestjs/common';
import { DatabaseProvider } from '@wolfari/database';
import { fail, iso, MAX_INT32, uuid, type QueryClient } from '../trip-common';
import { ACCESS_SQL, type AccessRow } from './plan.projection';
import { isPlanEditor } from './plan.service';

export interface DestinationDraft {
  names: string[];
  /** 0 until the member saves for the first time. */
  version: number;
  updated_at: string | null;
}
type DraftRow = { names: string[]; version: number; updated_at: Date | string };

export const MAX_DRAFT_DESTINATIONS = 20;

export function draftNames(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_DRAFT_DESTINATIONS)
    return fail('VALIDATION_FAILED', 400);
  return value.map((name: unknown) => {
    if (typeof name !== 'string' || name.includes('\0')) return fail('VALIDATION_FAILED', 400);
    const text = name.trim();
    // Same limit as selected_locations.name, so every draft entry can become a real stop.
    if (!text || [...text].length > 200) return fail('VALIDATION_FAILED', 400);
    return text;
  });
}

const view = (row: DraftRow | undefined): DestinationDraft =>
  row
    ? { names: row.names, version: row.version, updated_at: iso(row.updated_at) }
    : { names: [], version: 0, updated_at: null };

async function readDraft(client: QueryClient, membershipId: string) {
  return (
    await client.query<DraftRow>(
      'SELECT names,version,updated_at FROM trip_destination_drafts WHERE trip_member_id=$1',
      [membershipId],
    )
  ).rows[0];
}

export async function insertDestinationDraft(
  client: QueryClient,
  membershipId: string,
  tripId: string,
  names: string[],
) {
  return (
    await client.query<DraftRow>(
      `INSERT INTO trip_destination_drafts(trip_member_id,trip_id,names) VALUES($1,$2,$3::text[])
       RETURNING names,version,updated_at`,
      [membershipId, tripId, names],
    )
  ).rows[0]!;
}

/** The caller's own list of places still to be located. Never read on behalf of anyone else. */
@Injectable()
export class DestinationDraftService {
  constructor(private readonly database: DatabaseProvider) {}

  async get(raw: { actor_user_id?: unknown; trip_id?: unknown }): Promise<DestinationDraft> {
    const actor = uuid(raw.actor_user_id),
      tripId = uuid(raw.trip_id);
    return this.database.withTransaction(async (client) => {
      const access =
        (await client.query<AccessRow>(ACCESS_SQL, [tripId, actor])).rows[0] ??
        fail('RESOURCE_NOT_FOUND', 404);
      return view(await readDraft(client, access.membership_id));
    });
  }

  async save(raw: {
    actor_user_id?: unknown;
    trip_id?: unknown;
    expected_version?: unknown;
    names?: unknown;
  }): Promise<DestinationDraft> {
    const actor = uuid(raw.actor_user_id),
      tripId = uuid(raw.trip_id),
      names = draftNames(raw.names);
    const expected = Number(raw.expected_version);
    if (!Number.isInteger(raw.expected_version) || expected < 0 || expected > MAX_INT32)
      return fail('VALIDATION_FAILED', 400);
    return this.database.withTransaction(async (client) => {
      // Locking the membership also serializes the first save, when no draft row exists yet.
      const access =
        (await client.query<AccessRow>(`${ACCESS_SQL} FOR UPDATE OF m`, [tripId, actor])).rows[0] ??
        fail('RESOURCE_NOT_FOUND', 404);
      // Someone who lost editing rights can still clear what they left behind.
      if (names.length) {
        if (!isPlanEditor(access.role, access.plan_edit_policy, access.selected_editor))
          return fail('PERMISSION_DENIED', 403);
        if (access.archived_at !== null) return fail('STATE_CONFLICT', 409);
      }
      const current = await readDraft(client, access.membership_id);
      // A retry of a save that already landed is a success, not a conflict.
      if (JSON.stringify(current?.names ?? []) === JSON.stringify(names)) return view(current);
      if ((current?.version ?? 0) !== expected)
        return fail('VERSION_CONFLICT', 409, { current_version: current?.version ?? 0 });
      if (!current)
        return view(await insertDestinationDraft(client, access.membership_id, tripId, names));
      if (current.version >= MAX_INT32) return fail('STATE_CONFLICT', 409);
      return view(
        (
          await client.query<DraftRow>(
            `UPDATE trip_destination_drafts SET names=$2::text[],version=version+1,updated_at=now()
             WHERE trip_member_id=$1 RETURNING names,version,updated_at`,
            [access.membership_id, names],
          )
        ).rows[0],
      );
    });
  }
}
