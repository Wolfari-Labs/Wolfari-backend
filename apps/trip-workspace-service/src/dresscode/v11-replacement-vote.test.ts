import { describe, expect, it } from 'vitest';
import { replacementVote } from './v11-replacement-vote';
import type { Attribute } from './v11-domain';
import type {
  TypedDecision,
  TypedProposal,
  TypedRound,
  TypedStoredOption,
  V11State,
} from './v11-read-model';

const openedAt = '2026-12-10T00:00:00.000Z';
const deadline = '2026-12-11T00:00:00.000Z';
const beforeDeadline = '2026-12-10T12:00:00.000Z';
const afterDeadline = '2026-12-12T00:00:00.000Z';

function fixture(memberCount = 6, paired = false) {
  const proposal = {
    id: 'replacement',
    scope_key: 'TRIP',
    scope_type: 'TRIP',
    selection_mode: 'ALL',
    activity_ids: [],
    status: 'VOTING',
    required_attributes: ['COLOR', 'GARMENT'],
  } as unknown as TypedProposal;
  const round = {
    id: 'round',
    proposal_id: proposal.id,
    attributes: ['COLOR', 'GARMENT'],
    opened_at: openedAt,
    closes_at: deadline,
    cutoff_at: null,
    status: 'OPEN',
  } as TypedRound;
  const options = [
    {
      id: 'color-a',
      attribute: 'COLOR',
      value: { mode: 'FIXED', primary_color: { name_vi: 'Blue', hex: '#0000FF' } },
      combination_id: paired ? 'pair-a' : null,
    },
    {
      id: 'color-b',
      attribute: 'COLOR',
      value: { mode: 'FIXED', primary_color: { name_vi: 'White', hex: '#FFFFFF' } },
      combination_id: paired ? 'pair-b' : null,
    },
    {
      id: 'garment-a',
      attribute: 'GARMENT',
      value: { mode: 'REQUIRED', name: 'Ao dai' },
      combination_id: paired ? 'pair-a' : null,
    },
    {
      id: 'garment-b',
      attribute: 'GARMENT',
      value: { mode: 'REQUIRED', name: 'Casual' },
      combination_id: paired ? 'pair-b' : null,
    },
  ].map((option) => ({
    ...option,
    proposal_id: proposal.id,
    round_id: round.id,
  })) as TypedStoredOption[];
  const base = {
    id: 'official-decision',
    proposal_id: 'official',
    scope_key: proposal.scope_key,
    active: true,
    snapshot: { selection_mode: 'ALL', activity_ids: [] },
    attributes: {
      COLOR: { rule: { mode: 'FREE' }, provenance: { origin: 'DIRECT' } },
      GARMENT: { rule: { mode: 'FREE' }, provenance: { origin: 'DIRECT' } },
    },
  } as unknown as TypedDecision;
  const state: V11State = {
    proposals: [proposal],
    rounds: [round],
    options,
    votes: [],
    decisions: [base],
    members: Array.from({ length: memberCount }, (_, index) => ({
      id: `member-${index}`,
      user_id: index === 0 ? 'owner' : `user-${index}`,
      joined_at: openedAt,
      left_at: null,
    })),
    activities: [],
    legacy: [],
    legacy_decisions: [],
  };
  return { state, proposal, round, base };
}

type Fixture = ReturnType<typeof fixture>;
const choiceA = { COLOR: 'color-a', GARMENT: 'garment-a' } as const;
const choiceB = { COLOR: 'color-b', GARMENT: 'garment-b' } as const;

function vote(
  test: Fixture,
  memberIndexes: number[],
  selections: Partial<Record<Attribute, string>> = choiceA,
  roundId = test.round.id,
) {
  for (const memberIndex of memberIndexes)
    for (const [attribute, optionId] of Object.entries(selections))
      test.state.votes.push({
        poll_id: roundId,
        member_id: `member-${memberIndex}`,
        attribute: attribute as Attribute,
        option_id: optionId,
        updated_at: openedAt,
      });
}

describe('replacement Dresscode whole-choice majority', () => {
  it('requires four of six members and gives the owner one ordinary vote', () => {
    const test = fixture();
    vote(test, [0, 1, 2]);
    expect(replacementVote(test.state, test.proposal, afterDeadline)?.summary).toMatchObject({
      eligible_voter_count: 6,
      required_votes: 4,
      support_count: 3,
      has_majority: false,
      majority_option_ids: {},
    });
    vote(test, [3]);
    expect(replacementVote(test.state, test.proposal, afterDeadline)?.summary).toMatchObject({
      support_count: 4,
      has_majority: true,
      majority_option_ids: { COLOR: ['color-a'], GARMENT: ['garment-a'] },
    });
  });

  it('does not turn two votes among ten members into approval by ignoring abstentions', () => {
    const test = fixture(10);
    vote(test, [0, 1]);
    expect(replacementVote(test.state, test.proposal, afterDeadline)?.summary).toMatchObject({
      eligible_voter_count: 10,
      required_votes: 6,
      support_count: 2,
      has_majority: false,
    });
  });

  it('retains the official rule for an exact-half tie', () => {
    const test = fixture(6);
    vote(test, [0, 1, 2]);
    vote(test, [3, 4, 5], choiceB);
    expect(replacementVote(test.state, test.proposal, afterDeadline)).toMatchObject({
      unchanged: false,
      summary: { support_count: 3, has_majority: false, majority_option_ids: {} },
    });
  });

  it('does not combine independent attribute majorities supported by different members', () => {
    const test = fixture(5);
    vote(test, [0, 1], { COLOR: 'color-a', GARMENT: 'garment-b' });
    vote(test, [2]);
    vote(test, [3, 4], { COLOR: 'color-b', GARMENT: 'garment-a' });
    expect(replacementVote(test.state, test.proposal, afterDeadline)).toMatchObject({
      completeBallot: true,
      summary: { required_votes: 3, support_count: 2, has_majority: false },
    });
  });

  it.each([false, true])(
    'recognizes one coherent complete majority for a paired=%s ballot',
    (paired) => {
      const test = fixture(5, paired);
      vote(test, [0, 1, 2]);
      vote(test, [3], choiceB);
      expect(replacementVote(test.state, test.proposal, afterDeadline)).toMatchObject({
        completeBallot: true,
        summary: {
          required_votes: 3,
          support_count: 3,
          has_majority: true,
          majority_option_ids: { COLOR: ['color-a'], GARMENT: ['garment-a'] },
        },
      });
    },
  );

  it.each(['mixed-pairs', 'missing-pair'] as const)(
    'excludes malformed %s selections rather than counting their separate attributes',
    (malformation) => {
      const test = fixture(5, true);
      if (malformation === 'missing-pair')
        test.state.options.find((option) => option.id === 'garment-b')!.combination_id = null;
      vote(test, [0, 1, 2, 3], { COLOR: 'color-a', GARMENT: 'garment-b' });
      expect(replacementVote(test.state, test.proposal, afterDeadline)?.summary).toMatchObject({
        support_count: 0,
        has_majority: false,
        majority_option_ids: {},
      });
    },
  );

  it('reports live support but does not report the deadline reached when everyone voted early', () => {
    const test = fixture(3);
    vote(test, [0, 1, 2]);
    expect(replacementVote(test.state, test.proposal, beforeDeadline)?.summary).toMatchObject({
      deadline_at: deadline,
      deadline_reached: false,
      has_majority: true,
      support_count: 3,
    });
  });

  it('counts only members eligible at the live cutoff, including a member who will leave later', () => {
    const test = fixture(6);
    test.state.members[0]!.left_at = '2026-12-10T06:00:00.000Z';
    test.state.members[1]!.joined_at = '2026-12-10T18:00:00.000Z';
    test.state.members[2]!.left_at = '2026-12-10T18:00:00.000Z';
    vote(test, [0, 1, 2, 3, 4]);
    expect(replacementVote(test.state, test.proposal, beforeDeadline)?.summary).toMatchObject({
      eligible_voter_count: 4,
      required_votes: 3,
      support_count: 3,
      has_majority: true,
    });
  });

  it('freezes membership at the deadline despite later joins and departures', () => {
    const test = fixture(5);
    vote(test, [0, 1, 2]);
    const atDeadline = replacementVote(test.state, test.proposal, deadline);
    test.state.members[0]!.left_at = '2026-12-11T01:00:00.000Z';
    test.state.members.push({
      id: 'later-member',
      user_id: 'later-user',
      joined_at: '2026-12-11T02:00:00.000Z',
      left_at: null,
    });
    expect(replacementVote(test.state, test.proposal, afterDeadline)).toEqual(atDeadline);
  });

  it('excludes a departure exactly at cutoff and includes a join exactly at cutoff', () => {
    const test = fixture(3);
    vote(test, [0, 2]);
    test.state.members[0]!.left_at = deadline;
    test.state.members[1]!.joined_at = deadline;
    expect(replacementVote(test.state, test.proposal, deadline)?.summary).toMatchObject({
      eligible_voter_count: 2,
      required_votes: 2,
      support_count: 1,
      has_majority: false,
    });
  });

  it('cannot produce approval with zero eligible members', () => {
    const test = fixture(0);
    expect(replacementVote(test.state, test.proposal, afterDeadline)?.summary).toMatchObject({
      eligible_voter_count: 0,
      required_votes: 1,
      support_count: 0,
      has_majority: false,
    });
  });

  it('distinguishes an unchanged official rule from identical rules with changed activity coverage', () => {
    const test = fixture(3);
    vote(test, [0, 1, 2]);
    for (const attribute of test.proposal.required_attributes)
      test.base.attributes[attribute]!.rule = structuredClone(
        test.state.options.find((option) => option.id === choiceA[attribute])!.value,
      ) as never;
    expect(replacementVote(test.state, test.proposal, afterDeadline)?.unchanged).toBe(true);
    test.proposal.selection_mode = 'SELECTED';
    test.proposal.activity_ids = ['activity'];
    expect(replacementVote(test.state, test.proposal, afterDeadline)?.unchanged).toBe(false);
  });

  it('requires a complete latest ballot instead of composing results from historical partial rounds', () => {
    const test = fixture(3);
    test.round.attributes = ['COLOR'];
    test.round.status = 'CLOSED';
    test.round.cutoff_at = deadline;
    const latest = {
      ...test.round,
      id: 'garment-round',
      attributes: ['GARMENT'],
      closes_at: '2026-12-12T00:00:00.000Z',
      cutoff_at: '2026-12-12T00:00:00.000Z',
    } as TypedRound;
    test.state.rounds.push(latest);
    test.state.options
      .filter((option) => option.attribute === 'GARMENT')
      .forEach((option) => {
        option.round_id = latest.id;
      });
    vote(test, [0, 1, 2], { COLOR: 'color-a' });
    vote(test, [0, 1, 2], { GARMENT: 'garment-a' }, latest.id);
    expect(replacementVote(test.state, test.proposal, afterDeadline)).toMatchObject({
      completeBallot: false,
      summary: { deadline_reached: true, has_majority: false, support_count: 0 },
    });
  });

  it('does not count late votes or incomplete answers as complete approval', () => {
    const test = fixture(5);
    vote(test, [0, 1]);
    vote(test, [2, 3], { COLOR: 'color-a' });
    vote(test, [4]);
    test.state.votes
      .filter((entry) => entry.member_id === 'member-4')
      .forEach((entry) => {
        entry.updated_at = '2026-12-11T00:00:00.001Z';
      });
    expect(replacementVote(test.state, test.proposal, afterDeadline)?.summary).toMatchObject({
      required_votes: 3,
      support_count: 2,
      has_majority: false,
    });
  });

  it('keeps a replacement draft without a published round unapproved', () => {
    const test = fixture(3);
    test.state.rounds = [];
    expect(replacementVote(test.state, test.proposal, afterDeadline)).toMatchObject({
      completeBallot: false,
      summary: {
        deadline_at: null,
        deadline_reached: false,
        support_count: 0,
        has_majority: false,
      },
    });
  });

  it('only reads poll evidence without mutating votes, decisions or membership', () => {
    const test = fixture(5, true);
    vote(test, [0, 1, 2]);
    const before = structuredClone(test.state);
    replacementVote(test.state, test.proposal, beforeDeadline);
    replacementVote(test.state, test.proposal, afterDeadline);
    expect(test.state).toEqual(before);
  });

  it.each(['missing', 'inactive', 'same-proposal', 'other-scope'] as const)(
    'leaves fresh poll semantics alone when the official base is %s',
    (base) => {
      const test = fixture();
      if (base === 'missing') test.state.decisions = [];
      else if (base === 'inactive') test.base.active = false;
      else if (base === 'same-proposal') test.base.proposal_id = test.proposal.id;
      else test.base.scope_key = 'DAY:2026-12-11';
      expect(replacementVote(test.state, test.proposal, afterDeadline)).toBeNull();
    },
  );
});
