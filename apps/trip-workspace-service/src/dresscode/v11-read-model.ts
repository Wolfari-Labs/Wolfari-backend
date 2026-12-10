import type { QueryClient } from '../trip-common';
import { getOutfitReferenceImage } from './outfit-catalog';
import {
  coversActivity,
  resolveEffectiveDresscode,
  type ConfirmedScope,
  type EffectiveActivity,
} from './effective-dresscode';
import {
  roundProgress,
  tallyQuestion,
  type Attribute,
  type QuestionTally,
  type ScopeSelection,
  type TypedRule,
} from './v11-domain';

export type FrozenResult = QuestionTally & {
  poll_id: string;
  cutoff_at: string;
  eligible_member_ids: string[];
};
export type TypedProposal = ScopeSelection & {
  id: string;
  trip_id: string;
  title: string;
  instruction: string | null;
  status: 'DRAFT' | 'VOTING' | 'CLOSED' | 'CONFIRMED' | 'CANCELLED';
  version: number;
  required_attributes: Attribute[];
  base_fingerprint: string;
  ready_results: Partial<Record<Attribute, FrozenResult>>;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
  deleted_at?: Date | string | null;
  deleted_by?: string | null;
};
export type TypedRound = {
  id: string;
  trip_id: string;
  proposal_id: string;
  round_number: number;
  attributes: Attribute[];
  status: 'OPEN' | 'CLOSED' | 'CANCELLED';
  version: number;
  opened_at: Date | string;
  closes_at: Date | string;
  cutoff_at: Date | string | null;
  first_vote_at: Date | string | null;
  results: Partial<Record<Attribute, FrozenResult>>;
  opened_by: string;
};
export type TypedStoredOption = {
  id: string;
  trip_id: string;
  proposal_id: string;
  round_id: string | null;
  attribute: Attribute;
  label: string;
  value: TypedRule;
  position: number;
  media_ids: string[];
  created_by: string;
  description: string | null;
  outfit_id: string | null;
  combination_id?: string | null;
  reference_image?: ReturnType<typeof getOutfitReferenceImage>;
};
export type TypedStoredVote = {
  poll_id: string;
  attribute: Attribute;
  member_id: string;
  option_id: string;
  updated_at: Date | string;
};
export type TypedDecision = {
  id: string;
  trip_id: string;
  proposal_id: string;
  scope_key: string;
  scope_version: number;
  active: boolean;
  attributes: ConfirmedScope['attributes'];
  snapshot: ScopeSelection & { title: string };
  coverage: string[];
  effective_at: Date | string;
  ended_at: Date | string | null;
  decided_by: string;
};
export type DresscodeActivity = EffectiveActivity & { title: string; activity_type: string };
export type DresscodeMember = {
  id: string;
  user_id: string;
  joined_at: Date | string;
  left_at: Date | string | null;
};
export type LegacyDecision = ScopeSelection & {
  id: string;
  proposal_id: string;
  option_id: string;
  colors: { name_vi: string; hex: string }[];
  instruction: string | null;
  label: string;
  poll_id: string | null;
  active: boolean;
};
export type V11State = {
  proposals: TypedProposal[];
  rounds: TypedRound[];
  options: TypedStoredOption[];
  votes: TypedStoredVote[];
  decisions: TypedDecision[];
  activities: DresscodeActivity[];
  members: DresscodeMember[];
  legacy: Record<string, unknown>[];
  legacy_decisions: LegacyDecision[];
};
export const stamp = (value: Date | string) => new Date(value).toISOString();
export const scopesOf = (state: Pick<V11State, 'decisions'>): ConfirmedScope[] =>
  state.decisions
    .filter((d) => d.active)
    .map((d) => ({
      ...d.snapshot,
      decision_id: d.id,
      attributes: d.attributes,
      active: true,
    }));
export const eligibleAt = (members: DresscodeMember[], cutoff: Date | string) => {
  const at = new Date(cutoff).getTime();
  return new Set(
    members
      .filter(
        (m) =>
          new Date(m.joined_at).getTime() <= at &&
          (m.left_at === null || new Date(m.left_at).getTime() > at),
      )
      .map((m) => m.id),
  );
};
export function effectiveMap(state: V11State, scopes = scopesOf(state)) {
  return Object.fromEntries(
    state.activities.map((a) => [a.id, resolveEffectiveDresscode(a, scopes)]),
  );
}
/** Shared, read-only snapshot loader. The caller owns transaction isolation and authorization. */
export async function loadV11State(client: QueryClient, tripId: string): Promise<V11State> {
  // A transaction owns one PostgreSQL connection; run its queries in order.
  const proposals = await client.query<TypedProposal>(
    `SELECT *,to_char(plan_date,'YYYY-MM-DD') AS plan_date FROM dresscode_v11_proposals WHERE trip_id=$1 ORDER BY created_at,id`,
    [tripId],
  );
  const rounds = await client.query<TypedRound>(
    'SELECT * FROM dresscode_v11_rounds WHERE trip_id=$1 ORDER BY round_number,id',
    [tripId],
  );
  const options = await client.query<TypedStoredOption>(
    'SELECT * FROM dresscode_v11_options WHERE trip_id=$1 ORDER BY position,id',
    [tripId],
  );
  const votes = await client.query<TypedStoredVote>(
    'SELECT * FROM dresscode_v11_votes WHERE trip_id=$1',
    [tripId],
  );
  const decisions = await client.query<TypedDecision>(
    'SELECT * FROM dresscode_v11_decisions WHERE trip_id=$1 ORDER BY scope_version,id',
    [tripId],
  );
  const activities = await client.query<DresscodeActivity>(
    `SELECT a.id,a.title,a.activity_type,
      coalesce(to_char(a.starts_at AT TIME ZONE t.timezone,'YYYY-MM-DD'),to_char(a.scheduled_date,'YYYY-MM-DD')) AS plan_date,
      extract(hour FROM a.starts_at AT TIME ZONE t.timezone)::integer AS local_hour,s.session
      FROM activities a JOIN trips t ON t.id=a.trip_id
      LEFT JOIN dresscode_v11_session_assignments s ON s.trip_id=a.trip_id AND s.activity_id=a.id
      WHERE a.trip_id=$1 ORDER BY a.position,a.id`,
    [tripId],
  );
  const members = await client.query<DresscodeMember>(
    'SELECT id,user_id,joined_at,left_at FROM trip_members WHERE trip_id=$1',
    [tripId],
  );
  const legacy = await client.query<Record<string, unknown>>(
    `SELECT c.id,c.label,c.description,c.scope_type,to_char(c.plan_date,'YYYY-MM-DD') AS plan_date,c.activity_id,c.source,
      (c.reference_image_key IS NOT NULL) AS reference_image_available,
      (NOT EXISTS(SELECT 1 FROM dresscode_decisions d WHERE d.trip_id=c.trip_id AND d.legacy_dress_code_id=c.id)
        OR EXISTS(SELECT 1 FROM dresscode_decisions d WHERE d.trip_id=c.trip_id AND d.legacy_dress_code_id=c.id AND d.active)) AS reserves_scope
      FROM dress_codes c WHERE c.trip_id=$1 ORDER BY c.created_at,c.id`,
    [tripId],
  );
  const oldDecisions = await client.query<LegacyDecision>(
    `SELECT d.id,d.proposal_id,d.option_id,d.active,p.scope_type,p.scope_key,p.target_id,
      to_char(p.plan_date,'YYYY-MM-DD') AS plan_date,p.session,'ALL'::text AS selection_mode,'{}'::uuid[] AS activity_ids,
      o.colors,coalesce(o.instruction,p.instruction) AS instruction,o.label,pol.id AS poll_id
      FROM dresscode_decisions d JOIN dresscode_proposals p ON p.id=d.proposal_id
      JOIN dresscode_options o ON o.id=d.option_id
      LEFT JOIN dresscode_polls pol ON pol.proposal_id=p.id
      WHERE d.trip_id=$1 AND d.active`,
    [tripId],
  );
  return {
    proposals: proposals.rows,
    rounds: rounds.rows,
    options: options.rows.map((option) => ({
      ...option,
      reference_image: getOutfitReferenceImage(option.outfit_id),
    })),
    votes: votes.rows,
    decisions: decisions.rows,
    activities: activities.rows,
    members: members.rows,
    legacy: legacy.rows,
    legacy_decisions: oldDecisions.rows,
  };
}
export function roundView(state: V11State, round: TypedRound, membershipId: string, now: string) {
  const cutoff =
    round.status === 'CLOSED'
      ? stamp(round.cutoff_at!)
      : new Date(round.closes_at).getTime() < new Date(now).getTime()
        ? stamp(round.closes_at)
        : now;
  const eligible = eligibleAt(state.members, cutoff);
  const votes = state.votes.filter(
    (v) => v.poll_id === round.id && new Date(v.updated_at).getTime() <= new Date(cutoff).getTime(),
  );
  const tally = Object.fromEntries(
    round.attributes.map((attribute) => [
      attribute,
      round.status === 'CLOSED'
        ? round.results[attribute]
        : tallyQuestion(
            state.options
              .filter((o) => o.round_id === round.id && o.attribute === attribute)
              .map((o) => o.id),
            votes.filter((v) => v.attribute === attribute),
            eligible,
          ),
    ]),
  );
  const progress = roundProgress(
    round.attributes,
    votes.map((v) => ({ ...v, attribute_type: v.attribute })),
    eligible,
  );
  return {
    ...round,
    opened_at: stamp(round.opened_at),
    closes_at: stamp(round.closes_at),
    cutoff_at: round.cutoff_at ? stamp(round.cutoff_at) : null,
    first_vote_at: round.first_vote_at ? stamp(round.first_vote_at) : null,
    ...progress,
    tally,
    my_answers: Object.fromEntries(
      votes.filter((v) => v.member_id === membershipId).map((v) => [v.attribute, v.option_id]),
    ),
    questions: round.attributes.map((attribute) => ({
      attribute,
      options: state.options.filter((o) => o.round_id === round.id && o.attribute === attribute),
    })),
  };
}
export function proposalQuestions(state: V11State, proposal: TypedProposal) {
  const rounds = state.rounds.filter((r) => r.proposal_id === proposal.id);
  return proposal.required_attributes.map((attribute) => {
    const draft = state.options.filter(
      (o) => o.proposal_id === proposal.id && o.round_id === null && o.attribute === attribute,
    );
    const latest = rounds.filter((r) => r.attributes.includes(attribute)).at(-1);
    return {
      attribute,
      options: draft.length
        ? draft
        : state.options.filter((o) => o.round_id === latest?.id && o.attribute === attribute),
    };
  });
}
export function coveredIds(state: V11State, selected: ScopeSelection) {
  return state.activities
    .filter((a) => coversActivity(a, selected))
    .map((a) => a.id)
    .sort();
}
/** Plan/PDF share the resolver without reading votes or lazily closing any round. */
export async function readEffectiveDresscode(client: QueryClient, tripId: string) {
  const decisions = (
    await client.query<TypedDecision>(
      'SELECT * FROM dresscode_v11_decisions WHERE trip_id=$1 AND active ORDER BY scope_version,id',
      [tripId],
    )
  ).rows;
  if (!decisions.length) return {};
  const activities = (
    await client.query<DresscodeActivity>(
      `SELECT a.id,a.title,a.activity_type,
    coalesce(to_char(a.starts_at AT TIME ZONE t.timezone,'YYYY-MM-DD'),to_char(a.scheduled_date,'YYYY-MM-DD')) AS plan_date,
    extract(hour FROM a.starts_at AT TIME ZONE t.timezone)::integer AS local_hour,s.session
    FROM activities a JOIN trips t ON t.id=a.trip_id
    LEFT JOIN dresscode_v11_session_assignments s ON s.activity_id=a.id AND s.trip_id=a.trip_id
    WHERE a.trip_id=$1 ORDER BY a.position,a.id`,
      [tripId],
    )
  ).rows;
  const scopes = scopesOf({ decisions });
  return Object.fromEntries(activities.map((a) => [a.id, resolveEffectiveDresscode(a, scopes)]));
}
