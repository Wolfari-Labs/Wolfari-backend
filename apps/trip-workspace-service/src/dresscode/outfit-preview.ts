import { fail, uuid } from '../trip-common';
import { keys, object } from './domain';
import { normalizeOutfitVisit, type OutfitActivityContext } from './concept-recommendation';
import { DRESSCODE_V13_PLACE_TYPE_LABELS_VI, v13Categories } from './dresscode-v13-policy';

const contextFields = [
  'place_type_tags',
  'planned_duration_hours',
  'visit_time_band',
  'plan_date',
] as const;
type ContextField = (typeof contextFields)[number];
const tags = new Set(Object.keys(DRESSCODE_V13_PLACE_TYPE_LABELS_VI));

function invalid(reason: string): never {
  return fail('VALIDATION_FAILED', 400, { reason });
}

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * User-confirmed missing facts are used for this read-only preview only.
 * A client cannot replace persisted facts, claim venue approval or remove a block.
 */
export function fillMissingOutfitContext(
  activities: readonly OutfitActivityContext[],
  raw: unknown,
): OutfitActivityContext[] {
  if (raw === undefined) return activities.map((activity) => ({ ...activity }));
  if (!Array.isArray(raw) || raw.length > 200) return invalid('INVALID_VISIT_CONTEXTS');
  const byId = new Map(activities.map((activity) => [activity.id, activity]));
  const updates = new Map<string, Partial<OutfitActivityContext>>();
  for (const entry of raw) {
    const value = object(entry);
    keys(value, ['activity_id', ...contextFields]);
    const id = uuid(value.activity_id);
    const activity = byId.get(id);
    if (!activity) return invalid('ACTIVITY_OUTSIDE_SCOPE');
    if (updates.has(id)) return invalid('DUPLICATE_VISIT_CONTEXT');
    const existing = normalizeOutfitVisit(activity);
    const update: Partial<OutfitActivityContext> = {};
    for (const field of contextFields) {
      if (!Object.hasOwn(value, field)) continue;
      const known =
        field === 'place_type_tags'
          ? [...existing.place_type_tags, ...v13Categories(activity)]
          : existing[field];
      if (Array.isArray(known) ? known.length > 0 : known !== null)
        return invalid('VISIT_CONTEXT_ALREADY_KNOWN');
      if (field === 'place_type_tags') {
        const supplied = value[field];
        if (
          !Array.isArray(supplied) ||
          supplied.length === 0 ||
          supplied.length > tags.size ||
          supplied.some((tag) => typeof tag !== 'string' || !tags.has(tag)) ||
          new Set(supplied).size !== supplied.length
        )
          return invalid('INVALID_PLACE_TYPE_TAGS');
        update.place_type_tags = [...supplied];
      } else if (field === 'planned_duration_hours') {
        const hours = value[field];
        if (
          typeof hours !== 'number' ||
          !Number.isFinite(hours) ||
          !Number.isFinite(hours * 3_600_000) ||
          hours <= 0
        )
          return invalid('INVALID_VISIT_DURATION');
        update.planned_duration_hours = hours;
      } else if (field === 'visit_time_band') {
        if (!['morning', 'afternoon', 'evening'].includes(value[field] as string))
          return invalid('INVALID_VISIT_TIME');
        update.visit_time_band = value[field] as string;
      } else if (field === 'plan_date') {
        if (!validDate(value[field])) return invalid('INVALID_VISIT_DATE');
        update.plan_date = value[field];
      }
    }
    if (!Object.keys(update).length) return invalid('EMPTY_VISIT_CONTEXT');
    updates.set(id, update);
  }
  return activities.map((activity) => ({
    ...activity,
    ...(activity.id ? updates.get(activity.id) : {}),
  }));
}

export type OutfitPreviewContextField = ContextField;
