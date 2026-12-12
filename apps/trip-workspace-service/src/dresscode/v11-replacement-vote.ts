import { digest } from '../trip-common';
import type { Attribute } from './v11-domain';
import { eligibleAt, stamp, type TypedProposal, type V11State } from './v11-read-model';

export type ReplacementVoteSummary = {
  eligible_voter_count: number;
  required_votes: number;
  deadline_at: string | null;
  deadline_reached: boolean;
  majority_option_ids: Partial<Record<Attribute, string[]>>;
  has_majority: boolean;
  support_count: number;
};

/**
 * One member supports one complete selection, even for historical independent
 * questions. Separate attribute majorities or older partial rounds cannot
 * manufacture a group decision.
 */
export function replacementVote(state: V11State, proposal: TypedProposal, now: string) {
  const base = state.decisions.find(
    (decision) =>
      decision.active &&
      decision.scope_key === proposal.scope_key &&
      decision.proposal_id !== proposal.id,
  );
  if (!base) return null;
  const rounds = state.rounds.filter(
    (round) => round.proposal_id === proposal.id && round.status !== 'CANCELLED',
  );
  const latest = rounds.at(-1);
  const deadline = latest ? stamp(latest.closes_at) : null;
  const deadlineReached = deadline !== null && Date.parse(now) >= Date.parse(deadline);
  const cutoff = deadlineReached ? deadline! : now;
  const eligible = eligibleAt(state.members, cutoff);
  const requiredVotes = Math.floor(eligible.size / 2) + 1;
  const completeBallot = Boolean(
    latest &&
    (latest.status !== 'CLOSED' ||
      (latest.cutoff_at !== null && stamp(latest.cutoff_at) === stamp(latest.closes_at))) &&
    proposal.required_attributes.every((attribute) => latest.attributes.includes(attribute)),
  );
  const sources = proposal.required_attributes.map((attribute) => ({
    attribute,
    round: completeBallot ? latest : undefined,
  }));
  const choices = new Map<
    string,
    { selections: Partial<Record<Attribute, string>>; supporters: number }
  >();
  for (const memberId of eligible) {
    const selections: Partial<Record<Attribute, string>> = {};
    for (const { attribute, round } of sources) {
      if (!round) continue;
      const voteCutoff = Math.min(
        Date.parse(cutoff),
        new Date(round.closes_at).getTime(),
        round.status === 'CLOSED' && round.cutoff_at
          ? new Date(round.cutoff_at).getTime()
          : Number.POSITIVE_INFINITY,
      );
      const vote = state.votes.find(
        (entry) =>
          entry.member_id === memberId &&
          entry.poll_id === round.id &&
          entry.attribute === attribute &&
          new Date(entry.updated_at).getTime() <= voteCutoff,
      );
      if (
        vote &&
        state.options.some(
          (option) =>
            option.id === vote.option_id &&
            option.round_id === round.id &&
            option.attribute === attribute,
        )
      )
        selections[attribute] = vote.option_id;
    }
    if (proposal.required_attributes.some((attribute) => !selections[attribute])) continue;
    const options = proposal.required_attributes.map((attribute) =>
      state.options.find((option) => option.id === selections[attribute])!,
    );
    if (
      options.some((option) => option.combination_id) &&
      (options.some((option) => !option.combination_id) ||
        new Set(options.map((option) => option.combination_id)).size !== 1)
    )
      continue;
    const key = digest(proposal.required_attributes.map((attribute) => selections[attribute]));
    const existing = choices.get(key);
    if (existing) existing.supporters++;
    else choices.set(key, { selections, supporters: 1 });
  }
  const leading = [...choices.values()].sort(
    (left, right) => right.supporters - left.supporters,
  )[0];
  const hasMajority = Boolean(leading && leading.supporters >= requiredVotes);
  const majorityIds = hasMajority
    ? Object.fromEntries(
        proposal.required_attributes.map((attribute) => [
          attribute,
          [leading!.selections[attribute]!],
        ]),
      )
    : {};
  const selection = (value: { selection_mode: string; activity_ids: string[] }) => ({
    mode: value.selection_mode,
    activities: [...value.activity_ids].sort(),
  });
  const unchanged =
    hasMajority &&
    digest(selection(proposal)) === digest(selection(base.snapshot)) &&
    proposal.required_attributes.every((attribute) => {
      const option = state.options.find((entry) => entry.id === leading!.selections[attribute]);
      const original = base.attributes[attribute]?.rule;
      return option && original && digest(option.value) === digest(original);
    });
  const summary: ReplacementVoteSummary = {
    eligible_voter_count: eligible.size,
    required_votes: requiredVotes,
    deadline_at: deadline,
    deadline_reached: deadlineReached,
    majority_option_ids: majorityIds,
    has_majority: hasMajority,
    support_count: leading?.supporters ?? 0,
  };
  return { summary, unchanged, completeBallot };
}
