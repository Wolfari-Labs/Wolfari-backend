import { isCalendarDate } from '@wolfari/common';
import { fail, instant, uuid } from '../trip-common';

export type ScopeType = 'ACTIVITY' | 'SESSION' | 'DAY' | 'TRIP';
export type Session = 'MORNING' | 'AFTERNOON' | 'EVENING';
export type Scope = {
  scope_type: ScopeType;
  scope_key: string;
  target_id: string | null;
  plan_date: string | null;
  session: Session | null;
};
export type Color = { id?: string; name_vi: string; hex: string };
export type ProposalOption = {
  id: string;
  label: string;
  colors: Color[];
  instruction: string | null;
};
export type Constraint = {
  type: 'REQUIRED_COLOR' | 'FORBIDDEN_COLOR' | 'GARMENT';
  color_id?: string;
  instruction?: string;
  verified: true;
  source_url: string;
};
export const ACTIONS = new Set([
  'LIST',
  'PREVIEW_CLOTHING_NOTICES',
  'RECOMMEND',
  'CREATE_PROPOSAL',
  'UPDATE_PROPOSAL',
  'DELETE_PROPOSAL',
  'ADD_OPTION',
  'OPEN_POLL',
  'VOTE',
  'CLOSE_POLL',
  'DECIDE',
  'PAIRWISE_CHALLENGE',
  'PAIRWISE_FEEDBACK',
]);
export const EDITOR_ACTIONS = new Set([
  'CREATE_PROPOSAL',
  'UPDATE_PROPOSAL',
  'DELETE_PROPOSAL',
  'OPEN_POLL',
  'CLOSE_POLL',
  'DECIDE',
]);
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return fail('VALIDATION_FAILED', 400);
  return value as Record<string, unknown>;
}
export function keys(value: Record<string, unknown>, allowed: readonly string[]) {
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    return fail('VALIDATION_FAILED', 400);
}
export function text(value: unknown, max: number, optional = false): string | null {
  if (optional && (value === undefined || value === null || value === '')) return null;
  if (typeof value !== 'string' || !value.trim() || [...value.trim()].length > max)
    return fail('VALIDATION_FAILED', 400);
  return value.trim();
}
export function scope(value: Record<string, unknown>): Scope {
  const type = value.scope_type;
  const date = value.plan_date ?? (type === 'DAY' ? value.target_id : undefined);
  const session = value.session;
  if (type === 'TRIP') {
    if (value.target_id != null || date != null || session != null)
      return fail('VALIDATION_FAILED', 400);
    return { scope_type: type, scope_key: 'TRIP', target_id: null, plan_date: null, session: null };
  }
  if (type === 'ACTIVITY') {
    if (date != null || session != null) return fail('VALIDATION_FAILED', 400);
    const id = uuid(value.target_id);
    return {
      scope_type: type,
      scope_key: `ACTIVITY:${id}`,
      target_id: id,
      plan_date: null,
      session: null,
    };
  }
  if (type !== 'DAY' && type !== 'SESSION') return fail('VALIDATION_FAILED', 400);
  if (!isCalendarDate(date)) return fail('VALIDATION_FAILED', 400);
  if (type === 'DAY') {
    if (session != null || (value.target_id != null && value.target_id !== date))
      return fail('VALIDATION_FAILED', 400);
    return {
      scope_type: type,
      scope_key: `DAY:${date}`,
      target_id: date,
      plan_date: date,
      session: null,
    };
  }
  if (!['MORNING', 'AFTERNOON', 'EVENING'].includes(String(session)) || value.target_id != null)
    return fail('VALIDATION_FAILED', 400);
  return {
    scope_type: type,
    scope_key: `SESSION:${date}:${session}`,
    target_id: null,
    plan_date: date,
    session: session as Session,
  };
}
export function colors(value: unknown): Color[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8)
    return fail('VALIDATION_FAILED', 400);
  const result = value.map((raw) => {
    const input = object(raw);
    keys(input, ['id', 'name_vi', 'hex']);
    const name = text(input.name_vi, 80)!;
    if (typeof input.hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(input.hex))
      return fail('VALIDATION_FAILED', 400);
    if (
      input.id !== undefined &&
      (typeof input.id !== 'string' || !/^[a-z0-9_/-]{1,80}$/.test(input.id))
    )
      return fail('VALIDATION_FAILED', 400);
    return {
      ...(input.id ? { id: String(input.id) } : {}),
      name_vi: name,
      hex: input.hex.toUpperCase(),
    };
  });
  if (new Set(result.map((color) => color.hex)).size !== result.length)
    return fail('VALIDATION_FAILED', 400);
  return result;
}
export function constraints(value: unknown): Constraint[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 30) return fail('VALIDATION_FAILED', 400);
  return value.map((raw) => {
    const input = object(raw);
    keys(input, ['type', 'color_id', 'instruction', 'verified', 'source_url']);
    if (
      !['REQUIRED_COLOR', 'FORBIDDEN_COLOR', 'GARMENT'].includes(String(input.type)) ||
      input.verified !== true ||
      typeof input.source_url !== 'string'
    )
      return fail('VALIDATION_FAILED', 400);
    let url: URL;
    try {
      url = new URL(input.source_url);
    } catch {
      return fail('VALIDATION_FAILED', 400);
    }
    if (url.protocol !== 'https:' || url.username || url.password || input.source_url.length > 2048)
      return fail('VALIDATION_FAILED', 400);
    const result: Constraint = {
      type: input.type as Constraint['type'],
      verified: true,
      source_url: url.href,
    };
    if (result.type === 'GARMENT') result.instruction = text(input.instruction, 500)!;
    else {
      if (typeof input.color_id !== 'string' || !/^[a-z0-9_/-]{1,80}$/.test(input.color_id))
        return fail('VALIDATION_FAILED', 400);
      result.color_id = input.color_id;
    }
    return result;
  });
}
export function futureDeadline(value: unknown, now = Date.now()): string {
  const deadline = instant(value).getTime();
  if (deadline <= now || deadline > now + 30 * 86400_000) return fail('VALIDATION_FAILED', 400);
  return new Date(deadline).toISOString();
}
export function sessionForHour(hour: number): Session {
  return hour < 12 ? 'MORNING' : hour < 18 ? 'AFTERNOON' : 'EVENING';
}
export function effectiveScopeKeys(activity: {
  id: string;
  plan_date: string | null;
  local_hour: number | null;
}) {
  return [
    `ACTIVITY:${activity.id}`,
    ...(activity.plan_date && activity.local_hour !== null
      ? [`SESSION:${activity.plan_date}:${sessionForHour(activity.local_hour)}`]
      : []),
    ...(activity.plan_date ? [`DAY:${activity.plan_date}`] : []),
    'TRIP',
  ];
}
export function tallyVotes(
  optionIds: string[],
  votes: { option_id: string; member_id: string }[],
  currentMembers: Set<string>,
) {
  const counts = Object.fromEntries(optionIds.map((id) => [id, 0]));
  for (const vote of votes)
    if (currentMembers.has(vote.member_id) && Object.hasOwn(counts, vote.option_id))
      counts[vote.option_id]!++;
  const maximum = Math.max(0, ...Object.values(counts));
  const winners = maximum === 0 ? [] : optionIds.filter((id) => counts[id] === maximum);
  return {
    counts,
    total_votes: Object.values(counts).reduce((sum, count) => sum + count, 0),
    winning_option_ids: winners,
    tied: winners.length > 1,
  };
}
