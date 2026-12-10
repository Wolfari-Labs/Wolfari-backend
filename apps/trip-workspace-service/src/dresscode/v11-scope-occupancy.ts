import { fail } from '../trip-common';
import type { LegacyDecision, TypedDecision, TypedProposal } from './v11-read-model';

type OccupancyState = {
  proposals: readonly Pick<TypedProposal, 'id' | 'scope_key' | 'status'>[];
  decisions: readonly Pick<TypedDecision, 'id' | 'proposal_id' | 'scope_key' | 'active'>[];
  legacy?: readonly Record<string, unknown>[];
  legacy_decisions?: readonly Pick<LegacyDecision, 'id' | 'proposal_id' | 'scope_key' | 'active'>[];
};

/** The caller holds the Trip lock. Nested scopes keep their existing inheritance rules. */
export function assertTypedDresscodeScopeAvailable(
  state: OccupancyState,
  scopeKey: string,
  options: { excludeProposalId?: string; baseDecisionId?: string | null } = {},
) {
  const pending = state.proposals.find(
    (proposal) =>
      proposal.id !== options.excludeProposalId &&
      proposal.scope_key === scopeKey &&
      ['DRAFT', 'VOTING', 'CLOSED'].includes(proposal.status),
  );
  if (pending)
    return fail('STATE_CONFLICT', 409, {
      reason: 'REPLACEMENT_PENDING',
      scope_key: scopeKey,
      existing_proposal_id: pending.id,
      existing_status: pending.status,
    });
  const legacy = state.legacy?.find(
    (entry) =>
      entry.reserves_scope !== false &&
      ((entry.scope_type === 'TRIP' && scopeKey === 'TRIP') ||
        (entry.scope_type === 'DAY' && scopeKey === `DAY:${entry.plan_date}`) ||
        (entry.scope_type === 'ACTIVITY' && scopeKey === `ACTIVITY:${entry.activity_id}`)),
  );
  if (legacy)
    return fail('STATE_CONFLICT', 409, {
      reason: 'DRESSCODE_SCOPE_OCCUPIED',
      scope_key: scopeKey,
      ...(typeof legacy.id === 'string' ? { existing_dress_code_id: legacy.id } : {}),
      existing_status: 'CONFIRMED',
    });
  const legacyDecision = state.legacy_decisions?.find(
    (decision) => decision.active && decision.scope_key === scopeKey,
  );
  if (legacyDecision)
    return fail('STATE_CONFLICT', 409, {
      reason: 'DRESSCODE_SCOPE_OCCUPIED',
      scope_key: scopeKey,
      existing_proposal_id: legacyDecision.proposal_id,
      existing_status: 'CONFIRMED',
    });
  const active = state.decisions.find(
    (decision) => decision.active && decision.scope_key === scopeKey,
  );
  if (active && active.id !== options.baseDecisionId)
    return fail('STATE_CONFLICT', 409, {
      reason: 'DRESSCODE_SCOPE_OCCUPIED',
      scope_key: scopeKey,
      existing_proposal_id: active.proposal_id,
      existing_status: 'CONFIRMED',
    });
}
