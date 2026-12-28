import { Injectable } from '@nestjs/common';
import { assertLegacyDresscodeMutable } from '../dresscode/synchronization';
import { isCalendarDate } from '@wolfari/common';
import { DatabaseProvider } from '@wolfari/database';
import {
  digest,
  fail,
  instant,
  iso,
  insertReceipt,
  lockOperation,
  MAX_INT32,
  positiveRevision,
  receiptById,
  TripError,
  uuid,
  verifyReceipt,
} from '../trip-common';
import {
  ACCESS_SQL,
  canChangePackingCompletion,
  projectLocation,
  type LocationRow,
  projectDressCode,
  projectPackingItem,
  type AccessRow,
  type DressCodeRow,
  type PackingRow,
  type PlanVersion,
} from './plan.projection';
import { isPlanEditor } from './plan.service';
import { insertPlanUpdated } from './plan.events';
import { movedPinFacts } from './dss-selection';

export type ItemKind = 'DRESS_CODE' | 'PACKING_ITEM' | 'SELECTED_LOCATION';
export type ItemAction = 'CREATE' | 'UPDATE' | 'DELETE' | 'COMPLETE';
type Fields = Record<string, string | null>;
const dressFields = [
  'scope_type',
  'plan_date',
  'activity_id',
  'label',
  'description',
  'public_description',
];
const packingFields = [
  'name',
  'quantity',
  'unit',
  'note',
  'category',
  'assigned_member_id',
  'due_at',
];
const locationFields = ['name', 'address', 'latitude', 'longitude', 'attribution'];
const locationColumns =
  'id,trip_id,name,address,latitude::text,longitude::text,provider,provider_place_id,source,opening_hours,fetched_at,metadata,planning_facts';
const dressColumns =
  "id,trip_id,scope_type,to_char(plan_date,'YYYY-MM-DD') AS plan_date,activity_id,label,description,public_description,reference_image_key,source";
const packingColumns =
  'id,trip_id,name,quantity::text,unit,note,category,assigned_member_id,due_at,status,source,completed_by_user_id,completed_at';

export function normalizeItemFields(kind: ItemKind, action: ItemAction, value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return fail('VALIDATION_FAILED', 400);
  const input = value as Record<string, unknown>;
  const allowed =
    action === 'COMPLETE'
      ? ['status']
      : action === 'DELETE'
        ? []
        : kind === 'DRESS_CODE'
          ? dressFields
          : kind === 'SELECTED_LOCATION'
            ? locationFields
            : packingFields;
  if (
    Object.keys(input).some((key) => !allowed.includes(key)) ||
    (action === 'UPDATE' && !Object.keys(input).length)
  )
    return fail('VALIDATION_FAILED', 400);
  const fields: Fields = {};
  for (const key of allowed) {
    if (!Object.hasOwn(input, key)) continue;
    const raw = input[key];
    if (key === 'attribution') {
      if (
        !Array.isArray(raw) ||
        raw.length > 5 ||
        raw.some(
          (a) =>
            !a ||
            typeof a.text !== 'string' ||
            !a.text.trim() ||
            a.text.length > 500 ||
            typeof a.url !== 'string' ||
            a.url.length > 2000 ||
            !/^https:\/\//.test(a.url),
        )
      )
        return fail('VALIDATION_FAILED', 400);
      fields.metadata = JSON.stringify({
        attribution: raw.map((a) => ({ text: a.text.trim(), url: a.url })),
      });
      continue;
    }
    if (key === 'latitude' || key === 'longitude') {
      if (raw === null) {
        fields[key] = null;
        continue;
      }
      const limit = key === 'latitude' ? 90 : 180;
      if (
        typeof raw !== 'string' ||
        !/^-?\d{1,3}(?:\.\d{1,6})?$/.test(raw) ||
        Math.abs(Number(raw)) > limit
      )
        return fail('VALIDATION_FAILED', 400);
      fields[key] = Number(raw).toFixed(6);
      continue;
    }
    if (raw === null && !['name', 'label', 'quantity', 'scope_type', 'status'].includes(key)) {
      fields[key] = null;
      continue;
    }
    if (typeof raw !== 'string' || raw.includes('\0')) return fail('VALIDATION_FAILED', 400);
    const text = raw.trim();
    const max =
      key === 'name'
        ? 200
        : key === 'label'
          ? 100
          : key === 'unit'
            ? 30
            : key === 'category'
              ? 80
              : 5000;
    if ([...text].length > max || (['name', 'label'].includes(key) && !text))
      return fail('VALIDATION_FAILED', 400);
    if (key === 'quantity') {
      if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(text) || Number(text) <= 0)
        return fail('VALIDATION_FAILED', 400);
      fields[key] = Number(text).toFixed(2);
    } else if (key === 'due_at') fields[key] = instant(text).toISOString();
    else if (key === 'activity_id' || key === 'assigned_member_id') fields[key] = uuid(text);
    else if (key === 'plan_date') {
      if (!isCalendarDate(text)) return fail('VALIDATION_FAILED', 400);
      fields[key] = text;
    } else fields[key] = text;
  }
  if (action === 'CREATE') {
    if (kind === 'DRESS_CODE') {
      if (!fields.label || !fields.scope_type) return fail('VALIDATION_FAILED', 400);
      for (const key of ['plan_date', 'activity_id', 'description', 'public_description'])
        fields[key] ??= null;
    } else if (kind === 'SELECTED_LOCATION') {
      if (!fields.name) return fail('VALIDATION_FAILED', 400);
      for (const key of ['address', 'latitude', 'longitude']) fields[key] ??= null;
    } else {
      if (!fields.name) return fail('VALIDATION_FAILED', 400);
      fields.quantity ??= '1.00';
      for (const key of ['unit', 'note', 'category', 'assigned_member_id', 'due_at'])
        fields[key] ??= null;
    }
  }
  if (fields.scope_type !== undefined && !['TRIP', 'DAY', 'ACTIVITY'].includes(fields.scope_type!))
    return fail('VALIDATION_FAILED', 400);
  if (action === 'COMPLETE' && !['TODO', 'COMPLETED'].includes(fields.status!))
    return fail('VALIDATION_FAILED', 400);
  return fields;
}

/**
 * A completed item stops being done when more of it is needed or someone else must carry it.
 * Renaming, editing the note or lowering the quantity leaves it completed.
 */
export function reopensPacking(
  existing: Pick<PackingRow, 'status' | 'quantity' | 'assigned_member_id'>,
  fields: Fields,
): boolean {
  if (existing.status !== 'COMPLETED') return false;
  return (
    (typeof fields.quantity === 'string' && Number(fields.quantity) > Number(existing.quantity)) ||
    (fields.assigned_member_id !== undefined &&
      fields.assigned_member_id !== existing.assigned_member_id)
  );
}

export const MAX_PACKING_BATCH = 50;
const invalidPackingItem = (item_index: number, field?: string): never =>
  fail('VALIDATION_FAILED', 400, {
    reason: 'PACKING_ITEM_INVALID',
    item_index,
    ...(field ? { field } : {}),
  });

/** Validates every item before anything is written and names the first one that is wrong. */
export function normalizePackingBatch(value: unknown): Fields[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_PACKING_BATCH)
    return fail('VALIDATION_FAILED', 400);
  return value.map((item: unknown, index) => {
    try {
      return normalizeItemFields('PACKING_ITEM', 'CREATE', item);
    } catch (error) {
      if (!(error instanceof TripError)) throw error;
      const input = item && typeof item === 'object' && !Array.isArray(item) ? item : {};
      const wrong = packingFields.find((key) => {
        const given = (input as Record<string, unknown>)[key];
        if (given === undefined) return key === 'name';
        try {
          normalizeItemFields('PACKING_ITEM', 'UPDATE', { [key]: given });
          return false;
        } catch {
          return true;
        }
      });
      return invalidPackingItem(index, wrong);
    }
  });
}

@Injectable()
export class PlanItemsService {
  constructor(private readonly database: DatabaseProvider) {}

  async mutate(
    raw: {
      actor_user_id?: unknown;
      operation_id?: unknown;
      trip_id?: unknown;
      expected_plan_version?: unknown;
      item_id?: unknown;
      entity_type?: unknown;
      action?: unknown;
      fields_json?: unknown;
    },
    correlationId: string,
  ) {
    const actor = uuid(raw.actor_user_id),
      operation = uuid(raw.operation_id),
      tripId = uuid(raw.trip_id);
    const expected = positiveRevision(raw.expected_plan_version);
    const kind = raw.entity_type as ItemKind,
      action = raw.action as ItemAction;
    if (
      !['DRESS_CODE', 'PACKING_ITEM', 'SELECTED_LOCATION'].includes(kind) ||
      !['CREATE', 'UPDATE', 'DELETE', 'COMPLETE'].includes(action) ||
      (kind !== 'PACKING_ITEM' && action === 'COMPLETE')
    )
      return fail('VALIDATION_FAILED', 400);
    const itemId = action === 'CREATE' ? undefined : uuid(raw.item_id);
    if (action === 'CREATE' && raw.item_id) return fail('VALIDATION_FAILED', 400);
    let decoded: unknown;
    try {
      if (typeof raw.fields_json !== 'string' || raw.fields_json.length > 24000) throw Error();
      decoded = JSON.parse(raw.fields_json);
    } catch {
      return fail('VALIDATION_FAILED', 400);
    }
    // Extra carriers are a command argument, never a column on the original item.
    let extra: string[] = [];
    if (
      kind === 'PACKING_ITEM' &&
      (action === 'UPDATE' || action === 'CREATE') &&
      decoded && typeof decoded === 'object' && 'additional_member_ids' in decoded
    ) {
      const { additional_member_ids: ids, ...rest } = decoded;
      if (!Array.isArray(ids) || !ids.length) return fail('VALIDATION_FAILED', 400);
      extra = ids.map(uuid);
      decoded = rest;
    }
    const fields = normalizeItemFields(kind, action, decoded);
    if (extra.length && (!fields.assigned_member_id ||
        new Set([fields.assigned_member_id, ...extra]).size !== extra.length + 1))
      return fail('VALIDATION_FAILED', 400);
    const copies = extra.length ? { additional_member_ids: extra } : {};
    const operationType = `${action}_${kind}`;
    const requestHash = digest({ operationType, actor, tripId, itemId, expected, fields, ...copies });
    const table =
      kind === 'DRESS_CODE'
        ? 'dress_codes'
        : kind === 'SELECTED_LOCATION'
          ? 'selected_locations'
          : 'packing_items';
    const columns =
      kind === 'DRESS_CODE'
        ? dressColumns
        : kind === 'SELECTED_LOCATION'
          ? locationColumns
          : packingColumns;
    return this.database.withTransaction(async (client) => {
      await lockOperation(client, operation);
      await client.query('SELECT id FROM trips WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [
        tripId,
      ]);
      const access =
        (await client.query<AccessRow>(`${ACCESS_SQL} FOR UPDATE OF m`, [tripId, actor])).rows[0] ??
        fail('RESOURCE_NOT_FOUND', 404);
      const editor = isPlanEditor(access.role, access.plan_edit_policy, access.selected_editor);
      const viewer = { editor, membershipId: access.membership_id };
      if (action !== 'COMPLETE' && !editor) return fail('PERMISSION_DENIED', 403);
      const saved = await receiptById(client, operation);
      if (saved)
        return verifyReceipt(saved, { operationType, actorUserId: actor, requestHash, tripId }) as {
          version: PlanVersion;
          item?: Record<string, unknown>;
          reopened?: boolean;
        };
      if (access.archived_at !== null) return fail('STATE_CONFLICT', 409);
      if (access.plan_version !== expected)
        return fail('VERSION_CONFLICT', 409, { plan_version: access.plan_version });
      if (['DRESS_CODE'].includes(kind))
        return fail('STATE_CONFLICT', 409, {
          reason: action === 'CREATE' ? 'TYPED_DRESSCODE_REQUIRED' : 'LEGACY_REVIEW_REQUIRED',
        });
      const existing = itemId
        ? ((
            await client.query<DressCodeRow & PackingRow & LocationRow>(
              `SELECT ${columns} FROM ${table} WHERE id=$1 AND trip_id=$2 FOR UPDATE`,
              [itemId, tripId],
            )
          ).rows[0] ?? fail('RESOURCE_NOT_FOUND', 404))
        : undefined;
      const merged = { ...existing, ...fields };
      if (kind === 'DRESS_CODE' && existing)
        await assertLegacyDresscodeMutable(client, tripId, existing.id);
      if (kind === 'SELECTED_LOCATION') {
        if (action !== 'DELETE' && (merged.latitude == null) !== (merged.longitude == null))
          return fail('VALIDATION_FAILED', 400);
        if (action === 'UPDATE' && existing &&
            (Object.hasOwn(fields, 'latitude') || Object.hasOwn(fields, 'longitude'))) {
          const facts = movedPinFacts(existing, merged.latitude ?? null, merged.longitude ?? null);
          if (facts) fields.planning_facts = JSON.stringify(facts);
        }
        if (
          action === 'DELETE' &&
          (
            await client.query(
              'SELECT id FROM activities WHERE trip_id=$1 AND selected_location_id=$2 LIMIT 1',
              [tripId, itemId],
            )
          ).rowCount
        )
          return fail('STATE_CONFLICT', 409);
      }
      if (action === 'COMPLETE') {
        if (!canChangePackingCompletion(viewer, existing!.assigned_member_id))
          return fail('PERMISSION_DENIED', 403);
      }
      if (kind === 'DRESS_CODE' && action !== 'DELETE') {
        const valid =
          (merged.scope_type === 'TRIP' && !merged.plan_date && !merged.activity_id) ||
          (merged.scope_type === 'DAY' && !!merged.plan_date && !merged.activity_id) ||
          (merged.scope_type === 'ACTIVITY' && !merged.plan_date && !!merged.activity_id);
        if (!valid) return fail('VALIDATION_FAILED', 400);
        if (merged.plan_date) {
          const day = await client.query<{ valid: boolean }>(
            `SELECT day_start < $3::timestamptz AND day_end > $4::timestamptz AND day_end > day_start AS valid FROM (SELECT $1::date::timestamp AT TIME ZONE $2 AS day_start,($1::date+1)::timestamp AT TIME ZONE $2 AS day_end) d`,
            [merged.plan_date, access.timezone, access.end_at, access.start_at],
          );
          if (!day.rows[0]?.valid) return fail('VALIDATION_FAILED', 400);
        }
        if (
          merged.activity_id &&
          !(
            await client.query('SELECT id FROM activities WHERE id=$1 AND trip_id=$2', [
              merged.activity_id,
              tripId,
            ])
          ).rowCount
        )
          return fail('VALIDATION_FAILED', 400);
      }
      if (kind === 'PACKING_ITEM' && action !== 'DELETE' && merged.assigned_member_id) {
        const ids = [merged.assigned_member_id, ...extra];
        const active = await client.query(
          'SELECT id FROM trip_members WHERE trip_id=$1 AND left_at IS NULL AND id=ANY($2::uuid[])',
          [tripId, ids],
        );
        if (active.rowCount !== ids.length) return fail('VALIDATION_FAILED', 400);
      }
      if (access.plan_version >= MAX_INT32 || access.export_revision >= MAX_INT32)
        return fail('STATE_CONFLICT', 409);
      const reopened =
        kind === 'PACKING_ITEM' && action === 'UPDATE' && reopensPacking(existing!, fields);
      let id = itemId;
      if (action === 'CREATE') {
        const keys = Object.keys(fields);
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO ${table}(trip_id,created_by_user_id,${keys.join(',')}) VALUES($1,$2,${keys.map((_, i) => `$${i + 3}`).join(',')}) RETURNING id`,
          [tripId, actor, ...Object.values(fields)],
        );
        id = inserted.rows[0]!.id;
      } else if (action === 'DELETE')
        await client.query(`DELETE FROM ${table} WHERE id=$1 AND trip_id=$2`, [id, tripId]);
      else if (action === 'COMPLETE')
        await client.query(
          `UPDATE packing_items SET status=$3::text,completed_by_user_id=CASE WHEN $3::text='COMPLETED' THEN $4::uuid ELSE NULL END,completed_at=CASE WHEN $3::text='COMPLETED' THEN now() ELSE NULL END,updated_at=now() WHERE id=$1 AND trip_id=$2`,
          [id, tripId, fields.status, actor],
        );
      else {
        const keys = Object.keys(fields);
        // Only attribution is editable. Keep provider categories used by the DSS snapshot.
        const assignments = keys.map((key, index) => {
          const value = '$' + (index + 3);
          return key === 'metadata' ? 'metadata=metadata || ' + value + '::jsonb' : key + '=' + value;
        });
        if (reopened)
          assignments.push("status='TODO'", 'completed_by_user_id=NULL', 'completed_at=NULL');
        await client.query(
          `UPDATE ${table} SET ${assignments.join(',')},updated_at=now() WHERE id=$1 AND trip_id=$2`,
          [id, tripId, ...Object.values(fields)],
        );
      }
      // Keep the original id and its reminders. Each copy starts unchecked, even if
      // the original carrier has already packed theirs. All writes share one revision.
      const copyIds: string[] = [];
      if (extra.length) {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO packing_items(trip_id,created_by_user_id,name,quantity,unit,note,category,
             assigned_member_id,due_at,created_at)
           SELECT p.trip_id,$2,p.name,p.quantity,p.unit,p.note,p.category,m.id,p.due_at,
             now()+m.ord*interval '1 microsecond'
           FROM packing_items p CROSS JOIN unnest($3::uuid[]) WITH ORDINALITY AS m(id,ord)
           WHERE p.id=$1 AND p.trip_id=$4 ORDER BY m.ord RETURNING id`,
          [id, actor, extra, tripId],
        );
        if (inserted.rows.length !== extra.length) throw new Error('Packing assignment mismatch');
        copyIds.push(...inserted.rows.map((row) => row.id));
      }
      const version = (
        await client.query<PlanVersion>(
          'UPDATE trips SET plan_version=plan_version+1,export_revision=export_revision+1,updated_at=now() WHERE id=$1 RETURNING id AS trip_id,plan_version,export_revision',
          [tripId],
        )
      ).rows[0]!;
      let item: Record<string, unknown> | undefined;
      if (action !== 'DELETE') {
        const row = (
          await client.query<DressCodeRow & PackingRow & LocationRow>(
            `SELECT ${columns} FROM ${table} WHERE id=$1 AND trip_id=$2`,
            [id, tripId],
          )
        ).rows[0]!;
        item =
          kind === 'DRESS_CODE'
            ? projectDressCode(row, version.plan_version)
            : kind === 'SELECTED_LOCATION'
              ? projectLocation(row, version.plan_version)
              : {
                  ...projectPackingItem(row, version.plan_version),
                  can_change_completion: canChangePackingCompletion(viewer, row.assigned_member_id),
                };
      }
      await client.query(
        'INSERT INTO trip_audit_logs(trip_id,actor_user_id,action,entity_type,entity_id,from_version,to_version,details,correlation_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)',
        [
          tripId,
          actor,
          operationType,
          kind,
          id,
          access.plan_version,
          version.plan_version,
          JSON.stringify({
            changed_fields: [...Object.keys(fields), ...(reopened ? ['status'] : [])],
            ...(copyIds.length ? { created_item_ids: copyIds } : {}),
            ...(reopened
              ? {
                  reopened: {
                    completed_by_user_id: existing!.completed_by_user_id,
                    completed_at: existing!.completed_at && iso(existing!.completed_at),
                  },
                }
              : {}),
          }),
          correlationId,
        ],
      );
      await insertPlanUpdated(client, {
        tripId,
        actorUserId: actor,
        operationId: operation,
        correlationId,
        planVersion: version.plan_version,
        changes: [id!, ...copyIds].map((entryId) => ({
          type: kind, id: entryId, action: action === 'DELETE' ? 'DELETE' : 'UPSERT',
        })),
      });
      const outcome = {
        version,
        ...(item ? { item } : {}),
        ...(kind === 'PACKING_ITEM' && action === 'UPDATE' ? { reopened } : {}),
      };
      await insertReceipt(client, {
        operationId: operation,
        tripId,
        operationType,
        actorUserId: actor,
        requestHash,
        contextRevision: version.plan_version,
        outcome,
        commandPayload: { itemId, fields, expected, ...copies },
      });
      return outcome;
    });
  }

  /** All items or none: one plan version, one audit entry, one PlanUpdated event. */
  async createPackingItems(
    raw: {
      actor_user_id?: unknown;
      operation_id?: unknown;
      trip_id?: unknown;
      expected_plan_version?: unknown;
      items_json?: unknown;
    },
    correlationId: string,
  ): Promise<{ version: PlanVersion; items: Record<string, unknown>[] }> {
    const actor = uuid(raw.actor_user_id),
      operation = uuid(raw.operation_id),
      tripId = uuid(raw.trip_id);
    const expected = positiveRevision(raw.expected_plan_version);
    let decoded: unknown;
    try {
      if (typeof raw.items_json !== 'string') throw Error();
      decoded = JSON.parse(raw.items_json);
    } catch {
      return fail('VALIDATION_FAILED', 400);
    }
    const items = normalizePackingBatch(decoded);
    const operationType = 'CREATE_PACKING_ITEMS';
    const requestHash = digest({ operationType, actor, tripId, expected, items });
    return this.database.withTransaction(async (client) => {
      await lockOperation(client, operation);
      await client.query('SELECT id FROM trips WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [
        tripId,
      ]);
      const access =
        (await client.query<AccessRow>(`${ACCESS_SQL} FOR UPDATE OF m`, [tripId, actor])).rows[0] ??
        fail('RESOURCE_NOT_FOUND', 404);
      if (!isPlanEditor(access.role, access.plan_edit_policy, access.selected_editor))
        return fail('PERMISSION_DENIED', 403);
      const saved = await receiptById(client, operation);
      if (saved)
        return verifyReceipt(saved, { operationType, actorUserId: actor, requestHash, tripId }) as {
          version: PlanVersion;
          items: Record<string, unknown>[];
        };
      if (access.archived_at !== null) return fail('STATE_CONFLICT', 409);
      if (access.plan_version !== expected)
        return fail('VERSION_CONFLICT', 409, { plan_version: access.plan_version });
      const assignees = [
        ...new Set(items.flatMap((item) => item.assigned_member_id ?? [])),
      ];
      if (assignees.length) {
        const active = new Set(
          (
            await client.query<{ id: string }>(
              'SELECT id FROM trip_members WHERE trip_id=$1 AND left_at IS NULL AND id=ANY($2::uuid[])',
              [tripId, assignees],
            )
          ).rows.map((row) => row.id),
        );
        const wrong = items.findIndex(
          (item) => item.assigned_member_id && !active.has(item.assigned_member_id),
        );
        if (wrong >= 0) return invalidPackingItem(wrong, 'assigned_member_id');
      }
      if (access.plan_version >= MAX_INT32 || access.export_revision >= MAX_INT32)
        return fail('STATE_CONFLICT', 409);
      // The list is ordered by created_at, so one microsecond per item keeps the request order.
      const inserted = await client.query<PackingRow>(
        `INSERT INTO packing_items(trip_id,created_by_user_id,name,quantity,unit,note,category,
           assigned_member_id,due_at,created_at,updated_at)
         SELECT $1,$2,i.name,i.quantity,i.unit,i.note,i.category,i.assigned_member_id,i.due_at,
           now()+i.ord*interval '1 microsecond',now()
         FROM ROWS FROM (jsonb_to_recordset($3::jsonb) AS (name text,quantity numeric,unit text,
           note text,category text,assigned_member_id uuid,due_at timestamptz)) WITH ORDINALITY
           AS i(name,quantity,unit,note,category,assigned_member_id,due_at,ord)
         ORDER BY i.ord
         RETURNING ${packingColumns}`,
        [tripId, actor, JSON.stringify(items)],
      );
      if (inserted.rows.length !== items.length) throw new Error('Packing batch insert mismatch');
      const version = (
        await client.query<PlanVersion>(
          'UPDATE trips SET plan_version=plan_version+1,export_revision=export_revision+1,updated_at=now() WHERE id=$1 RETURNING id AS trip_id,plan_version,export_revision',
          [tripId],
        )
      ).rows[0]!;
      await client.query(
        'INSERT INTO trip_audit_logs(trip_id,actor_user_id,action,entity_type,entity_id,from_version,to_version,details,correlation_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)',
        [
          tripId,
          actor,
          operationType,
          'PACKING_ITEM',
          inserted.rows[0]!.id,
          access.plan_version,
          version.plan_version,
          JSON.stringify({ item_ids: inserted.rows.map((row) => row.id) }),
          correlationId,
        ],
      );
      await insertPlanUpdated(client, {
        tripId,
        actorUserId: actor,
        operationId: operation,
        correlationId,
        planVersion: version.plan_version,
        changes: inserted.rows.map(({ id }) => ({ type: 'PACKING_ITEM', id, action: 'UPSERT' })),
      });
      const outcome = {
        version,
        items: inserted.rows.map((row) => ({
          ...projectPackingItem(row, version.plan_version),
          can_change_completion: true,
        })),
      };
      await insertReceipt(client, {
        operationId: operation,
        tripId,
        operationType,
        actorUserId: actor,
        requestHash,
        contextRevision: version.plan_version,
        outcome,
        commandPayload: { items, expected },
      });
      return outcome;
    });
  }
}
