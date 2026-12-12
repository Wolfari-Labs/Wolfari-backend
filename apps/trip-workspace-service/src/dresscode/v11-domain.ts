import { fail, instant, uuid } from '../trip-common';
import { keys, object, scope, text, type Scope } from './domain';
import { outfitById } from './outfit-catalog';

export const ATTRIBUTES = ['COLOR', 'GARMENT'] as const;
export type Attribute = (typeof ATTRIBUTES)[number];
export type ColorRule =
  | { mode: 'FIXED'; primary_color: { name_vi: string; hex: string } }
  | { mode: 'FREE' }
  | { mode: 'INHERIT' };
export type GarmentRule =
  | {
      mode: 'REQUIRED' | 'RECOMMENDED';
      name: string;
      accepted_variants: string[];
    }
  | { mode: 'FREE' }
  | { mode: 'INHERIT' };
export type RuleByAttribute = { COLOR: ColorRule; GARMENT: GarmentRule };
export type TypedRule = RuleByAttribute[Attribute];
export type ConfirmationOrigin = 'DIRECT' | 'POLL' | 'LEGACY_UNKNOWN';
export type ScopeSelection = Scope & {
  selection_mode: 'ALL' | 'SELECTED';
  activity_ids: string[];
};
export type TypedOption<A extends Attribute = Attribute> = {
  label: string;
  rule: RuleByAttribute[A];
  image_ids: string[];
  description?: string | null;
  outfit_id?: string | null;
  combination_id?: string | null;
};
export type TypedQuestion<A extends Attribute = Attribute> = {
  attribute_type: A;
  options: TypedOption<A>[];
};
export type QuestionVote = { member_id: string; option_id: string };
export type RoundVote = QuestionVote & { attribute_type: Attribute };
export type BallotAnswer = { attribute: Attribute; option_id: string };
export type MemberIds = ReadonlySet<string> | readonly string[];
export type QuestionTally = {
  counts: Record<string, number>;
  total_votes: number;
  winning_option_ids: string[];
  tied: boolean;
};
export type RoundProgress = {
  required_attributes: Attribute[];
  eligible_voter_count: number;
  completed_member_count: number;
  completed_member_ids: string[];
  remaining_member_ids: string[];
  answered_counts: Partial<Record<Attribute, number>>;
  all_voted: boolean;
};
export type RoundFinishInput = {
  status: 'OPEN' | 'CLOSED' | 'CANCELLED';
  closes_at: Date | string;
  /** The caller supplies a database clock value while holding the Trip/poll lock. */
  now: Date | string;
  required_attributes: readonly Attribute[];
  votes: readonly RoundVote[];
  eligible_member_ids: MemberIds;
};
export type RoundFinishability = RoundProgress & {
  finishable: boolean;
  reason: 'DEADLINE' | 'ALL_VOTED' | null;
  cutoff_at: string | null;
};
export type AttributeResults = Partial<Record<Attribute, QuestionTally | null>>;
export type AtomicReadiness = {
  required_attributes: Attribute[];
  ready_attributes: Attribute[];
  missing_result_attributes: Attribute[];
  can_confirm: boolean;
};

export const MAX_OPTIONS_PER_QUESTION = 10;
export const MAX_IMAGES_PER_OPTION = 6;
export const MAX_ACCEPTED_VARIANTS = 20;
export const MAX_SELECTED_ACTIVITIES = 200;

function invalid(reason: string): never {
  return fail('VALIDATION_FAILED', 400, { reason });
}

function folded(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('vi');
}

export function normalizeAttribute(value: unknown): Attribute {
  if (value !== 'COLOR' && value !== 'GARMENT') return invalid('INVALID_ATTRIBUTE');
  return value;
}

export function normalizeAttributes(value: unknown): Attribute[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > ATTRIBUTES.length)
    return invalid('INVALID_ATTRIBUTES');
  const selected = value.map(normalizeAttribute);
  if (new Set(selected).size !== selected.length) return invalid('DUPLICATE_ATTRIBUTE');
  return ATTRIBUTES.filter((attribute) => selected.includes(attribute));
}

export function normalizeRule(attribute: 'COLOR', raw: unknown): ColorRule;
export function normalizeRule(attribute: 'GARMENT', raw: unknown): GarmentRule;
export function normalizeRule(attribute: Attribute, raw: unknown): TypedRule;
export function normalizeRule(attribute: Attribute, raw: unknown): TypedRule {
  normalizeAttribute(attribute);
  const value = object(raw);
  if (value.mode === 'FREE' || value.mode === 'INHERIT') {
    keys(value, ['mode']);
    return { mode: value.mode };
  }
  if (attribute === 'COLOR') {
    keys(value, ['mode', 'primary_color']);
    if (value.mode !== 'FIXED') return invalid('INVALID_COLOR_MODE');
    const color = object(value.primary_color);
    keys(color, ['name_vi', 'hex']);
    if (typeof color.hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(color.hex))
      return invalid('INVALID_COLOR_HEX');
    return {
      mode: 'FIXED',
      primary_color: { name_vi: text(color.name_vi, 80)!, hex: color.hex.toUpperCase() },
    };
  }
  keys(value, ['mode', 'name', 'accepted_variants']);
  if (value.mode !== 'REQUIRED' && value.mode !== 'RECOMMENDED')
    return invalid('INVALID_GARMENT_MODE');
  const acceptedVariants = value.accepted_variants === undefined ? [] : value.accepted_variants;
  if (!Array.isArray(acceptedVariants) || acceptedVariants.length > MAX_ACCEPTED_VARIANTS)
    return invalid('INVALID_GARMENT_VARIANTS');
  const variants = acceptedVariants.map((variant) => text(variant, 100)!);
  if (new Set(variants.map(folded)).size !== variants.length)
    return invalid('DUPLICATE_GARMENT_VARIANT');
  return {
    mode: value.mode,
    name: text(value.name, 100)!,
    accepted_variants: variants,
  };
}

/** Only new published poll options are restricted; direct rules and existing ballots retain their modes. */
export function assertPollRule(attribute: Attribute, rule: TypedRule): void {
  if (attribute === 'COLOR' && rule.mode !== 'FIXED' && rule.mode !== 'FREE')
    return invalid('POLL_COLOR_MUST_BE_FIXED_OR_FREE');
  if (attribute === 'GARMENT' && rule.mode !== 'REQUIRED' && rule.mode !== 'FREE')
    return invalid('POLL_GARMENT_MUST_BE_REQUIRED_OR_FREE');
}

export function normalizeBallotAnswers(
  raw: unknown,
  askedAttributes: readonly Attribute[],
): BallotAnswer[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > ATTRIBUTES.length)
    return invalid('ALL_ROUND_ANSWERS_REQUIRED');
  const answers = raw.map((item) => {
    const answer = object(item);
    keys(answer, ['attribute', 'option_id']);
    return { attribute: normalizeAttribute(answer.attribute), option_id: uuid(answer.option_id) };
  });
  if (
    answers.length !== askedAttributes.length ||
    new Set(answers.map((answer) => answer.attribute)).size !== answers.length ||
    askedAttributes.some((attribute) => !answers.some((answer) => answer.attribute === attribute))
  )
    return invalid('ALL_ROUND_ANSWERS_REQUIRED');
  return answers;
}

export function normalizeSelection(raw: unknown): ScopeSelection {
  const value = object(raw);
  keys(value, [
    'scope_type',
    'target_id',
    'plan_date',
    'session',
    'selection_mode',
    'activity_ids',
  ]);
  const selected = scope(value);
  const mode = value.selection_mode ?? 'ALL';
  if (mode !== 'ALL' && mode !== 'SELECTED') return invalid('INVALID_SELECTION_MODE');
  const rawIds = value.activity_ids ?? [];
  if (!Array.isArray(rawIds) || rawIds.length > MAX_SELECTED_ACTIVITIES)
    return invalid('INVALID_SELECTED_ACTIVITIES');
  const activityIds = rawIds.map(uuid);
  if (new Set(activityIds).size !== activityIds.length)
    return invalid('DUPLICATE_SELECTED_ACTIVITY');
  if (mode === 'ALL' && activityIds.length) return invalid('ALL_SCOPE_HAS_SELECTION');
  if (mode === 'SELECTED' && (!activityIds.length || selected.scope_type === 'ACTIVITY'))
    return invalid('INVALID_SELECTED_ACTIVITIES');
  return { ...selected, selection_mode: mode, activity_ids: activityIds.sort() };
}

export function normalizeOption<A extends Attribute>(attribute: A, raw: unknown): TypedOption<A> {
  const value = object(raw);
  keys(value, ['label', 'rule', 'image_ids', 'description', 'outfit_id', 'combination_id']);
  const images = value.image_ids ?? [];
  if (!Array.isArray(images) || images.length > MAX_IMAGES_PER_OPTION)
    return invalid('IMAGE_LIMIT_EXCEEDED');
  const imageIds = images.map(uuid);
  if (new Set(imageIds).size !== imageIds.length) return invalid('DUPLICATE_IMAGE');
  const rule = normalizeRule(attribute, value.rule) as RuleByAttribute[A];
  const outfit = typeof value.outfit_id === 'string' ? outfitById(value.outfit_id) : undefined;
  if (
    value.outfit_id != null &&
    (!outfit ||
      attribute !== 'GARMENT' ||
      !('name' in rule) ||
      !['REQUIRED', 'RECOMMENDED'].includes(rule.mode) ||
      rule.name !== outfit.name)
  )
    return invalid('INVALID_OUTFIT_REFERENCE');
  return {
    label: text(value.label, 100)!,
    rule,
    image_ids: imageIds,
    description: text(value.description, 1000, true),
    outfit_id: outfit?.id ?? null,
    ...(value.combination_id != null ? { combination_id: uuid(value.combination_id) } : {}),
  };
}

/** Applies to new/changed writes; unchanged historical attachments are handled by the command service. */
export function assertOptionImagePolicy(attribute: Attribute, option: TypedOption): void {
  if (attribute !== 'GARMENT') return;
  if (option.outfit_id) {
    if (option.image_ids.length) return invalid('CATALOG_OUTFIT_MEDIA_NOT_ALLOWED');
    if (option.label !== outfitById(option.outfit_id)?.name || option.description)
      return invalid('CATALOG_OUTFIT_READ_ONLY');
    return;
  }
  if (option.image_ids.length > 1) return invalid('CUSTOM_OUTFIT_SINGLE_IMAGE');
}

export function normalizeOptions<A extends Attribute>(
  attribute: A,
  raw: unknown,
): TypedOption<A>[] {
  normalizeAttribute(attribute);
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_OPTIONS_PER_QUESTION)
    return invalid('INVALID_OPTION_COUNT');
  const options = raw.map((option) => normalizeOption(attribute, option));
  if (
    !options.some((option) => option.combination_id) &&
    new Set(options.map((option) => folded(option.label))).size !== options.length
  )
    return invalid('DUPLICATE_OPTION_LABEL');
  return options;
}

export function normalizeQuestions(raw: unknown): TypedQuestion[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > ATTRIBUTES.length)
    return invalid('INVALID_QUESTIONS');
  const questions = raw.map((entry) => {
    const value = object(entry);
    keys(value, ['attribute_type', 'options']);
    const attribute = normalizeAttribute(value.attribute_type);
    return { attribute_type: attribute, options: normalizeOptions(attribute, value.options) };
  });
  normalizeAttributes(questions.map((question) => question.attribute_type));
  assertOptionCombinations(questions);
  return questions.sort(
    (left, right) =>
      ATTRIBUTES.indexOf(left.attribute_type) - ATTRIBUTES.indexOf(right.attribute_type),
  );
}

/** A paired ballot stores two typed rules for each complete outfit, with one shared identity. */
export function assertOptionCombinations(questions: readonly TypedQuestion[]): boolean {
  if (!questions.some((question) => question.options.some((option) => option.combination_id)))
    return false;
  if (
    questions.length !== 2 ||
    !ATTRIBUTES.every((attribute) =>
      questions.some((question) => question.attribute_type === attribute),
    )
  )
    return invalid('COMPLETE_COMBINATIONS_REQUIRED');
  const colors = questions.find((question) => question.attribute_type === 'COLOR')!.options;
  const garments = questions.find((question) => question.attribute_type === 'GARMENT')!.options;
  const ids = colors.map((option) => option.combination_id);
  if (
    colors.length !== garments.length ||
    ids.some((id) => !id) ||
    new Set(ids).size !== ids.length ||
    garments.some((option) => !option.combination_id || !ids.includes(option.combination_id)) ||
    new Set(garments.map((option) => option.combination_id)).size !== garments.length
  )
    return invalid('COMPLETE_COMBINATIONS_REQUIRED');
  for (const question of questions)
    for (const option of question.options) assertPollRule(question.attribute_type, option.rule);
  const combinations = colors.map((color) =>
    combinationKey(
      color.rule,
      garments.find((garment) => garment.combination_id === color.combination_id)!.rule,
    ),
  );
  if (new Set(combinations).size !== combinations.length) return invalid('DUPLICATE_COMBINATION');
  return true;
}

/** Images, labels and historical variants do not create a different style/color choice. */
export function combinationKey(color: TypedRule, garment: TypedRule): string {
  return JSON.stringify([
    color.mode === 'FIXED' ? color.primary_color.hex.toUpperCase() : color.mode,
    'name' in garment ? folded(garment.name.trim()) : garment.mode,
  ]);
}

export function assertCombinationAnswers(
  options: readonly { id: string; attribute: Attribute; combination_id?: string | null }[],
  answers: readonly BallotAnswer[],
): void {
  if (!options.some((option) => option.combination_id)) return;
  const selected = answers.map((answer) =>
    options.find(
      (option) => option.id === answer.option_id && option.attribute === answer.attribute,
    ),
  );
  if (
    answers.length !== 2 ||
    new Set(answers.map((answer) => answer.attribute)).size !== 2 ||
    selected.some((option) => !option?.combination_id) ||
    selected[0]!.combination_id !== selected[1]!.combination_id
  )
    return invalid('COMBINATION_SELECTION_REQUIRED');
}

function members(ids: MemberIds): Set<string> {
  return new Set(ids);
}

/** Input votes must already belong to this question and the requested logical cutoff. */
export function tallyQuestion(
  optionIds: readonly string[],
  votes: readonly QuestionVote[],
  eligibleMemberIds: MemberIds,
): QuestionTally {
  if (!optionIds.length || new Set(optionIds).size !== optionIds.length)
    return invalid('INVALID_OPTION_IDS');
  const eligible = members(eligibleMemberIds);
  const counts = Object.fromEntries(optionIds.map((id) => [id, 0]));
  const counted = new Map<string, string>();
  for (const vote of votes) {
    if (!eligible.has(vote.member_id) || !Object.hasOwn(counts, vote.option_id)) continue;
    const prior = counted.get(vote.member_id);
    if (prior !== undefined && prior !== vote.option_id)
      return fail('STATE_CONFLICT', 409, { reason: 'INVALID_VOTE_SNAPSHOT' });
    if (prior !== undefined) continue;
    counted.set(vote.member_id, vote.option_id);
    counts[vote.option_id]!++;
  }
  const maximum = Math.max(0, ...Object.values(counts));
  const winners = maximum > 0 ? optionIds.filter((id) => counts[id] === maximum) : [];
  return {
    counts,
    total_votes: counted.size,
    winning_option_ids: winners,
    tied: winners.length > 1,
  };
}

/** Validated votes are question-filtered by the repository before calling this helper. */
export function roundProgress(
  requiredAttributes: readonly Attribute[],
  votes: readonly RoundVote[],
  eligibleMemberIds: MemberIds,
): RoundProgress {
  const required = normalizeAttributes(requiredAttributes);
  const eligible = members(eligibleMemberIds);
  const answers = new Map<string, Set<Attribute>>();
  const answeredCounts: Partial<Record<Attribute, number>> = Object.fromEntries(
    required.map((attribute) => [attribute, 0]),
  );
  for (const vote of votes) {
    if (!eligible.has(vote.member_id) || !required.includes(vote.attribute_type) || !vote.option_id)
      continue;
    const memberAnswers = answers.get(vote.member_id) ?? new Set<Attribute>();
    memberAnswers.add(vote.attribute_type);
    answers.set(vote.member_id, memberAnswers);
  }
  for (const memberAnswers of answers.values())
    for (const attribute of memberAnswers) answeredCounts[attribute]!++;
  const completed = [...eligible].filter(
    (memberId) => answers.get(memberId)?.size === required.length,
  );
  const completedSet = new Set(completed);
  return {
    required_attributes: required,
    eligible_voter_count: eligible.size,
    completed_member_count: completed.length,
    completed_member_ids: completed.sort(),
    remaining_member_ids: [...eligible].filter((id) => !completedSet.has(id)).sort(),
    answered_counts: answeredCounts,
    all_voted: eligible.size > 0 && completed.length === eligible.size,
  };
}

/** This reports eligibility only; reaching 100% never closes a round by itself. */
export function roundFinishability(input: RoundFinishInput): RoundFinishability {
  const progress = roundProgress(input.required_attributes, input.votes, input.eligible_member_ids);
  const now = instant(input.now);
  const deadline = instant(input.closes_at);
  if (input.status !== 'OPEN')
    return { ...progress, finishable: false, reason: null, cutoff_at: null };
  if (now.getTime() >= deadline.getTime())
    return {
      ...progress,
      finishable: true,
      reason: 'DEADLINE',
      cutoff_at: deadline.toISOString(),
    };
  return {
    ...progress,
    finishable: progress.all_voted,
    reason: progress.all_voted ? 'ALL_VOTED' : null,
    cutoff_at: progress.all_voted ? now.toISOString() : null,
  };
}

export function assertCanFinishRound(input: RoundFinishInput): RoundFinishability {
  const result = roundFinishability(input);
  if (!result.finishable)
    return fail('STATE_CONFLICT', 409, {
      reason: input.status === 'OPEN' ? 'POLL_NOT_FINISHABLE' : `POLL_${input.status}`,
    });
  return result;
}

export function assertOwner(role: string): void {
  if (role !== 'OWNER') return fail('PERMISSION_DENIED', 403, { reason: 'OWNER_REQUIRED' });
}

export function assertWinningOption(tally: QuestionTally, optionId: string): void {
  const maximum = Math.max(0, ...Object.values(tally.counts));
  if (tally.total_votes <= 0 || maximum <= 0)
    return fail('STATE_CONFLICT', 409, { reason: 'NO_VALID_VOTES' });
  if (!Object.hasOwn(tally.counts, optionId) || tally.counts[optionId] !== maximum)
    return fail('STATE_CONFLICT', 409, { reason: 'OPTION_NOT_TOP_RANKED' });
}

export function atomicReadiness(
  requiredAttributes: readonly Attribute[],
  results: AttributeResults,
): AtomicReadiness {
  const required = normalizeAttributes(requiredAttributes);
  const ready = required.filter((attribute) => {
    const tally = results[attribute];
    return (
      tally != null &&
      tally.total_votes > 0 &&
      tally.winning_option_ids.length > 0 &&
      tally.winning_option_ids.some((id) => (tally.counts[id] ?? 0) > 0)
    );
  });
  return {
    required_attributes: required,
    ready_attributes: ready,
    missing_result_attributes: required.filter((attribute) => !ready.includes(attribute)),
    can_confirm: ready.length === required.length,
  };
}

export function assertAtomicReadiness(
  requiredAttributes: readonly Attribute[],
  results: AttributeResults,
): AtomicReadiness {
  const readiness = atomicReadiness(requiredAttributes, results);
  if (!readiness.can_confirm)
    return fail('STATE_CONFLICT', 409, {
      reason: 'MISSING_QUESTION_RESULT',
      actual: readiness.ready_attributes.length,
      limit: readiness.required_attributes.length,
    });
  return readiness;
}

/** Durable event history, never a calculation from current members or valid tally. */
export function lockAfterVote(firstVoteEver: boolean, hasAcceptedVote: boolean): boolean {
  return firstVoteEver || hasAcceptedVote;
}

export function assertRoundUnlocked(firstVoteEver: boolean): void {
  if (firstVoteEver) return fail('STATE_CONFLICT', 409, { reason: 'QUESTION_LOCKED' });
}
