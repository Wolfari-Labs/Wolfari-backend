import { describe, expect, it } from 'vitest';
import {
  assertAtomicReadiness,
  assertCanFinishRound,
  assertOwner,
  assertPollRule,
  assertRoundUnlocked,
  assertWinningOption,
  assertCombinationAnswers,
  atomicReadiness,
  lockAfterVote,
  normalizeAttributes,
  normalizeBallotAnswers,
  normalizeOption,
  normalizeOptions,
  normalizeQuestions,
  normalizeRule,
  normalizeSelection,
  roundFinishability,
  roundProgress,
  tallyQuestion,
  type RoundFinishInput,
  type RoundVote,
} from './v11-domain';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const white = { mode: 'FIXED', primary_color: { name_vi: '  Trắng ', hex: '#ffffff' } };
const garment = {
  mode: 'REQUIRED',
  name: ' Áo dài ',
  accepted_variants: [' Truyền thống ', 'Cách tân'],
};
const colorVote = (member: string, option = 'white'): RoundVote => ({
  attribute_type: 'COLOR',
  member_id: member,
  option_id: option,
});
const garmentVote = (member: string, option = 'ao-dai'): RoundVote => ({
  attribute_type: 'GARMENT',
  member_id: member,
  option_id: option,
});
function round(overrides: Partial<RoundFinishInput> = {}): RoundFinishInput {
  return {
    status: 'OPEN',
    closes_at: '2026-12-12T12:00:00Z',
    now: '2026-12-12T11:00:00Z',
    required_attributes: ['COLOR', 'GARMENT'],
    votes: [],
    eligible_member_ids: ['owner', 'member'],
    ...overrides,
  };
}

describe('Dresscode typed rules and scope selection', () => {
  it('accepts repeated rule values only inside complete color and garment combinations', () => {
    const paired = [
      {
        attribute_type: 'COLOR',
        options: [1, 2].map((n) => ({ label: 'Trắng', rule: white, combination_id: id(n) })),
      },
      {
        attribute_type: 'GARMENT',
        options: [1, 2].map((n) => ({
          label: n === 1 ? 'Áo dài' : 'Sơ mi',
          rule: { mode: 'REQUIRED', name: n === 1 ? 'Áo dài' : 'Sơ mi' },
          combination_id: id(n),
        })),
      },
    ];
    const normalized = normalizeQuestions(paired);
    expect(normalized[0]!.options.map((option) => option.combination_id)).toEqual([id(1), id(2)]);
    expect(() => normalizeQuestions([paired[0]])).toThrow('VALIDATION_FAILED');
    expect(() =>
      normalizeQuestions([paired[0], { ...paired[1], options: paired[1]!.options.slice(0, 1) }]),
    ).toThrow('VALIDATION_FAILED');
    expect(() =>
      normalizeQuestions(
        paired.map((q) => ({
          ...q,
          options: q.options.map((o, n) => ({
            ...o,
            combination_id: n === 1 ? null : o.combination_id,
          })),
        })),
      ),
    ).toThrow('VALIDATION_FAILED');
    expect(() =>
      normalizeQuestions(
        paired.map((q) => ({
          ...q,
          options: q.options.map((o) => ({ ...o, combination_id: id(1) })),
        })),
      ),
    ).toThrow('VALIDATION_FAILED');
    expect(() =>
      normalizeQuestions(
        paired.map((q) => ({
          ...q,
          options: q.options.map((o) => ({ ...o, combination_id: undefined })),
        })),
      ),
    ).toThrow('VALIDATION_FAILED');
  });

  it('rejects a partial or cross-combination selection while preserving independent historical ballots', () => {
    const choices = [
      { id: id(11), attribute: 'COLOR' as const, combination_id: id(1) },
      { id: id(12), attribute: 'GARMENT' as const, combination_id: id(1) },
      { id: id(21), attribute: 'COLOR' as const, combination_id: id(2) },
      { id: id(22), attribute: 'GARMENT' as const, combination_id: id(2) },
    ];
    const complete = [
      { attribute: 'COLOR' as const, option_id: id(11) },
      { attribute: 'GARMENT' as const, option_id: id(12) },
    ];
    expect(() => assertCombinationAnswers(choices, complete)).not.toThrow();
    expect(() => assertCombinationAnswers(choices, complete.slice(0, 1))).toThrow(
      'VALIDATION_FAILED',
    );
    expect(() =>
      assertCombinationAnswers(choices, [complete[0]!, { ...complete[1]!, option_id: id(22) }]),
    ).toThrow('VALIDATION_FAILED');
    expect(() =>
      assertCombinationAnswers(
        choices.map((o) => ({ ...o, combination_id: null })),
        [complete[0]!],
      ),
    ).not.toThrow();
  });
  it('normalizes exactly one named HEX without changing FREE into INHERIT', () => {
    expect(normalizeRule('COLOR', white)).toEqual({
      mode: 'FIXED',
      primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' },
    });
    expect(normalizeRule('COLOR', { mode: 'FREE' })).toEqual({ mode: 'FREE' });
    expect(normalizeRule('COLOR', { mode: 'INHERIT' })).toEqual({ mode: 'INHERIT' });
    expect(white.primary_color.hex).toBe('#ffffff');
  });

  it.each([
    { mode: 'FIXED', colors: [{ name_vi: 'Trắng', hex: '#FFFFFF' }] },
    { mode: 'FIXED', primary_color: { name_vi: 'Trắng', hex: '#fff' } },
    { mode: 'FIXED', primary_color: { name_vi: ' ', hex: '#FFFFFF' } },
    { mode: 'FREE', primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' } },
    { mode: 'RECOMMENDED', primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' } },
    { mode: 'FIXED', primary_color: [white.primary_color, white.primary_color] },
  ])('rejects unsupported or ambiguous color rule %j', (value) => {
    expect(() => normalizeRule('COLOR', value)).toThrow('VALIDATION_FAILED');
  });

  it('preserves garment variants and defaults an omitted variants list to empty', () => {
    expect(normalizeRule('GARMENT', garment)).toEqual({
      mode: 'REQUIRED',
      name: 'Áo dài',
      accepted_variants: ['Truyền thống', 'Cách tân'],
    });
    expect(normalizeRule('GARMENT', { ...garment, mode: 'RECOMMENDED' }).mode).toBe('RECOMMENDED');
    expect(normalizeRule('GARMENT', { mode: 'FREE' })).toEqual({ mode: 'FREE' });
    expect(normalizeRule('GARMENT', { mode: 'REQUIRED', name: 'Áo dài' })).toEqual({
      mode: 'REQUIRED',
      name: 'Áo dài',
      accepted_variants: [],
    });
    expect(normalizeRule('GARMENT', { mode: 'RECOMMENDED', name: 'Sơ mi' })).toEqual({
      mode: 'RECOMMENDED',
      name: 'Sơ mi',
      accepted_variants: [],
    });
    expect(normalizeRule('GARMENT', { ...garment, accepted_variants: [] })).toMatchObject({
      accepted_variants: [],
    });
    expect(() => normalizeRule('GARMENT', { ...garment, accepted_variants: null })).toThrow(
      'VALIDATION_FAILED',
    );
    expect(() =>
      normalizeRule('GARMENT', { ...garment, accepted_variants: ['Cách tân', ' cách tân '] }),
    ).toThrow('VALIDATION_FAILED');
    expect(() => normalizeRule('GARMENT', { ...garment, personal_exceptions: ['member'] })).toThrow(
      'VALIDATION_FAILED',
    );
  });

  it('restricts new poll choices without narrowing valid direct rules', () => {
    expect(() => assertPollRule('COLOR', normalizeRule('COLOR', white))).not.toThrow();
    expect(() =>
      assertPollRule(
        'GARMENT',
        normalizeRule('GARMENT', {
          mode: 'REQUIRED',
          name: 'Áo dài',
        }),
      ),
    ).not.toThrow();
    expect(() =>
      assertPollRule('GARMENT', normalizeRule('GARMENT', { mode: 'FREE' })),
    ).not.toThrow();
    expect(() => assertPollRule('COLOR', normalizeRule('COLOR', { mode: 'FREE' }))).not.toThrow();
    const inheritedColor = normalizeRule('COLOR', { mode: 'INHERIT' });
    expect(inheritedColor).toEqual({ mode: 'INHERIT' });
    expect(() => assertPollRule('COLOR', inheritedColor)).toThrow('VALIDATION_FAILED');
    for (const value of [{ mode: 'INHERIT' }, { mode: 'RECOMMENDED', name: 'Sơ mi' }]) {
      const rule = normalizeRule('GARMENT', value);
      expect(() => assertPollRule('GARMENT', rule)).toThrow('VALIDATION_FAILED');
    }
  });

  it('supports garment-only questions and keeps two questions independent', () => {
    const questions = normalizeQuestions([
      {
        attribute_type: 'GARMENT',
        options: [
          { label: 'Áo dài', rule: garment },
          { label: 'Tự do', rule: { mode: 'FREE' } },
        ],
      },
      {
        attribute_type: 'COLOR',
        options: [
          { label: 'Trắng', rule: white },
          { label: 'Tự do', rule: { mode: 'FREE' } },
        ],
      },
    ]);
    expect(questions.map((question) => question.attribute_type)).toEqual(['COLOR', 'GARMENT']);
    expect(questions[1]!.options[0]!.rule).toEqual(normalizeRule('GARMENT', garment));
    expect(normalizeQuestions([questions[1]])).toHaveLength(1);
    expect(() => normalizeQuestions([questions[0], questions[0]])).toThrow('VALIDATION_FAILED');
    expect(() =>
      normalizeQuestions([
        {
          attribute_type: 'COLOR',
          options: [{ label: 'Áo dài trắng', rule: { ...white, garment } }],
        },
      ]),
    ).toThrow('VALIDATION_FAILED');
  });

  it('caps image attachments at six, rejects duplicates and preserves their order', () => {
    const images = Array.from({ length: 6 }, (_, index) => id(index + 1));
    expect(
      normalizeOption('GARMENT', { label: 'Áo dài', rule: garment, image_ids: images }),
    ).toMatchObject({ image_ids: images });
    expect(() =>
      normalizeOption('GARMENT', {
        label: 'Áo dài',
        rule: garment,
        image_ids: [...images, id(7)],
      }),
    ).toThrow('VALIDATION_FAILED');
    expect(() =>
      normalizeOption('GARMENT', {
        label: 'Áo dài',
        rule: garment,
        image_ids: [id(1), id(1)],
      }),
    ).toThrow('VALIDATION_FAILED');
    expect(() =>
      normalizeOptions('COLOR', [
        { label: 'Trắng', rule: white },
        { label: ' trắng ', rule: { mode: 'FREE' } },
      ]),
    ).toThrow('VALIDATION_FAILED');
  });

  it('normalizes canonical scopes and a selected occurrence set without mutating input', () => {
    const selection = {
      scope_type: 'DAY',
      plan_date: '2026-12-12',
      selection_mode: 'SELECTED',
      activity_ids: [id(2), id(1)],
    };
    expect(normalizeSelection(selection)).toMatchObject({
      scope_key: 'DAY:2026-12-12',
      activity_ids: [id(1), id(2)],
    });
    expect(selection.activity_ids).toEqual([id(2), id(1)]);
    expect(normalizeSelection({ scope_type: 'TRIP' })).toMatchObject({
      selection_mode: 'ALL',
      activity_ids: [],
    });
    expect(normalizeSelection({ scope_type: 'ACTIVITY', target_id: id(1) }).target_id).toBe(id(1));
    expect(
      normalizeSelection({
        scope_type: 'SESSION',
        plan_date: '2026-12-12',
        session: 'EVENING',
      }).scope_key,
    ).toBe('SESSION:2026-12-12:EVENING');
  });

  it.each([
    { scope_type: 'TRIP', selection_mode: 'SELECTED', activity_ids: [] },
    { scope_type: 'TRIP', selection_mode: 'ALL', activity_ids: [id(1)] },
    { scope_type: 'TRIP', selection_mode: 'SELECTED', activity_ids: [id(1), id(1)] },
    { scope_type: 'ACTIVITY', target_id: id(1), selection_mode: 'SELECTED', activity_ids: [id(1)] },
    { scope_type: 'DAY', plan_date: '2026-02-30' },
    { scope_type: 'TRIP', guessed_city: 'Huế' },
  ])('rejects invalid or mixed selection %j', (selection) => {
    expect(() => normalizeSelection(selection)).toThrow('VALIDATION_FAILED');
  });

  it('requires a nonempty unique set of changed attributes', () => {
    expect(normalizeAttributes(['GARMENT', 'COLOR'])).toEqual(['COLOR', 'GARMENT']);
    for (const value of [[], ['COLOR', 'COLOR'], ['OUTFIT'], null])
      expect(() => normalizeAttributes(value)).toThrow('VALIDATION_FAILED');
  });

  it('requires one answer for every currently asked attribute, independently of proposal history', () => {
    const color = { attribute: 'COLOR', option_id: id(1) };
    const garment = { attribute: 'GARMENT', option_id: id(2) };
    expect(normalizeBallotAnswers([garment, color], ['COLOR', 'GARMENT'])).toEqual([
      garment,
      color,
    ]);
    expect(normalizeBallotAnswers([garment], ['GARMENT'])).toEqual([garment]);
    expect(normalizeBallotAnswers([color], ['COLOR'])).toEqual([color]);
    for (const answers of [
      undefined,
      [],
      [color],
      [garment],
      [color, color],
      [color, garment, color],
    ])
      expect(() => normalizeBallotAnswers(answers, ['COLOR', 'GARMENT'])).toThrow(
        'VALIDATION_FAILED',
      );
    expect(() => normalizeBallotAnswers([color, garment], ['GARMENT'])).toThrow(
      'VALIDATION_FAILED',
    );
    expect(() => normalizeBallotAnswers([color], ['GARMENT'])).toThrow('VALIDATION_FAILED');
    expect(() =>
      normalizeBallotAnswers([{ ...garment, option_id: 'invalid' }], ['GARMENT']),
    ).toThrow('VALIDATION_FAILED');
  });
});

describe('independent question results and current membership', () => {
  it('excludes leavers and invalid option references without imposing a quorum', () => {
    const result = tallyQuestion(
      ['white', 'blue'],
      [
        { member_id: 'owner', option_id: 'white' },
        { member_id: 'left', option_id: 'blue' },
        { member_id: 'member', option_id: 'unknown' },
      ],
      ['owner', 'member', 'not-responded'],
    );
    expect(result).toEqual({
      counts: { white: 1, blue: 0 },
      total_votes: 1,
      winning_option_ids: ['white'],
      tied: false,
    });
    expect(() => assertWinningOption(result, 'white')).not.toThrow();
    expect(() => assertWinningOption(result, 'blue')).toThrow('STATE_CONFLICT');
  });

  it('represents ties with positive votes and never treats all zeroes as winners', () => {
    const tied = tallyQuestion(
      ['a', 'b', 'c'],
      [
        { member_id: 'owner', option_id: 'a' },
        { member_id: 'member', option_id: 'b' },
      ],
      new Set(['owner', 'member']),
    );
    expect(tied.winning_option_ids).toEqual(['a', 'b']);
    expect(tied.tied).toBe(true);
    expect(() => assertWinningOption(tied, 'a')).not.toThrow();
    expect(() => assertWinningOption(tied, 'b')).not.toThrow();
    expect(() => assertWinningOption(tied, 'c')).toThrow('STATE_CONFLICT');
    const zero = tallyQuestion(['a', 'b'], [], []);
    expect(zero.winning_option_ids).toEqual([]);
    expect(zero.tied).toBe(false);
    expect(() => assertWinningOption(zero, 'a')).toThrow('STATE_CONFLICT');
  });

  it('does not count a joined row twice and rejects contradictory duplicate votes', () => {
    const vote = { member_id: 'owner', option_id: 'a' };
    expect(tallyQuestion(['a', 'b'], [vote, vote], ['owner']).total_votes).toBe(1);
    expect(() => tallyQuestion(['a', 'b'], [vote, { ...vote, option_id: 'b' }], ['owner'])).toThrow(
      'STATE_CONFLICT',
    );
    expect(() => tallyQuestion(['a', 'a'], [], ['owner'])).toThrow('VALIDATION_FAILED');
  });

  it('requires each eligible person to answer every question in a shared round', () => {
    const votes = [colorVote('owner'), garmentVote('owner'), colorVote('member')];
    const progress = roundProgress(['COLOR', 'GARMENT'], votes, ['owner', 'member']);
    expect(progress).toMatchObject({
      eligible_voter_count: 2,
      completed_member_count: 1,
      completed_member_ids: ['owner'],
      remaining_member_ids: ['member'],
      answered_counts: { COLOR: 2, GARMENT: 1 },
      all_voted: false,
    });
    expect(
      roundProgress(['COLOR', 'GARMENT'], [...votes, garmentVote('member')], ['owner', 'member'])
        .all_voted,
    ).toBe(true);
    expect(roundProgress(['COLOR'], votes, ['owner', 'member']).all_voted).toBe(true);
  });

  it('rechecks current membership, deduplicates answers and rejects empty 100 percent', () => {
    const votes = [colorVote('owner'), colorVote('owner'), colorVote('left')];
    expect(roundProgress(['COLOR'], votes, ['owner']).completed_member_count).toBe(1);
    expect(roundProgress(['COLOR'], votes, ['owner', 'new']).all_voted).toBe(false);
    expect(roundProgress(['COLOR'], votes, []).all_voted).toBe(false);
    expect(roundProgress(['GARMENT'], votes, ['owner']).all_voted).toBe(false);
  });
});

describe('finishability, atomic confirmation and a durable global first-vote lock', () => {
  it('only permits closing before the deadline after all active members completed the round', () => {
    expect(roundFinishability(round()).finishable).toBe(false);
    expect(() => assertCanFinishRound(round())).toThrow('STATE_CONFLICT');
    const input = round({
      votes: [colorVote('owner'), garmentVote('owner'), colorVote('member'), garmentVote('member')],
    });
    expect(assertCanFinishRound(input)).toMatchObject({
      finishable: true,
      reason: 'ALL_VOTED',
      cutoff_at: '2026-12-12T11:00:00.000Z',
    });
    expect(input.status).toBe('OPEN');
    expect(input.votes).toHaveLength(4);
  });

  it('uses the announced deadline as the cutoff even when accessed much later with no votes', () => {
    expect(assertCanFinishRound(round({ now: '2026-12-13T15:00:00Z' }))).toMatchObject({
      finishable: true,
      reason: 'DEADLINE',
      cutoff_at: '2026-12-12T12:00:00.000Z',
      all_voted: false,
    });
    expect(roundFinishability(round({ now: '2026-12-12T12:00:00Z' })).reason).toBe('DEADLINE');
    expect(roundFinishability(round({ eligible_member_ids: [] })).finishable).toBe(false);
  });

  it.each(['CLOSED', 'CANCELLED'] as const)('cannot reopen or refinish %s rounds', (status) => {
    expect(roundFinishability(round({ status, now: '2026-12-13T15:00:00Z' })).finishable).toBe(
      false,
    );
    expect(() => assertCanFinishRound(round({ status, now: '2026-12-13T15:00:00Z' }))).toThrow(
      'STATE_CONFLICT',
    );
  });

  it('separates owner authorization from finishability or ownership of the proposal', () => {
    expect(() => assertOwner('OWNER')).not.toThrow();
    for (const role of ['MEMBER', 'EDITOR', 'ADMIN', ''])
      expect(() => assertOwner(role)).toThrow('PERMISSION_DENIED');
  });

  it('waits for both required results and preserves a ready color while a garment round is missing', () => {
    const color = tallyQuestion(['white', 'blue'], [colorVote('owner')], ['owner']);
    const noGarment = tallyQuestion(['ao-dai', 'casual'], [], ['owner']);
    const first = { COLOR: color, GARMENT: noGarment };
    expect(atomicReadiness(['COLOR', 'GARMENT'], first)).toEqual({
      required_attributes: ['COLOR', 'GARMENT'],
      ready_attributes: ['COLOR'],
      missing_result_attributes: ['GARMENT'],
      can_confirm: false,
    });
    expect(() => assertAtomicReadiness(['COLOR', 'GARMENT'], first)).toThrow('STATE_CONFLICT');
    const completed = {
      COLOR: color,
      GARMENT: tallyQuestion(['ao-dai', 'casual'], [garmentVote('new-member')], ['new-member']),
    };
    expect(assertAtomicReadiness(['COLOR', 'GARMENT'], completed).can_confirm).toBe(true);
    expect(completed.COLOR).toBe(color);
    expect(first.GARMENT.total_votes).toBe(0);
    expect(assertAtomicReadiness(['COLOR'], { COLOR: color }).can_confirm).toBe(true);
  });

  it('keeps the whole round locked when the first voter leaves and the valid tally becomes zero', () => {
    let firstVoteEver = lockAfterVote(false, false);
    expect(() => assertRoundUnlocked(firstVoteEver)).not.toThrow();
    firstVoteEver = lockAfterVote(firstVoteEver, true);
    // The accepted COLOR vote locks GARMENT too: the lock belongs to the round, not a question.
    expect(() => assertRoundUnlocked(firstVoteEver)).toThrow('STATE_CONFLICT');
    const tallyAfterLeaving = tallyQuestion(['white', 'blue'], [colorVote('left')], ['remaining']);
    expect(tallyAfterLeaving.total_votes).toBe(0);
    firstVoteEver = lockAfterVote(firstVoteEver, false);
    expect(() => assertRoundUnlocked(firstVoteEver)).toThrow('STATE_CONFLICT');
  });
});
