import { fail, type QueryClient } from '../trip-common';

export function legacyDresscodeScopeKey(value: {
  scope_type?: string;
  plan_date?: string | null;
  activity_id?: string | null;
}) {
  if (value.scope_type === 'TRIP') return 'TRIP';
  if (value.scope_type === 'DAY') return `DAY:${value.plan_date}`;
  return `ACTIVITY:${value.activity_id}`;
}

/** All callers hold the Trip row lock, serializing workflow and legacy writers. */
export async function assertDresscodeScopeAvailable(
  client: QueryClient,
  tripId: string,
  scopeKey: string,
  exclude: { proposalId?: string; dressCodeId?: string } = {},
) {
  const proposal = (
    await client.query<{ id: string; status: string; poll_id: string | null }>(
      `SELECT p.id,p.status,v.id AS poll_id
       FROM dresscode_proposals p
       LEFT JOIN dresscode_polls v ON v.proposal_id=p.id AND v.trip_id=p.trip_id
       WHERE p.trip_id=$1 AND p.scope_key=$2 AND ($3::uuid IS NULL OR p.id<>$3)
         AND (p.status IN ('DRAFT','VOTING','CLOSED')
           OR (p.status='CONFIRMED' AND EXISTS(
             SELECT 1 FROM dresscode_decisions d
             WHERE d.proposal_id=p.id AND d.trip_id=p.trip_id AND d.active)))
       ORDER BY p.created_at,p.id LIMIT 1`,
      [tripId, scopeKey, exclude.proposalId ?? null],
    )
  ).rows[0];
  if (proposal)
    return fail('STATE_CONFLICT', 409, {
      reason: 'DRESSCODE_SCOPE_OCCUPIED',
      scope_key: scopeKey,
      existing_proposal_id: proposal.id,
      existing_status: proposal.status,
      ...(proposal.poll_id ? { existing_poll_id: proposal.poll_id } : {}),
    });
  // Decision mirrors inherit their proposal's occupancy; historical mirrors never reserve a scope.
  const dressCode = (
    await client.query<{ id: string }>(
      `SELECT c.id FROM dress_codes c
       WHERE c.trip_id=$1
         AND CASE c.scope_type WHEN 'TRIP' THEN 'TRIP'
           WHEN 'DAY' THEN 'DAY:'||to_char(c.plan_date,'YYYY-MM-DD')
           WHEN 'ACTIVITY' THEN 'ACTIVITY:'||c.activity_id::text END=$2
         AND ($3::uuid IS NULL OR c.id<>$3)
         AND NOT EXISTS(
           SELECT 1 FROM dresscode_decisions d
           WHERE d.trip_id=$1 AND d.legacy_dress_code_id=c.id)
       ORDER BY c.id LIMIT 1`,
      [tripId, scopeKey, exclude.dressCodeId ?? null],
    )
  ).rows[0];
  if (dressCode)
    return fail('STATE_CONFLICT', 409, {
      reason: 'DRESSCODE_SCOPE_OCCUPIED',
      scope_key: scopeKey,
      existing_dress_code_id: dressCode.id,
    });
}
