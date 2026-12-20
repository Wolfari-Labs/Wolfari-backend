import { randomBytes, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  DSS_POLICY,
  validateSchedulePage,
  validationLegs,
  type DecisionEvidence,
  type EngineLeg,
  type ScheduleValidationRequest,
  type ValidationActivity,
} from '@wolfari/dss-core';
import type { DatabaseProvider } from '@wolfari/database';
import { fail, iso } from '../trip-common';
import { canonicalHash, invalid } from './dss-input';
import { assertDssBounds } from './dss-bounds';
import { activityDay, dssAccess, overlayDraft, readDssSnapshot } from './dss-snapshot';
import { validateEvidence } from './dss-proposal';
import type { TravelClient } from './travel.client';

type Compact = {
  actor_user_id: string;
  activities: ValidationActivity[];
  page_size: number;
  cursor_secret: string;
  dates: readonly string[];
  mode: string | null;
  unchecked_reason?: string;
  request: ScheduleValidationRequest;
};
type Legs = { legs: EngineLeg[]; provider_evidence: DecisionEvidence[] };
type SnapshotRow = {
  id: string;
  base_plan_version: number;
  candidate_hash: string;
  evidence_hash: string;
  result_hash: string;
  expires_at: Date | string;
  compact_input: Compact;
  leg_evidence: Legs;
  counts: { total_warnings: number; unchecked_legs: number; travel_check: string };
};
function signature(row: SnapshotRow, offset: number) {
  return createHmac('sha256', row.compact_input.cursor_secret)
    .update(
      JSON.stringify([
        row.id,
        row.base_plan_version,
        row.candidate_hash,
        row.evidence_hash,
        row.result_hash,
        offset,
      ]),
    )
    .digest('base64url');
}
function scan(c: Compact, evidence: Legs, offset: number, candidate: string, evidenceHash: string) {
  const hash = createHash('sha256');
  hash.update(
    JSON.stringify(['dss-validation-v1', candidate, evidenceHash, c.activities.map((a) => a.id)]),
  );
  const result = validateSchedulePage(
    c.activities,
    evidence.legs,
    offset,
    c.page_size,
    c.unchecked_reason,
    (reason, from, to, missingMs) =>
      hash.update(JSON.stringify([reason, from, to, missingMs ?? null])),
  );
  hash.update(JSON.stringify([result.total_warnings, result.unchecked_legs, result.travel_check]));
  return { result, resultHash: hash.digest('hex') };
}
function page(
  row: SnapshotRow,
  offset: number,
  scanned = scan(
    row.compact_input,
    row.leg_evidence,
    offset,
    row.candidate_hash,
    row.evidence_hash,
  ),
) {
  const c = row.compact_input;
  const { result, resultHash } = scanned;
  if (
    resultHash !== row.result_hash ||
    result.total_warnings !== row.counts.total_warnings ||
    result.unchecked_legs !== row.counts.unchecked_legs ||
    result.travel_check !== row.counts.travel_check
  )
    return fail('STATE_CONFLICT', 409, { reason: 'NEW_VALIDATION_REQUIRED' });
  const next = offset + result.warnings.length;
  return {
    ...result,
    validation_id: row.id,
    base_plan_version: row.base_plan_version,
    candidate_hash: row.candidate_hash,
    evidence_hash: row.evidence_hash,
    result_hash: row.result_hash,
    expires_at: iso(row.expires_at),
    next_cursor: result.has_more ? String(next) + '.' + signature(row, next) : null,
    ...(c.unchecked_reason ? { degradation_reason: c.unchecked_reason } : {}),
    provider_evidence: row.leg_evidence.provider_evidence,
  };
}
function validLegs(raw: unknown, n: number): Legs {
  const r = raw as Legs;
  const evidence = validateEvidence(r.provider_evidence);
  if (
    !Array.isArray(r.legs) ||
    r.legs.length !== n ||
    r.legs.some(
      (l) =>
        !l ||
        !(l.durationMs === null || (Number.isSafeInteger(l.durationMs) && l.durationMs >= 0)) ||
        (l.reason !== undefined && typeof l.reason !== 'string') ||
        (l.stale !== undefined && typeof l.stale !== 'boolean') ||
        (l.isMock !== undefined && typeof l.isMock !== 'boolean') ||
        (l.evidenceId !== undefined && !evidence.has(l.evidenceId)),
    )
  )
    throw Error('Invalid validation evidence');
  return { legs: r.legs, provider_evidence: r.provider_evidence };
}
export async function validateTripSchedule(
  db: DatabaseProvider,
  travel: TravelClient,
  actor: string,
  trip: string,
  request: ScheduleValidationRequest,
  correlation: string,
  deadline: number,
  signal?: AbortSignal,
) {
  if ('cursor' in request)
    return db.withTransaction(async (client) => {
      await dssAccess(client, trip, actor, request.expected_plan_version, true);
      const row = (
        await client.query<SnapshotRow & { expired: boolean }>(
          `SELECT *, expires_at <= clock_timestamp() AS expired
           FROM dss_validation_snapshots WHERE id=$1 AND trip_id=$2
             AND compact_input->>'actor_user_id'=$3`,
          [request.validation_id, trip, actor],
        )
      ).rows[0];
      if (!row) return fail('RESOURCE_NOT_FOUND', 404);
      if (row.expired) return fail('STATE_CONFLICT', 409, { reason: 'VALIDATION_EXPIRED' });
      if (row.base_plan_version !== request.expected_plan_version)
        return fail('VERSION_CONFLICT', 409);
      const match = /^(\d{1,7})\.([\w-]{43})$/.exec(request.cursor);
      if (!match) return invalid('INVALID_VALIDATION_CURSOR');
      const offset = Number(match[1]);
      if (
        offset <= 0 ||
        offset >= row.counts.total_warnings ||
        !timingSafeEqual(Buffer.from(match[2]!), Buffer.from(signature(row, offset)))
      )
        return invalid('INVALID_VALIDATION_CURSOR');
      return page(row, offset);
    });
  const base = await db.withTransaction(async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const access = await dssAccess(client, trip, actor, request.expected_plan_version);
    // Historical saved activities can predate a change to the trip window. Only
    // new or changed times/dates must obey the current Plan write constraints.
    await assertDssBounds(client, access, [], request.proposed_changes);
    return readDssSnapshot(client, access, request.dates, undefined, request.proposed_changes);
  });
  const draft = overlayDraft(base, request.dates, request.proposed_changes ?? []);
  const activities: ValidationActivity[] = draft.activities.map((a) => ({
    id: a.id,
    date: activityDay(a, draft.timezone) ?? '',
    startMs: a.starts_at ? Date.parse(a.starts_at) : null,
    endMs: a.ends_at ? Date.parse(a.ends_at) : null,
  }));
  let evidence: Legs = { legs: [], provider_evidence: [] };
  let uncheckedReason: string | undefined;
  const required = validationLegs(activities);
  if (!request.travel_mode) uncheckedReason = 'TRAVEL_MODE_NOT_PROVIDED';
  else if (required.length) {
    try {
      const result = await travel.dss(
        'ValidateSchedule',
        draft,
        request,
        correlation,
        deadline,
        signal,
      );
      evidence = validLegs(result, required.length);
    } catch {
      uncheckedReason = 'TRAVEL_UNAVAILABLE';
    }
  }
  const candidate = canonicalHash({
    base_plan_version: base.plan_version,
    dates: request.dates,
    travel_mode: request.travel_mode ?? null,
    activities: draft.activities,
    locations: draft.selected_locations,
    proposed_changes: request.proposed_changes ?? [],
  });
  const evidenceHash = canonicalHash({ evidence, reason: uncheckedReason ?? null });
  const compact: Compact = {
    actor_user_id: actor,
    activities,
    dates: request.dates,
    request,
    mode: request.travel_mode ?? null,
    page_size: request.page_size ?? DSS_POLICY.defaultPage,
    cursor_secret: randomBytes(32).toString('hex'),
    ...(uncheckedReason ? { unchecked_reason: uncheckedReason } : {}),
  };
  const scanned = scan(compact, evidence, 0, candidate, evidenceHash);
  const { result: first, resultHash } = scanned;
  const counts = {
    total_warnings: first.total_warnings,
    unchecked_legs: first.unchecked_legs,
    travel_check: first.travel_check,
  };
  signal?.throwIfAborted();
  return db.withTransaction(async (client) => {
    await dssAccess(client, trip, actor, request.expected_plan_version, true);
    // Keep a short grace period for a precise VALIDATION_EXPIRED response. Reclaim
    // a bounded batch per new snapshot without waiting on concurrent collectors.
    const row = (
      await client.query<SnapshotRow>(
        `WITH expired AS (
           SELECT id FROM dss_validation_snapshots
           WHERE expires_at < now() - interval '10 minutes'
           ORDER BY expires_at LIMIT 32 FOR UPDATE SKIP LOCKED
         ), removed AS (
           DELETE FROM dss_validation_snapshots s USING expired e WHERE s.id=e.id
         )
         INSERT INTO dss_validation_snapshots
      (trip_id,base_plan_version,candidate_hash,evidence_hash,result_hash,schema_version,compact_input,leg_evidence,counts,expires_at)
      VALUES ($1,$2,$3,$4,$5,'dss-validation-v1',$6::jsonb,$7::jsonb,$8::jsonb,now()+interval '10 minutes') RETURNING *`,
        [
          trip,
          base.plan_version,
          candidate,
          evidenceHash,
          resultHash,
          JSON.stringify(compact),
          JSON.stringify(evidence),
          JSON.stringify(counts),
        ],
      )
    ).rows[0]!;
    return page(row, 0, scanned);
  });
}
