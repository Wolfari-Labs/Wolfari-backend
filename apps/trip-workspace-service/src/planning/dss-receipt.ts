import type { ApplyGroup } from '@wolfari/dss-core';
import { fail, iso } from '../trip-common';
import { canonicalHash, invalid } from './dss-input';
import {
  hasNewConflict,
  projectGroups,
  type ProjectedRoute,
  type StoredRoute,
} from './dss-proposal';

export type Applied = {
  outcome: 'APPLIED' | 'NO_CHANGE';
  item_ids: readonly string[];
  created: { candidate_visit_id: string; activity_id: string }[];
  /** Order of the whole plan before Apply. Absent in receipts written before Undo existed. */
  previous_order?: readonly string[];
  /** Plan version that Undo produced. */
  undone_plan_version?: number;
};
export interface RouteRow {
  id: string;
  trip_id: string;
  recommendation_type: string;
  proposal: StoredRoute;
  input_hash: string;
  evidence_hash: string;
  proposal_schema_version: string;
  status: string;
  created_at: Date | string;
  expires_at: Date | string;
  expired: boolean;
  base_plan_version: number;
  applied_plan_version: number | null;
  apply_outcome: Applied | null;
}
export const ROUTE_COLUMNS =
  'id,trip_id,recommendation_type,proposal,input_hash,evidence_hash,proposal_schema_version,status,created_at,expires_at,base_plan_version,applied_plan_version,apply_outcome,(expires_at <= clock_timestamp()) AS expired';

export const undoable = (outcome: Applied | null): boolean =>
  outcome?.outcome === 'APPLIED' &&
  outcome.previous_order !== undefined &&
  outcome.undone_plan_version === undefined;

export function publicRoute(row: RouteRow, editor: boolean) {
  const { decision, scope } = row.proposal;
  const expired = row.status === 'PREVIEWED' && row.expired;
  const applied = row.apply_outcome;
  return {
    ...decision,
    recommendation_id: row.id,
    id: row.id,
    trip_id: row.trip_id,
    type: 'ROUTE_ORDER',
    status: expired ? 'EXPIRED' : row.status,
    input_plan_version: row.base_plan_version,
    base_plan_version: row.base_plan_version,
    input_hash: row.input_hash,
    evidence_hash: row.evidence_hash,
    generated_at: iso(row.created_at),
    expires_at: iso(row.expires_at),
    scope,
    applicable: decision.apply_groups.length > 0,
    can_apply: editor && row.status === 'PREVIEWED' && !expired && decision.apply_groups.length > 0,
    can_undo: editor && undoable(applied),
    applied_plan_version: row.applied_plan_version,
    ...(applied
      ? {
          applied: {
            outcome: applied.outcome,
            item_ids: applied.item_ids,
            created: applied.created,
            undone_plan_version: applied.undone_plan_version ?? null,
          },
        }
      : {}),
  };
}

/** The groups to write, taken from the stored proposal and never from the client's copy. */
export function selectedGroups(
  row: RouteRow,
  ids: readonly string[],
): { groups: ApplyGroup[]; projected: ProjectedRoute } {
  const { decision, scope, snapshot, integrity } = row.proposal;
  if (
    row.proposal_schema_version !== 'dss-route-v1' ||
    integrity !== canonicalHash({ decision, scope, snapshot }) ||
    row.input_hash !== canonicalHash({ scope, snapshot, versions: decision.versions }) ||
    row.evidence_hash !==
      canonicalHash({
        versions: decision.versions,
        evidence: decision.provider_evidence,
        decision_evidence_hash: decision.decision_evidence_hash ?? null,
      })
  )
    return fail('STATE_CONFLICT', 409, { reason: 'NEW_PREVIEW_REQUIRED' });
  const groups = decision.apply_groups.filter((g) => ids.includes(g.item_id));
  if (groups.length !== ids.length) return invalid('PARTIAL_DEPENDENCY_GROUP');
  const projected = projectGroups(snapshot, groups);
  if (scope.apply_mode === 'ORDER_AND_TIME' && hasNewConflict(snapshot, projected))
    return fail('STATE_CONFLICT', 409, { reason: 'NEW_PREVIEW_REQUIRED' });
  return { groups, projected };
}
