import { geoapifyDresscodeCategory } from './dresscode-v13-policy';
import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { status as grpcStatus } from '@grpc/grpc-js';
import { DatabaseProvider } from '@wolfari/database';
import { isCalendarDate, isPoiCategory } from '@wolfari/common';
import { createHmac, randomInt } from 'node:crypto';
import {
  digest,
  fail,
  insertReceipt,
  lockOperation,
  MAX_INT32,
  positiveRevision,
  receiptById,
  uuid,
  verifyReceipt,
  type QueryClient,
} from '../trip-common';
import { ACCESS_SQL, type AccessRow } from '../planning/plan.projection';
import { isPlanEditor } from '../planning/plan.service';
import { insertPlanUpdated, type PlanChange } from '../planning/plan.events';
import { DressCodeImageService } from '../planning/dress-code-image.service';
import { TravelClient } from '../planning/travel.client';
import { assertDresscodeScopeAvailable } from './scope-occupancy';
import { DresscodeV11Service } from './v11.service';
import { normalizeSelection } from './v11-domain';
import { effectiveSession } from './effective-dresscode';
import {
  ACTIONS,
  EDITOR_ACTIONS,
  colors,
  constraints,
  effectiveScopeKeys,
  futureDeadline,
  keys,
  object,
  scope,
  tallyVotes,
  text,
  type Constraint,
  type ProposalOption,
  type Scope,
} from './domain';

export type DresscodeInput = {
  action: string;
  actorUserId: string;
  tripId: string;
  operationId?: string;
  payload: Record<string, unknown>;
  correlationId: string;
};
type Proposal = Scope & {
  id: string;
  trip_id: string;
  title: string;
  instruction: string | null;
  status: string;
  version: number;
  source: 'MANUAL' | 'DSS';
  recommendation_id: string | null;
  reference_image_key: string | null;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
};
type Poll = {
  id: string;
  trip_id: string;
  proposal_id: string;
  status: string;
  closes_at: Date | string;
  opened_at: Date | string;
  closed_at: Date | string | null;
  tally: ReturnType<typeof tallyVotes> | null;
};
type Recommendation = {
  id: string;
  trip_id: string;
  requested_by: string;
  base_plan_version: number;
  context_snapshot: Record<string, unknown>;
  result: Record<string, unknown>;
  expires_at: Date | string;
  invalidated_at: Date | string | null;
};
type Activity = {
  id: string;
  title: string;
  activity_type: string;
  starts_at: Date | string | null;
  ends_at: Date | string | null;
  plan_date: string | null;
  local_hour: number | null;
  session?: Scope['session'];
  latitude: string | null;
  longitude: string | null;
  metadata: Record<string, unknown> | null;
  provider: string | null;
  provider_place_id: string | null;
};
type Decision = {
  id: string;
  proposal_id: string;
  option_id: string;
  scope_key: string;
  scope_version: number;
  active: boolean;
  legacy_dress_code_id: string | null;
  effective_at: Date | string;
  ended_at: Date | string | null;
  decided_by: string;
};
const SCOPE_FIELDS = ['scope_type', 'target_id', 'plan_date', 'session'];
const PROPOSAL_FIELDS = [
  ...SCOPE_FIELDS,
  'title',
  'instruction',
  'options',
  'recommendation_id',
  'reference_image_id',
  'expected_plan_version',
  'proposal_id',
  'expected_version',
];
const ISO = (value: Date | string) => new Date(value).toISOString();
const DATE_SQL = `to_char(p.plan_date,'YYYY-MM-DD') AS plan_date`;
const PROPOSAL_SQL = `p.id,p.trip_id,p.scope_type,p.scope_key,p.target_id,${DATE_SQL},p.session,
  p.title,p.instruction,p.status,p.version,p.source,p.recommendation_id,p.reference_image_key,
  p.created_by,p.created_at,p.updated_at`;
const CATEGORIES = new Set([
  'museum',
  'historic',
  'attraction',
  'viewpoint',
  'park',
  'beach',
  'temple',
  'gallery',
  'zoo',
  'theme_park',
  'old_quarter',
  'craft_village',
  'market',
  'nature_area',
  'performance_venue',
  'water_park',
  'playground',
  'walking_street',
  'bridge',
  'cave',
  'waterfall',
  'campground',
  'trailhead',
  'restaurant',
  'food_street',
  'cafe',
  'accommodation',
  'bar_nightlife',
  'shopping',
  'entertainment',
  'sports_recreation',
  'wellness',
  'transport_hub',
  'traveler_service',
  'other',
]);
const TYPE_CATEGORY: Record<string, string> = {
  TEMPLE: 'temple',
  CHURCH: 'temple',
  BEACH: 'beach',
  MUSEUM: 'museum',
  SIGHTSEEING: 'attraction',
  FOOD: 'restaurant',
  MEAL: 'restaurant',
  CAFE: 'cafe',
  SHOPPING: 'shopping',
  HOTEL: 'accommodation',
  STAY: 'accommodation',
  HIKING: 'trailhead',
  TREKKING: 'trailhead',
  CAMPING: 'campground',
  PARK: 'park',
  SWIMMING: 'water_park',
  TRANSIT: 'transport_hub',
  TRANSPORT: 'transport_hub',
};
export function categoryForActivity(
  activity: Pick<Activity, 'activity_type' | 'metadata'> & Partial<Pick<Activity, 'provider'>>,
): string {
  const mapped = geoapifyDresscodeCategory(activity);
  if (mapped) return mapped;
  const metadata = activity.metadata ?? {};
  const categories = Array.isArray(metadata.categories) ? metadata.categories : [];
  for (const candidate of [metadata.category, ...categories]) {
    if (typeof candidate !== 'string') continue;
    const normalized = candidate.toLowerCase().split('.').at(-1)!;
    if (CATEGORIES.has(normalized)) return normalized;
  }
  const normalized = activity.activity_type.trim().toLowerCase();
  return CATEGORIES.has(normalized)
    ? normalized
    : (TYPE_CATEGORY[normalized.toUpperCase()] ?? 'other');
}
export function activityInsideScope(
  activity: Pick<Activity, 'id' | 'plan_date' | 'local_hour' | 'session'>,
  selected: Scope,
) {
  if (selected.scope_type === 'TRIP') return true;
  if (selected.scope_type === 'ACTIVITY') return activity.id === selected.target_id;
  if (activity.plan_date !== selected.plan_date) return false;
  return selected.scope_type === 'DAY' || effectiveSession(activity) === selected.session;
}
function viewProposal(row: Proposal) {
  const { reference_image_key, ...value } = row;
  return {
    ...value,
    created_at: ISO(row.created_at),
    updated_at: ISO(row.updated_at),
    reference_image_available: !!reference_image_key,
  };
}
export function assertOptionConstraints(
  options: Pick<ProposalOption, 'colors' | 'instruction'>[],
  restrictions: Constraint[],
  palette: Record<string, unknown>[],
  generalInstruction: string | null,
) {
  for (const option of options) {
    const colorIds = new Set(
      option.colors.map(
        (color) =>
          palette.find((entry) => String(entry.hex).toUpperCase() === color.hex.toUpperCase())
            ?.id ?? color.id,
      ),
    );
    const instructions = [generalInstruction, option.instruction]
      .filter(Boolean)
      .join(' ')
      .normalize('NFKC')
      .toLowerCase();
    for (const rule of restrictions) {
      if (
        (rule.type === 'REQUIRED_COLOR' && !colorIds.has(rule.color_id)) ||
        (rule.type === 'FORBIDDEN_COLOR' && colorIds.has(rule.color_id)) ||
        (rule.type === 'GARMENT' &&
          !instructions.includes(rule.instruction!.normalize('NFKC').toLowerCase()))
      )
        return fail('VALIDATION_FAILED', 400, { reason: 'HARD_CONSTRAINT_VIOLATION' });
    }
  }
}

/** Research needs contextual features, never itinerary identities, titles or precise locations. */
export function researchSnapshot(
  context: Record<string, unknown>,
  result: Record<string, unknown>,
  colorA: Record<string, unknown>,
  colorB: Record<string, unknown>,
  tripGroup: string,
) {
  const activities = Array.isArray(context.activities) ? context.activities.map(object) : [];
  const aliases = new Map(activities.map((activity, index) => [activity.id, `a${index + 1}`]));
  const dayAliases = new Map<string, string>();
  const dayAlias = (date: unknown) => {
    if (typeof date !== 'string' || date === 'UNDATED') return null;
    if (!dayAliases.has(date)) dayAliases.set(date, `d${dayAliases.size + 1}`);
    return dayAliases.get(date);
  };
  const breakdown = (value: unknown) =>
    Array.isArray(value)
      ? value.map((raw) => {
          const entry = object(raw);
          const weather =
            entry.weather_provenance && typeof entry.weather_provenance === 'object'
              ? object(entry.weather_provenance)
              : null;
          return {
            activity_alias: aliases.get(entry.activity_id) ?? null,
            day_group: dayAlias(entry.plan_date),
            category: entry.category,
            environment: entry.environment,
            alpha: entry.alpha,
            d: entry.d,
            w: entry.w,
            weather_used: entry.weather_used,
            beta_d: entry.beta_d,
            beta_w: entry.beta_w,
            score_index: entry.score_index,
            evidence_found: entry.evidence_found,
            category_source_id: entry.category_source_id,
            weather_source_id: entry.weather_source_id,
            weather_provenance: weather
              ? {
                  tag: weather.tag,
                  source: weather.source,
                  stale: weather.stale,
                  is_mock: weather.is_mock,
                }
              : null,
          };
        })
      : [];
  const candidate = (color: Record<string, unknown>) => ({
    id: color.id,
    features: color.features,
    score_index: color.score_index,
    coverage: color.coverage,
    per_activity_breakdown: breakdown(color.per_activity_breakdown),
  });
  return {
    scope_type: context.scope_type,
    session: context.session ?? null,
    trip_group: tripGroup,
    activities: activities.map((activity) => ({
      activity_alias: aliases.get(activity.id),
      day_group: dayAlias(activity.plan_date),
      category: activity.category,
      activity_type: activity.activity_type,
      environment: activity.environment,
    })),
    color_a: candidate(colorA),
    color_b: candidate(colorB),
    model: result.model,
    ranking_version: result.ranking_version,
    per_activity_breakdown: breakdown(result.per_activity_breakdown),
    evidence_sources: result.evidence_sources,
  };
}

@Injectable()
export class DresscodeService {
  constructor(
    private readonly database: DatabaseProvider,
    private readonly travel: TravelClient,
    private readonly config: ConfigService,
    @Optional() private readonly images?: DressCodeImageService,
  ) {}

  async execute(raw: DresscodeInput): Promise<Record<string, unknown>> {
    const input: DresscodeInput = {
      ...raw,
      actorUserId: uuid(raw.actorUserId),
      tripId: uuid(raw.tripId),
      correlationId: uuid(raw.correlationId),
      payload: object(raw.payload),
    };
    if (input.payload.schema_version === 2 && input.action === 'RECOMMEND')
      return this.previewColors(input);
    if (input.payload.schema_version === 2)
      return new DresscodeV11Service(this.database, this.travel).execute(input);
    if (!ACTIONS.has(input.action)) return fail('VALIDATION_FAILED', 400);
    if (input.action === 'LIST') return this.list(input);
    if (input.action === 'PREVIEW_CLOTHING_NOTICES') return this.previewClothingNotices(input);
    if (input.action === 'RECOMMEND') return this.recommend(input);
    if (input.action === 'PAIRWISE_CHALLENGE') return this.challenge(input);
    if (input.action === 'PAIRWISE_FEEDBACK') return this.feedback(input);
    input.operationId = uuid(input.operationId);
    const operationId = input.operationId;
    const operationType = `DRESSCODE_${input.action}`;
    const requestHash = digest({
      operationType,
      tripId: input.tripId,
      actor: input.actorUserId,
      payload: input.payload,
    });
    let imageKey: string | undefined;
    if (
      ['CREATE_PROPOSAL', 'UPDATE_PROPOSAL'].includes(input.action) &&
      input.payload.reference_image_id != null
    ) {
      if (!this.images) return fail('SERVICE_UNAVAILABLE', 503);
      const imageId = uuid(input.payload.reference_image_id);
      await this.images.authorize(input.tripId, input.actorUserId, true, true);
      const replay = await this.database.query(
        'SELECT operation_id FROM trip_operations WHERE operation_id=$1',
        [operationId],
      );
      if (!replay.rows.length) await this.images.validate(input.tripId, input.actorUserId, imageId);
      imageKey = this.images.key(input.tripId, input.actorUserId, imageId);
    }
    return this.database.withTransaction(async (client) => {
      await lockOperation(client, operationId);
      const access = await this.access(client, input, true);
      if (
        EDITOR_ACTIONS.has(input.action) &&
        !isPlanEditor(access.role, access.plan_edit_policy, access.selected_editor)
      )
        return fail('PERMISSION_DENIED', 403);
      const receipt = await receiptById(client, operationId);
      if (receipt)
        return object(
          verifyReceipt(receipt, {
            operationType,
            actorUserId: input.actorUserId,
            requestHash,
            tripId: input.tripId,
          }),
        );
      // Legacy free-text/color-array writes cannot be translated into typed rules safely.
      // Exact historical receipt replay above remains available; new writes use schema 2.
      if (input.payload.schema_version !== 2)
        return fail('STATE_CONFLICT', 409, { reason: 'TYPED_DRESSCODE_REQUIRED' });
      if (access.archived_at !== null) return fail('STATE_CONFLICT', 409);
      if (
        input.action !== 'VOTE' &&
        positiveRevision(input.payload.expected_plan_version) !== access.plan_version
      )
        return fail('VERSION_CONFLICT', 409, {
          plan_version: access.plan_version,
          export_revision: access.export_revision,
        });
      await this.closeExpired(client, input);
      let result: Record<string, unknown>;
      if (input.action === 'CREATE_PROPOSAL' || input.action === 'UPDATE_PROPOSAL')
        result = await this.saveProposal(client, input, access, imageKey);
      else if (input.action === 'DELETE_PROPOSAL')
        result = await this.deleteProposal(client, input);
      else if (input.action === 'ADD_OPTION') result = await this.addOption(client, input, access);
      else if (input.action === 'OPEN_POLL') result = await this.openPoll(client, input);
      else if (input.action === 'VOTE') result = await this.vote(client, input, access);
      else if (input.action === 'CLOSE_POLL') result = await this.closePoll(client, input);
      else result = await this.decide(client, input, access);
      let planVersion = access.plan_version,
        exportRevision = access.export_revision;
      if (input.action !== 'VOTE') {
        if (planVersion >= MAX_INT32 || exportRevision >= MAX_INT32)
          return fail('STATE_CONFLICT', 409);
        const next = (
          await client.query<{ plan_version: number; export_revision: number }>(
            `UPDATE trips SET plan_version=plan_version+1,export_revision=export_revision+1,updated_at=clock_timestamp()
           WHERE id=$1 RETURNING plan_version,export_revision`,
            [input.tripId],
          )
        ).rows[0]!;
        planVersion = next.plan_version;
        exportRevision = next.export_revision;
        const entityId = String(result.proposal_id ?? result.id ?? input.tripId);
        const changes = Array.isArray(result.plan_changes)
          ? (result.plan_changes as PlanChange[])
          : [{ type: 'DRESS_CODE' as const, id: entityId, action: 'UPSERT' as const }];
        delete result.plan_changes;
        await insertPlanUpdated(client, { ...input, operationId, planVersion, changes });
        await client.query(
          `UPDATE dresscode_recommendations SET invalidated_at=clock_timestamp()
           WHERE trip_id=$1 AND invalidated_at IS NULL`,
          [input.tripId],
        );
        await client.query(
          `INSERT INTO trip_audit_logs(trip_id,actor_user_id,action,entity_type,entity_id,from_version,to_version,details,correlation_id)
           VALUES($1,$2,$3,'DRESS_CODE',$4,$5,$6,$7::jsonb,$8)`,
          [
            input.tripId,
            input.actorUserId,
            operationType,
            entityId,
            access.plan_version,
            planVersion,
            JSON.stringify({ scope_key: result.scope_key ?? null }),
            input.correlationId,
          ],
        );
      }
      const outcome = {
        ...result,
        trip_id: input.tripId,
        plan_version: planVersion,
        export_revision: exportRevision,
      };
      await insertReceipt(client, {
        ...input,
        operationId,
        operationType,
        requestHash,
        contextRevision: planVersion,
        outcome,
        commandPayload: input.payload,
      });
      return outcome;
    });
  }

  private async access(
    client: QueryClient,
    input: Pick<DresscodeInput, 'tripId' | 'actorUserId'>,
    lock = false,
  ) {
    if (lock)
      await client.query('SELECT id FROM trips WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [
        input.tripId,
      ]);
    return (
      (
        await client.query<AccessRow>(ACCESS_SQL + (lock ? ' FOR UPDATE OF m' : ''), [
          input.tripId,
          input.actorUserId,
        ])
      ).rows[0] ?? fail('RESOURCE_NOT_FOUND', 404)
    );
  }
  private async assertScope(client: QueryClient, selected: Scope, trip: AccessRow) {
    if (selected.scope_type === 'ACTIVITY') {
      if (
        !(
          await client.query('SELECT id FROM activities WHERE id=$1 AND trip_id=$2', [
            selected.target_id,
            trip.id,
          ])
        ).rows.length
      )
        return fail('VALIDATION_FAILED', 400);
    } else if (selected.plan_date) {
      const result = await client.query<{ valid: boolean }>(
        `SELECT $1::date::timestamp AT TIME ZONE $2 < $3::timestamptz
          AND ($1::date+1)::timestamp AT TIME ZONE $2 > $4::timestamptz AS valid`,
        [selected.plan_date, trip.timezone, trip.end_at, trip.start_at],
      );
      if (!result.rows[0]?.valid) return fail('VALIDATION_FAILED', 400);
    }
  }
  private async activities(client: QueryClient, tripId: string): Promise<Activity[]> {
    return (
      await client.query<Activity>(
        `SELECT a.id,a.title,a.activity_type,a.starts_at,a.ends_at,
       coalesce(to_char(a.starts_at AT TIME ZONE t.timezone,'YYYY-MM-DD'),to_char(a.scheduled_date,'YYYY-MM-DD')) AS plan_date,
       extract(hour FROM a.starts_at AT TIME ZONE t.timezone)::integer AS local_hour,s.session,
       l.latitude::text,l.longitude::text,l.metadata,l.provider,l.provider_place_id
       FROM activities a JOIN trips t ON t.id=a.trip_id
       LEFT JOIN selected_locations l ON l.id=a.selected_location_id AND l.trip_id=a.trip_id
       LEFT JOIN dresscode_v11_session_assignments s ON s.trip_id=a.trip_id AND s.activity_id=a.id
       WHERE a.trip_id=$1 ORDER BY a.position,a.id`,
        [tripId],
      )
    ).rows;
  }
  private async previewClothingNotices(input: DresscodeInput) {
    keys(input.payload, [...SCOPE_FIELDS, 'activity_ids']);
    const selected = scope(input.payload);
    let requestedIds: Set<string> | undefined;
    if (Object.hasOwn(input.payload, 'activity_ids')) {
      const rawIds = input.payload.activity_ids;
      if (selected.scope_type === 'ACTIVITY' || !Array.isArray(rawIds) || !rawIds.length)
        return fail('VALIDATION_FAILED', 400);
      if (rawIds.length > 200)
        return fail('VALIDATION_FAILED', 400, { reason: 'ACTIVITY_LIMIT_EXCEEDED' });
      requestedIds = new Set(rawIds.map((id) => uuid(id)));
      if (requestedIds.size !== rawIds.length) return fail('VALIDATION_FAILED', 400);
    }
    const snapshot = await this.database.withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const access = await this.access(client, input);
      await this.assertScope(client, selected, access);
      const inScope = (await this.activities(client, input.tripId)).filter((activity) =>
        activityInsideScope(activity, selected),
      );
      if (requestedIds && [...requestedIds].some((id) => !inScope.some((a) => a.id === id)))
        return fail('VALIDATION_FAILED', 400, { reason: 'ACTIVITY_OUTSIDE_SCOPE' });
      const activities = requestedIds ? inScope.filter((a) => requestedIds.has(a.id)) : inScope;
      if (activities.length > 200)
        return fail('VALIDATION_FAILED', 400, { reason: 'ACTIVITY_LIMIT_EXCEEDED' });
      return { access, activities };
    });
    const context = {
      timezone: snapshot.access.timezone,
      activities: snapshot.activities.map((activity) => {
        const metadata = activity.metadata ?? {};
        const mapped = geoapifyDresscodeCategory(activity);
        const candidates = mapped
          ? [mapped]
          : [metadata.category, ...(Array.isArray(metadata.categories) ? metadata.categories : [])];
        const categoryCandidates = candidates.flatMap((candidate) => {
          if (typeof candidate !== 'string') return [];
          const normalized = candidate.trim().toLowerCase();
          return isPoiCategory(normalized) ? [normalized] : [];
        });
        const coordinate = (value: string | null) => {
          if (value === null) return null;
          const parsed = Number(value);
          return Number.isFinite(parsed) ? parsed : null;
        };
        return {
          id: activity.id,
          category_candidates: [...new Set(categoryCandidates)],
          plan_date: activity.plan_date,
          starts_at: activity.starts_at ? ISO(activity.starts_at) : null,
          ends_at: activity.ends_at ? ISO(activity.ends_at) : null,
          latitude: coordinate(activity.latitude),
          longitude: coordinate(activity.longitude),
          provider: activity.provider,
          provider_place_id: activity.provider_place_id,
        };
      }),
    };
    let result: Record<string, unknown>;
    if (!context.activities.length) {
      result = {
        rule_version: '2.1',
        by_activity: [],
        shared_notices: [],
        individual_notices: [],
        advisories: [],
        warnings: [{ code: 'NO_ACTIVITIES_IN_SCOPE', activity_ids: [] }],
      };
    } else {
      try {
        const response = await this.travel.evaluateClothingNotices(
          { context_json: JSON.stringify(context) },
          input.correlationId,
        );
        result = this.clothingNoticesResult(JSON.parse(response.result_json), snapshot.activities);
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === grpcStatus.INVALID_ARGUMENT)
          return fail('VALIDATION_FAILED', 400);
        return fail('SERVICE_UNAVAILABLE', 503);
      }
    }
    // The provider call happens after the snapshot transaction has closed. Recheck current
    // membership and revision before returning a result derived from that snapshot.
    await this.database.withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const current = await this.access(client, input);
      if (current.plan_version !== snapshot.access.plan_version)
        return fail('VERSION_CONFLICT', 409, { plan_version: current.plan_version });
    });
    return { ...result, scope: selected, plan_version: snapshot.access.plan_version };
  }
  private clothingNoticesResult(value: unknown, activities: Activity[]): Record<string, unknown> {
    const record = (raw: unknown): raw is Record<string, unknown> =>
      !!raw && typeof raw === 'object' && !Array.isArray(raw);
    if (
      !record(value) ||
      value.rule_version !== '2.1' ||
      !Array.isArray(value.by_activity) ||
      value.by_activity.length !== activities.length ||
      !['shared_notices', 'individual_notices', 'advisories', 'warnings'].every((key) =>
        Array.isArray(value[key]),
      )
    )
      throw new Error('Invalid clothing notices response');
    const expected = new Set(activities.map((activity) => activity.id));
    const days = new Map(activities.map((activity) => [activity.id, activity.plan_date]));
    const seen = new Set<string>();
    const ruleIds = new Map<string, Set<string>>();
    for (const activity of value.by_activity) {
      if (
        !record(activity) ||
        typeof activity.activity_id !== 'string' ||
        !expected.has(activity.activity_id) ||
        seen.has(activity.activity_id) ||
        (activity.category !== null && !isPoiCategory(activity.category)) ||
        activity.day_key !== days.get(activity.activity_id) ||
        (activity.day_key !== null && !isCalendarDate(activity.day_key)) ||
        !['OUTDOOR', 'INDOOR', 'MIXED', 'UNKNOWN'].includes(String(activity.exposure)) ||
        !Array.isArray(activity.all) ||
        !Array.isArray(activity.visible) ||
        !Array.isArray(activity.overflow) ||
        activity.visible.length > 3 ||
        JSON.stringify(activity.all) !== JSON.stringify([...activity.visible, ...activity.overflow])
      )
        throw new Error('Invalid clothing notices activity');
      seen.add(activity.activity_id);
      const ownRules = new Set<string>();
      for (const notice of activity.all) {
        if (
          !record(notice) ||
          notice.activity_id !== activity.activity_id ||
          typeof notice.rule_id !== 'string' ||
          !notice.rule_id.length ||
          ownRules.has(notice.rule_id) ||
          typeof notice.title !== 'string' ||
          typeof notice.message !== 'string' ||
          !Number.isInteger(notice.priority) ||
          notice.day_key !== activity.day_key ||
          ![null, 'DAY', 'HOURLY'].includes(notice.weather_scope as string | null) ||
          !Array.isArray(notice.source_rule_ids) ||
          !notice.source_rule_ids.every((id) => typeof id === 'string') ||
          !['DIRECT', 'CONDITIONAL'].includes(String(notice.advice_type)) ||
          notice.requirement !== 'RECOMMENDED'
        )
          throw new Error('Invalid clothing notice');
        ownRules.add(notice.rule_id);
      }
      ruleIds.set(activity.activity_id, ownRules);
    }
    for (const shared of value.shared_notices as unknown[]) {
      if (
        !record(shared) ||
        typeof shared.rule_id !== 'string' ||
        !Array.isArray(shared.activity_ids) ||
        shared.activity_ids.length < 2 ||
        new Set(shared.activity_ids).size !== shared.activity_ids.length ||
        shared.activity_ids.some(
          (id) => typeof id !== 'string' || !ruleIds.get(id)?.has(String(shared.rule_id)),
        )
      )
        throw new Error('Invalid shared clothing notice');
    }
    for (const individual of value.individual_notices as unknown[]) {
      if (
        !record(individual) ||
        typeof individual.activity_id !== 'string' ||
        typeof individual.rule_id !== 'string' ||
        !ruleIds.get(individual.activity_id)?.has(individual.rule_id)
      )
        throw new Error('Invalid individual clothing notice');
    }
    for (const warning of value.warnings as unknown[]) {
      if (
        !record(warning) ||
        typeof warning.code !== 'string' ||
        !Array.isArray(warning.activity_ids) ||
        warning.activity_ids.some((id) => typeof id !== 'string' || !expected.has(id))
      )
        throw new Error('Invalid clothing notice warning');
    }
    for (const advisory of value.advisories as unknown[]) {
      if (
        !record(advisory) ||
        advisory.advisory_type !== 'CHANGE_OF_CLOTHES' ||
        advisory.advice_type !== 'CONDITIONAL' ||
        advisory.requirement !== 'RECOMMENDED' ||
        !isCalendarDate(advisory.day_key) ||
        typeof advisory.message !== 'string' ||
        !Array.isArray(advisory.activity_ids) ||
        advisory.activity_ids.length < 2 ||
        advisory.activity_ids.some(
          (id) => typeof id !== 'string' || !expected.has(id) || days.get(id) !== advisory.day_key,
        )
      )
        throw new Error('Invalid clothing notice advisory');
    }
    return value;
  }
  private async proposal(client: QueryClient, tripId: string, id: unknown) {
    return (
      (
        await client.query<Proposal>(
          `SELECT ${PROPOSAL_SQL} FROM dresscode_proposals p WHERE p.id=$1 AND p.trip_id=$2 FOR UPDATE`,
          [uuid(id), tripId],
        )
      ).rows[0] ?? fail('RESOURCE_NOT_FOUND', 404)
    );
  }
  private async options(client: QueryClient, proposalId: string) {
    return (
      await client.query<ProposalOption>(
        'SELECT id,label,colors,instruction FROM dresscode_options WHERE proposal_id=$1 ORDER BY position,id',
        [proposalId],
      )
    ).rows;
  }
  private async audit(
    client: QueryClient,
    input: DresscodeInput,
    proposalId: string | null,
    action: string,
    details: unknown = {},
  ) {
    await client.query(
      'INSERT INTO dresscode_audit(trip_id,proposal_id,action,actor_user_id,correlation_id,details,plan_version) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)',
      [
        input.tripId,
        proposalId,
        action,
        input.actorUserId,
        input.correlationId,
        JSON.stringify(details),
        Number.isInteger(input.payload.expected_plan_version)
          ? Number(input.payload.expected_plan_version) + 1
          : null,
      ],
    );
  }
  private auxiliaryCommand(input: DresscodeInput) {
    return {
      operationId: uuid(input.operationId),
      operationType: `DRESSCODE_${input.action}`,
      requestHash: digest({
        action: input.action,
        tripId: input.tripId,
        actor: input.actorUserId,
        payload: input.payload,
      }),
    };
  }
  private async auxiliaryReplay(
    client: QueryClient,
    input: DresscodeInput,
    command: ReturnType<DresscodeService['auxiliaryCommand']>,
  ) {
    const receipt = await receiptById(client, command.operationId);
    return receipt
      ? object(
          verifyReceipt(receipt, {
            operationType: command.operationType,
            requestHash: command.requestHash,
            tripId: input.tripId,
            actorUserId: input.actorUserId,
          }),
        )
      : undefined;
  }
  private async auxiliaryReceipt(
    client: QueryClient,
    input: DresscodeInput,
    command: ReturnType<DresscodeService['auxiliaryCommand']>,
    planVersion: number,
    outcome: Record<string, unknown>,
  ) {
    await insertReceipt(client, {
      ...input,
      ...command,
      contextRevision: planVersion,
      outcome,
      commandPayload: input.payload,
    });
    return outcome;
  }
  private async pollTally(client: QueryClient, poll: Poll) {
    const options = await this.options(client, poll.proposal_id);
    const votes = (
      await client.query<{ member_id: string; option_id: string }>(
        'SELECT member_id,option_id FROM dresscode_votes WHERE poll_id=$1',
        [poll.id],
      )
    ).rows;
    const current = new Set(
      (
        await client.query<{ id: string }>(
          'SELECT id FROM trip_members WHERE trip_id=$1 AND left_at IS NULL',
          [poll.trip_id],
        )
      ).rows.map((row) => row.id),
    );
    return tallyVotes(
      options.map((option) => option.id),
      votes,
      current,
    );
  }
  private async finishPoll(client: QueryClient, input: DresscodeInput, poll: Poll, reason: string) {
    if (poll.status !== 'OPEN') return poll;
    const tally = await this.pollTally(client, poll);
    const closed = (
      await client.query<Poll>(
        "UPDATE dresscode_polls SET status='CLOSED',closed_at=clock_timestamp(),tally=$2::jsonb WHERE id=$1 RETURNING *",
        [poll.id, JSON.stringify(tally)],
      )
    ).rows[0]!;
    await client.query(
      "UPDATE dresscode_proposals SET status='CLOSED',version=version+1,updated_at=clock_timestamp() WHERE id=$1 AND status='VOTING'",
      [poll.proposal_id],
    );
    await this.audit(client, input, poll.proposal_id, 'POLL_CLOSED', {
      poll_id: poll.id,
      reason,
      ...tally,
    });
    return closed;
  }
  private async closeExpired(client: QueryClient, input: DresscodeInput) {
    const due = (
      await client.query<Poll>(
        "SELECT * FROM dresscode_polls WHERE trip_id=$1 AND status='OPEN' AND closes_at<=clock_timestamp() FOR UPDATE",
        [input.tripId],
      )
    ).rows;
    for (const poll of due) await this.finishPoll(client, input, poll, 'DEADLINE_REACHED');
  }

  private async list(input: DresscodeInput): Promise<Record<string, unknown>> {
    keys(input.payload, []);
    return this.database.withTransaction(async (client) => {
      const access = await this.access(client, input, true);
      await this.closeExpired(client, input);
      const proposals = (
        await client.query<Proposal>(
          `SELECT ${PROPOSAL_SQL} FROM dresscode_proposals p WHERE p.trip_id=$1 ORDER BY p.created_at,p.id`,
          [input.tripId],
        )
      ).rows;
      const optionRows = (
        await client.query<ProposalOption & { proposal_id: string }>(
          `SELECT o.id,o.proposal_id,o.label,o.colors,o.instruction FROM dresscode_options o
         JOIN dresscode_proposals p ON p.id=o.proposal_id WHERE p.trip_id=$1 ORDER BY o.position,o.id`,
          [input.tripId],
        )
      ).rows;
      const polls = (
        await client.query<Poll>(
          'SELECT id,trip_id,proposal_id,status,opened_at,closes_at,closed_at,tally FROM dresscode_polls WHERE trip_id=$1 ORDER BY opened_at,id',
          [input.tripId],
        )
      ).rows;
      const votes = (
        await client.query<{ poll_id: string; option_id: string }>(
          'SELECT poll_id,option_id FROM dresscode_votes WHERE member_id=$1',
          [access.membership_id],
        )
      ).rows;
      const eligible = new Set(
        (
          await client.query<{ poll_id: string }>(
            'SELECT poll_id FROM dresscode_poll_electorate WHERE member_id=$1',
            [access.membership_id],
          )
        ).rows.map((row) => row.poll_id),
      );
      const electorateCounts = new Map(
        (
          await client.query<{ poll_id: string; eligible_voter_count: number }>(
            `SELECT e.poll_id,count(*)::integer AS eligible_voter_count
             FROM dresscode_poll_electorate e
             JOIN trip_members m ON m.id=e.member_id AND m.trip_id=e.trip_id AND m.left_at IS NULL
             WHERE e.trip_id=$1 GROUP BY e.poll_id`,
            [input.tripId],
          )
        ).rows.map((row) => [row.poll_id, row.eligible_voter_count]),
      );
      const decisions = (
        await client.query<Decision>(
          `SELECT id,proposal_id,option_id,scope_key,scope_version,active,legacy_dress_code_id,effective_at,ended_at,decided_by
         FROM dresscode_decisions WHERE trip_id=$1 ORDER BY effective_at,id`,
          [input.tripId],
        )
      ).rows;
      const history = (
        await client.query(
          `SELECT id,proposal_id,action,actor_user_id,details,created_at FROM dresscode_audit
         WHERE trip_id=$1 ORDER BY created_at,id`,
          [input.tripId],
        )
      ).rows;
      const activities = await this.activities(client, input.tripId);
      const active = new Map(
        decisions
          .filter((decision) => decision.active)
          .map((decision) => [decision.scope_key, decision]),
      );
      const effective = activities.map((activity) => {
        const candidates = effectiveScopeKeys(activity);
        const decision = candidates.map((key) => active.get(key)).find(Boolean);
        const chosen = decision
          ? optionRows.find((option) => option.id === decision.option_id)
          : null;
        return {
          activity_id: activity.id,
          plan_date: activity.plan_date,
          decision_id: decision?.id ?? null,
          option: chosen
            ? {
                id: chosen.id,
                label: chosen.label,
                colors: chosen.colors,
                instruction: chosen.instruction,
              }
            : null,
        };
      });
      const pollViews = [];
      for (const poll of polls) {
        const tally = poll.status === 'OPEN' ? await this.pollTally(client, poll) : poll.tally;
        pollViews.push({
          ...poll,
          opened_at: ISO(poll.opened_at),
          closes_at: ISO(poll.closes_at),
          closed_at: poll.closed_at ? ISO(poll.closed_at) : null,
          tally,
          eligible: eligible.has(poll.id),
          eligible_voter_count: electorateCounts.get(poll.id) ?? 0,
          my_option_id: votes.find((vote) => vote.poll_id === poll.id)?.option_id ?? null,
        });
      }
      return {
        trip_id: input.tripId,
        plan_version: access.plan_version,
        export_revision: access.export_revision,
        capabilities: {
          recommendations: true,
          scopes: ['ACTIVITY', 'SESSION', 'DAY', 'TRIP'],
          polls: true,
          pairwise_feedback: true,
        },
        permissions: {
          can_read: true,
          can_edit:
            access.archived_at === null &&
            isPlanEditor(access.role, access.plan_edit_policy, access.selected_editor),
        },
        proposals: proposals.map((proposal) => ({
          ...viewProposal(proposal),
          options: optionRows
            .filter((option) => option.proposal_id === proposal.id)
            .map((option) => ({
              id: option.id,
              label: option.label,
              colors: option.colors,
              instruction: option.instruction,
            })),
        })),
        polls: pollViews,
        decisions,
        effective_by_activity: effective,
        history,
      };
    });
  }

  private rankingContext(
    selected: Scope,
    timezone: string,
    activities: Activity[],
    restrictions: Constraint[],
    modelVersion: unknown,
  ) {
    return {
      ...selected,
      timezone,
      activities: activities.map((activity) => {
        const category = categoryForActivity(activity);
        const explicitEnvironment = activity.metadata?.environment;
        const environment = ['INDOOR', 'OUTDOOR'].includes(String(explicitEnvironment))
          ? explicitEnvironment
          : ['INDOOR', 'OUTDOOR'].includes(activity.activity_type.toUpperCase())
            ? activity.activity_type.toUpperCase()
            : 'UNKNOWN';
        return {
          id: activity.id,
          title: activity.title,
          category,
          activity_type: activity.activity_type,
          starts_at: activity.starts_at ? ISO(activity.starts_at) : null,
          ends_at: activity.ends_at ? ISO(activity.ends_at) : null,
          plan_date: activity.plan_date,
          environment,
          ...(activity.provider && activity.provider_place_id
            ? { provider: activity.provider, provider_place_id: activity.provider_place_id }
            : {}),
          ...(activity.latitude !== null && activity.longitude !== null
            ? { latitude: Number(activity.latitude), longitude: Number(activity.longitude) }
            : {}),
        };
      }),
      constraints: restrictions,
      ...(modelVersion !== undefined ? { model_version: text(modelVersion, 80) } : {}),
    };
  }

  /** A scope-aware swatch preview never persists recommendations, receipts, votes or Plan changes. */
  private async previewColors(input: DresscodeInput) {
    const scopeFields = [...SCOPE_FIELDS, 'selection_mode', 'activity_ids'];
    keys(input.payload, [...scopeFields, 'schema_version', 'constraints', 'model_version']);
    const selected = normalizeSelection(
      Object.fromEntries(
        scopeFields
          .filter((key) => Object.hasOwn(input.payload, key))
          .map((key) => [key, input.payload[key]]),
      ),
    );
    const restrictions = constraints(input.payload.constraints);
    const snapshot = await this.database.withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const access = await this.access(client, input);
      if (access.archived_at !== null) return fail('STATE_CONFLICT', 409);
      if (
        restrictions.length &&
        !isPlanEditor(access.role, access.plan_edit_policy, access.selected_editor)
      )
        return fail('PERMISSION_DENIED', 403);
      await this.assertScope(client, selected, access);
      const inScope = (await this.activities(client, input.tripId)).filter((activity) =>
        activityInsideScope(activity, selected),
      );
      if (selected.activity_ids.some((id) => !inScope.some((activity) => activity.id === id)))
        return fail('VALIDATION_FAILED', 400, { reason: 'ACTIVITY_OUTSIDE_SCOPE' });
      const activities =
        selected.selection_mode === 'SELECTED'
          ? inScope.filter((activity) => selected.activity_ids.includes(activity.id))
          : inScope;
      if (activities.length > 200)
        return fail('VALIDATION_FAILED', 400, { reason: 'ACTIVITY_LIMIT_EXCEEDED' });
      return { access, activities };
    });
    const context = this.rankingContext(
      selected,
      snapshot.access.timezone,
      snapshot.activities,
      restrictions,
      input.payload.model_version,
    );
    let result: Record<string, unknown>;
    try {
      result = object(
        JSON.parse(
          (
            await this.travel.rankDresscode(
              { context_json: JSON.stringify(context) },
              input.correlationId,
            )
          ).result_json,
        ),
      );
      if (
        !['READY', 'NEED_ACTIVITIES', 'REQUIRE_MANUAL_RESOLUTION'].includes(
          String(result.status),
        ) ||
        !Array.isArray(result.ranking) ||
        !Array.isArray(result.alternatives)
      )
        throw new Error('Invalid color suggestion result');
      const candidates = [
        ...result.ranking,
        ...result.alternatives,
        ...(result.primary_color == null ? [] : [result.primary_color]),
      ];
      for (const candidate of candidates) {
        const value = object(candidate);
        colors([{ id: value.id, name_vi: value.name_vi, hex: value.hex }]);
      }
      if (result.status === 'READY' && (!result.primary_color || !result.ranking.length))
        throw new Error('Missing color suggestions');
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === grpcStatus.INVALID_ARGUMENT)
        return fail('VALIDATION_FAILED', 400);
      return fail('SERVICE_UNAVAILABLE', 503);
    }
    await this.database.withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const current = await this.access(client, input);
      if (current.archived_at !== null || current.plan_version !== snapshot.access.plan_version)
        return fail('VERSION_CONFLICT', 409, { plan_version: current.plan_version });
      if (
        restrictions.length &&
        !isPlanEditor(current.role, current.plan_edit_policy, current.selected_editor)
      )
        return fail('PERMISSION_DENIED', 403);
    });
    return {
      ...result,
      schema_version: 2,
      scope: selected,
      plan_version: snapshot.access.plan_version,
    };
  }

  private async recommend(input: DresscodeInput) {
    keys(input.payload, [...SCOPE_FIELDS, 'constraints', 'model_version']);
    const command = this.auxiliaryCommand(input);
    const selected = scope(input.payload);
    const restrictions = constraints(input.payload.constraints);
    const snapshot = await this.database.withTransaction(async (client) => {
      await lockOperation(client, command.operationId);
      const access = await this.access(client, input);
      if (
        restrictions.length &&
        !isPlanEditor(access.role, access.plan_edit_policy, access.selected_editor)
      )
        return fail('PERMISSION_DENIED', 403);
      const replay = await this.auxiliaryReplay(client, input, command);
      if (replay) return { replay };
      if (access.archived_at !== null) return fail('STATE_CONFLICT', 409);
      await this.assertScope(client, selected, access);
      const activities = (await this.activities(client, input.tripId)).filter((activity) =>
        activityInsideScope(activity, selected),
      );
      if (activities.length > 200) return fail('VALIDATION_FAILED', 400);
      return { access, activities };
    });
    if ('replay' in snapshot) return snapshot.replay!;
    const context = this.rankingContext(
      selected,
      snapshot.access.timezone,
      snapshot.activities,
      restrictions,
      input.payload.model_version,
    );
    let result: Record<string, unknown>;
    try {
      result = object(
        JSON.parse(
          String(
            (
              await this.travel.rankDresscode(
                { context_json: JSON.stringify(context) },
                input.correlationId,
              )
            ).result_json,
          ),
        ),
      );
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === grpcStatus.INVALID_ARGUMENT)
        return fail('VALIDATION_FAILED', 400);
      return fail('SERVICE_UNAVAILABLE', 503);
    }
    return this.database.withTransaction(async (client) => {
      await lockOperation(client, command.operationId);
      const access = await this.access(client, input, true);
      const replay = await this.auxiliaryReplay(client, input, command);
      if (replay) return replay;
      if (access.archived_at !== null || access.plan_version !== snapshot.access.plan_version)
        return fail('VERSION_CONFLICT', 409, { plan_version: access.plan_version });
      const saved = (
        await client.query<{ id: string; expires_at: Date | string }>(
          `INSERT INTO dresscode_recommendations(trip_id,requested_by,base_plan_version,context_hash,context_snapshot,result)
         VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb) RETURNING id,expires_at`,
          [
            input.tripId,
            input.actorUserId,
            access.plan_version,
            digest(context),
            JSON.stringify(context),
            JSON.stringify(result),
          ],
        )
      ).rows[0]!;
      return this.auxiliaryReceipt(client, input, command, access.plan_version, {
        ...result,
        recommendation_id: saved.id,
        base_plan_version: access.plan_version,
        expires_at: ISO(saved.expires_at),
      });
    });
  }
  private async validRecommendation(
    client: QueryClient,
    tripId: string,
    recommendationId: unknown,
    planVersion?: number,
  ) {
    const row =
      (
        await client.query<Recommendation>(
          'SELECT * FROM dresscode_recommendations WHERE id=$1 AND trip_id=$2',
          [uuid(recommendationId), tripId],
        )
      ).rows[0] ?? fail('RESOURCE_NOT_FOUND', 404);
    if (
      row.invalidated_at ||
      new Date(row.expires_at).getTime() <= Date.now() ||
      (planVersion !== undefined && row.base_plan_version !== planVersion)
    )
      return fail('STATE_CONFLICT', 409, { reason: 'RECOMMENDATION_EXPIRED' });
    return row;
  }

  private async saveProposal(
    client: QueryClient,
    input: DresscodeInput,
    access: AccessRow,
    imageKey?: string,
  ) {
    keys(input.payload, PROPOSAL_FIELDS);
    const updating = input.action === 'UPDATE_PROPOSAL';
    const previous = updating
      ? await this.proposal(client, input.tripId, input.payload.proposal_id)
      : null;
    if (previous && !['DRAFT', 'CONFIRMED'].includes(previous.status))
      return fail('STATE_CONFLICT', 409, { reason: previous.status });
    if (previous && positiveRevision(input.payload.expected_version) !== previous.version)
      return fail('VERSION_CONFLICT', 409, { reason: 'PROPOSAL_VERSION_CONFLICT' });
    if (previous?.status === 'CONFIRMED')
      return fail('STATE_CONFLICT', 409, {
        reason: 'DRESSCODE_SCOPE_OCCUPIED',
        scope_key: previous.scope_key,
        existing_proposal_id: previous.id,
        existing_status: previous.status,
      });
    // Update is a complete draft replacement, so no hidden stale scope/option fields survive.
    const selected = scope(input.payload);
    await this.assertScope(client, selected, access);
    if (!previous || previous.scope_key !== selected.scope_key)
      await assertDresscodeScopeAvailable(client, input.tripId, selected.scope_key, {
        proposalId: previous?.id,
      });
    const title = text(input.payload.title, 100)!;
    const instruction = text(input.payload.instruction, 10000, true);
    const rawOptions = input.payload.options;
    if (!Array.isArray(rawOptions) || rawOptions.length < 1 || rawOptions.length > 10)
      return fail('VALIDATION_FAILED', 400);
    const options = rawOptions.map((raw) => {
      const option = object(raw);
      keys(option, ['label', 'colors', 'instruction']);
      return {
        label: text(option.label, 100)!,
        colors: colors(option.colors),
        instruction: text(option.instruction, 10000, true),
      };
    });
    if (new Set(options.map((option) => option.label.toLowerCase())).size !== options.length)
      return fail('VALIDATION_FAILED', 400);
    let recommendationId: string | null = null;
    if (input.payload.recommendation_id != null) {
      const recommendation = await this.validRecommendation(
        client,
        input.tripId,
        input.payload.recommendation_id,
        access.plan_version,
      );
      if (
        recommendation.context_snapshot.scope_key !== selected.scope_key ||
        recommendation.result.status !== 'READY'
      )
        return fail('VALIDATION_FAILED', 400);
      recommendationId = recommendation.id;
      // Suggestions are edited by a person; the selected IDs must still map to their original HEX.
      const palette = Array.isArray(recommendation.result.colors)
        ? (recommendation.result.colors as Record<string, unknown>[])
        : [];
      for (const option of options)
        for (const color of option.colors)
          if (
            color.id &&
            !palette.some(
              (entry) => entry.id === color.id && String(entry.hex).toUpperCase() === color.hex,
            )
          )
            return fail('VALIDATION_FAILED', 400);
      assertOptionConstraints(
        options,
        constraints(recommendation.context_snapshot.constraints),
        palette,
        instruction,
      );
    }
    const referenceKey =
      imageKey ??
      (input.payload.reference_image_id === null ? null : (previous?.reference_image_key ?? null));
    let saved: Proposal;
    if (previous) {
      saved = (
        await client.query<Proposal>(
          `UPDATE dresscode_proposals p SET scope_type=$3,scope_key=$4,target_id=$5,plan_date=$6::date,session=$7,
         title=$8,instruction=$9,version=version+1,source=$10,recommendation_id=$11,reference_image_key=$12,updated_at=clock_timestamp()
         WHERE p.id=$1 AND p.trip_id=$2 RETURNING ${PROPOSAL_SQL}`,
          [
            previous.id,
            input.tripId,
            selected.scope_type,
            selected.scope_key,
            selected.target_id,
            selected.plan_date,
            selected.session,
            title,
            instruction,
            recommendationId ? 'DSS' : 'MANUAL',
            recommendationId,
            referenceKey,
          ],
        )
      ).rows[0]!;
      await client.query('DELETE FROM dresscode_options WHERE proposal_id=$1', [previous.id]);
    } else {
      saved = (
        await client.query<Proposal>(
          `INSERT INTO dresscode_proposals AS p(trip_id,scope_type,scope_key,target_id,plan_date,session,title,instruction,created_by,source,recommendation_id,reference_image_key)
         VALUES($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12) RETURNING ${PROPOSAL_SQL}`,
          [
            input.tripId,
            selected.scope_type,
            selected.scope_key,
            selected.target_id,
            selected.plan_date,
            selected.session,
            title,
            instruction,
            input.actorUserId,
            recommendationId ? 'DSS' : 'MANUAL',
            recommendationId,
            referenceKey,
          ],
        )
      ).rows[0]!;
    }
    for (const [position, option] of options.entries())
      await client.query(
        'INSERT INTO dresscode_options(proposal_id,label,colors,instruction,position) VALUES($1,$2,$3::jsonb,$4,$5)',
        [saved.id, option.label, JSON.stringify(option.colors), option.instruction, position],
      );
    await this.audit(client, input, saved.id, updating ? 'PROPOSAL_UPDATED' : 'PROPOSAL_CREATED', {
      scope_key: saved.scope_key,
      version: saved.version,
      replaces_proposal_id: null,
    });
    return {
      ...viewProposal(saved),
      options: await this.options(client, saved.id),
      proposal_id: saved.id,
    };
  }
  private async deleteProposal(client: QueryClient, input: DresscodeInput) {
    keys(input.payload, ['proposal_id', 'expected_plan_version']);
    const proposal = await this.proposal(client, input.tripId, input.payload.proposal_id);
    if (proposal.status === 'CANCELLED')
      return fail('STATE_CONFLICT', 409, { reason: 'PROPOSAL_CANCELLED' });
    if (proposal.version >= MAX_INT32) return fail('STATE_CONFLICT', 409);
    const polls = (
      await client.query<{ id: string }>(
        `UPDATE dresscode_polls SET status='CANCELLED',closed_at=clock_timestamp()
         WHERE proposal_id=$1 AND trip_id=$2 AND status='OPEN' RETURNING id`,
        [proposal.id, input.tripId],
      )
    ).rows;
    const decisions = (
      await client.query<Decision>(
        `UPDATE dresscode_decisions SET active=false,ended_at=clock_timestamp()
         WHERE proposal_id=$1 AND trip_id=$2 AND active RETURNING *`,
        [proposal.id, input.tripId],
      )
    ).rows;
    const changes: PlanChange[] = [];
    for (const decision of decisions) {
      if (decision.legacy_dress_code_id) {
        await client.query('DELETE FROM dress_codes WHERE id=$1 AND trip_id=$2', [
          decision.legacy_dress_code_id,
          input.tripId,
        ]);
        changes.push({ type: 'DRESS_CODE', id: decision.legacy_dress_code_id, action: 'DELETE' });
      } else changes.push({ type: 'DRESS_CODE', id: decision.id, action: 'DELETE' });
    }
    await client.query(
      `UPDATE dresscode_proposals SET status='CANCELLED',version=version+1,updated_at=clock_timestamp()
       WHERE id=$1`,
      [proposal.id],
    );
    await this.audit(client, input, proposal.id, 'PROPOSAL_DELETED', {
      scope_key: proposal.scope_key,
      version: proposal.version + 1,
      cancelled_poll_ids: polls.map((poll) => poll.id),
      ended_decision_ids: decisions.map((decision) => decision.id),
    });
    return {
      proposal_id: proposal.id,
      deleted: true,
      plan_changes: changes.length
        ? changes
        : [{ type: 'DRESS_CODE', id: proposal.id, action: 'DELETE' }],
    };
  }
  private async addOption(client: QueryClient, input: DresscodeInput, access: AccessRow) {
    keys(input.payload, ['proposal_id', 'label', 'colors', 'instruction', 'expected_plan_version']);
    const proposal = await this.proposal(client, input.tripId, input.payload.proposal_id);
    if (proposal.status === 'DRAFT') {
      if (!isPlanEditor(access.role, access.plan_edit_policy, access.selected_editor))
        return fail('PERMISSION_DENIED', 403);
    } else if (proposal.status === 'VOTING') {
      const poll = (
        await client.query<Poll>(
          'SELECT * FROM dresscode_polls WHERE proposal_id=$1 AND trip_id=$2 FOR UPDATE',
          [proposal.id, input.tripId],
        )
      ).rows[0];
      if (!poll || poll.status !== 'OPEN' || new Date(poll.closes_at).getTime() <= Date.now())
        return fail('STATE_CONFLICT', 409, { reason: 'POLL_CLOSED' });
      if (
        !(
          await client.query(
            'SELECT member_id FROM dresscode_poll_electorate WHERE poll_id=$1 AND member_id=$2',
            [poll.id, access.membership_id],
          )
        ).rows.length
      )
        return fail('PERMISSION_DENIED', 403);
    } else return fail('STATE_CONFLICT', 409, { reason: proposal.status });
    const option = {
      label: text(input.payload.label, 100)!,
      colors: colors(input.payload.colors),
      instruction: text(input.payload.instruction, 10000, true),
    };
    const existing = (
      await client.query<ProposalOption & { position: number }>(
        'SELECT id,label,colors,instruction,position FROM dresscode_options WHERE proposal_id=$1 ORDER BY position,id',
        [proposal.id],
      )
    ).rows;
    const position = Math.max(-1, ...existing.map((value) => value.position)) + 1;
    if (existing.length >= 10 || position > 9)
      return fail('VALIDATION_FAILED', 400, { reason: 'OPTION_LIMIT_REACHED' });
    if (existing.some((value) => value.label.toLowerCase() === option.label.toLowerCase()))
      return fail('VALIDATION_FAILED', 400, { reason: 'DUPLICATE_OPTION_LABEL' });
    if (proposal.version >= MAX_INT32) return fail('STATE_CONFLICT', 409);
    if (proposal.recommendation_id) {
      // The original recommendation is a saved constraint snapshot, even after its TTL expires.
      const recommendation =
        (
          await client.query<Recommendation>(
            'SELECT * FROM dresscode_recommendations WHERE id=$1 AND trip_id=$2',
            [proposal.recommendation_id, input.tripId],
          )
        ).rows[0] ?? fail('STATE_CONFLICT', 409);
      const palette = Array.isArray(recommendation.result.colors)
        ? (recommendation.result.colors as Record<string, unknown>[])
        : [];
      for (const color of option.colors)
        if (
          color.id &&
          !palette.some(
            (entry) => entry.id === color.id && String(entry.hex).toUpperCase() === color.hex,
          )
        )
          return fail('VALIDATION_FAILED', 400);
      assertOptionConstraints(
        [option],
        constraints(recommendation.context_snapshot.constraints),
        palette,
        proposal.instruction,
      );
    }
    const saved = (
      await client.query<ProposalOption>(
        `INSERT INTO dresscode_options(proposal_id,label,colors,instruction,position)
         VALUES($1,$2,$3::jsonb,$4,$5) RETURNING id,label,colors,instruction`,
        [proposal.id, option.label, JSON.stringify(option.colors), option.instruction, position],
      )
    ).rows[0]!;
    await client.query(
      'UPDATE dresscode_proposals SET version=version+1,updated_at=clock_timestamp() WHERE id=$1',
      [proposal.id],
    );
    await this.audit(client, input, proposal.id, 'OPTION_ADDED', {
      option_id: saved.id,
      scope_key: proposal.scope_key,
      version: proposal.version + 1,
    });
    return { proposal_id: proposal.id, option_id: saved.id, option: saved };
  }
  private async openPoll(client: QueryClient, input: DresscodeInput) {
    keys(input.payload, ['proposal_id', 'closes_at', 'expected_plan_version']);
    const proposal = await this.proposal(client, input.tripId, input.payload.proposal_id);
    if (proposal.status !== 'DRAFT')
      return fail('STATE_CONFLICT', 409, { reason: proposal.status });
    await assertDresscodeScopeAvailable(client, input.tripId, proposal.scope_key, {
      proposalId: proposal.id,
    });
    const options = await this.options(client, proposal.id);
    if (options.length < 2) return fail('VALIDATION_FAILED', 400);
    const closesAt = futureDeadline(input.payload.closes_at);
    const poll = (
      await client.query<Poll>(
        'INSERT INTO dresscode_polls(trip_id,proposal_id,closes_at,opened_by) VALUES($1,$2,$3,$4) RETURNING *',
        [input.tripId, proposal.id, closesAt, input.actorUserId],
      )
    ).rows[0]!;
    const electorate = await client.query(
      'INSERT INTO dresscode_poll_electorate(poll_id,trip_id,member_id) SELECT $1,$2,id FROM trip_members WHERE trip_id=$2 AND left_at IS NULL RETURNING member_id',
      [poll.id, input.tripId],
    );
    await client.query(
      "UPDATE dresscode_proposals SET status='VOTING',version=version+1,updated_at=clock_timestamp() WHERE id=$1",
      [proposal.id],
    );
    await this.audit(client, input, proposal.id, 'POLL_OPENED', {
      poll_id: poll.id,
      electorate_size: electorate.rows.length,
      closes_at: closesAt,
    });
    return { ...poll, proposal_id: proposal.id, electorate_size: electorate.rows.length };
  }
  private async vote(client: QueryClient, input: DresscodeInput, access: AccessRow) {
    keys(input.payload, ['poll_id', 'option_id']);
    const poll =
      (
        await client.query<Poll>(
          'SELECT * FROM dresscode_polls WHERE id=$1 AND trip_id=$2 FOR UPDATE',
          [uuid(input.payload.poll_id), input.tripId],
        )
      ).rows[0] ?? fail('RESOURCE_NOT_FOUND', 404);
    if (poll.status !== 'OPEN' || new Date(poll.closes_at).getTime() <= Date.now())
      return fail('STATE_CONFLICT', 409, { reason: 'POLL_CLOSED' });
    if (
      !(
        await client.query(
          'SELECT member_id FROM dresscode_poll_electorate WHERE poll_id=$1 AND member_id=$2',
          [poll.id, access.membership_id],
        )
      ).rows.length
    )
      return fail('PERMISSION_DENIED', 403);
    const optionId = uuid(input.payload.option_id);
    if (!(await this.options(client, poll.proposal_id)).some((option) => option.id === optionId))
      return fail('VALIDATION_FAILED', 400);
    await client.query(
      `INSERT INTO dresscode_votes(poll_id,proposal_id,member_id,option_id) VALUES($1,$2,$3,$4)
       ON CONFLICT(poll_id,member_id) DO UPDATE SET option_id=excluded.option_id,updated_at=clock_timestamp()`,
      [poll.id, poll.proposal_id, access.membership_id, optionId],
    );
    return {
      poll_id: poll.id,
      proposal_id: poll.proposal_id,
      my_option_id: optionId,
      tally: await this.pollTally(client, poll),
    };
  }
  private async closePoll(client: QueryClient, input: DresscodeInput) {
    keys(input.payload, ['poll_id', 'expected_plan_version']);
    const poll =
      (
        await client.query<Poll>(
          'SELECT * FROM dresscode_polls WHERE id=$1 AND trip_id=$2 FOR UPDATE',
          [uuid(input.payload.poll_id), input.tripId],
        )
      ).rows[0] ?? fail('RESOURCE_NOT_FOUND', 404);
    if (poll.status === 'CANCELLED')
      return fail('STATE_CONFLICT', 409, { reason: 'POLL_CANCELLED' });
    return {
      ...(await this.finishPoll(client, input, poll, 'EDITOR_CLOSED')),
      proposal_id: poll.proposal_id,
    };
  }
  private async decide(client: QueryClient, input: DresscodeInput, access: AccessRow) {
    keys(input.payload, [
      'proposal_id',
      'option_id',
      'expected_plan_version',
      'expected_scope_version',
    ]);
    const proposal = await this.proposal(client, input.tripId, input.payload.proposal_id);
    if (!['DRAFT', 'CLOSED'].includes(proposal.status))
      return fail('STATE_CONFLICT', 409, { reason: proposal.status });
    await this.assertScope(client, proposal, access);
    await assertDresscodeScopeAvailable(client, input.tripId, proposal.scope_key, {
      proposalId: proposal.id,
    });
    const optionId = uuid(input.payload.option_id);
    const option = (await this.options(client, proposal.id)).find(
      (option) => option.id === optionId,
    );
    if (!option) return fail('VALIDATION_FAILED', 400);
    if (proposal.recommendation_id) {
      const recommendation = (
        await client.query<Recommendation>(
          'SELECT * FROM dresscode_recommendations WHERE id=$1 AND trip_id=$2',
          [proposal.recommendation_id, input.tripId],
        )
      ).rows[0]!;
      assertOptionConstraints(
        [option],
        constraints(recommendation.context_snapshot.constraints),
        Array.isArray(recommendation.result.colors)
          ? (recommendation.result.colors as Record<string, unknown>[])
          : [],
        proposal.instruction,
      );
    }
    const poll = (
      await client.query<Poll>('SELECT * FROM dresscode_polls WHERE proposal_id=$1', [proposal.id])
    ).rows[0];
    if (poll) {
      if (poll.status !== 'CLOSED')
        return fail('STATE_CONFLICT', 409, { reason: 'POLL_NOT_CLOSED' });
      // Explicit editor confirmation resolves a tie, but an empty poll cannot silently create an official choice.
      if (!poll.tally?.total_votes) return fail('STATE_CONFLICT', 409, { reason: 'NO_VOTES' });
    }
    const prior = (
      await client.query<Decision>(
        'SELECT * FROM dresscode_decisions WHERE trip_id=$1 AND scope_key=$2 ORDER BY scope_version DESC LIMIT 1 FOR UPDATE',
        [input.tripId, proposal.scope_key],
      )
    ).rows[0];
    const expected = input.payload.expected_scope_version;
    if (!Number.isInteger(expected) || Number(expected) < 0 || Number(expected) > MAX_INT32)
      return fail('VALIDATION_FAILED', 400);
    if (Number(expected) !== (prior?.scope_version ?? 0))
      return fail('VERSION_CONFLICT', 409, {
        reason: 'SCOPE_VERSION_CONFLICT',
        plan_version: access.plan_version,
      });
    if ((prior?.scope_version ?? 0) >= MAX_INT32) return fail('STATE_CONFLICT', 409);
    if (prior?.active) {
      return fail('STATE_CONFLICT', 409, {
        reason: 'DRESSCODE_SCOPE_OCCUPIED',
        scope_key: proposal.scope_key,
        existing_proposal_id: prior.proposal_id,
        existing_status: 'CONFIRMED',
        ...(prior.legacy_dress_code_id
          ? { existing_dress_code_id: prior.legacy_dress_code_id }
          : {}),
      });
    }
    const changes: PlanChange[] = [];
    let legacyId: string | null = null;
    if (proposal.scope_type !== 'SESSION') {
      const description = [
        proposal.instruction,
        option.instruction,
        option.colors.map((color) => `${color.name_vi} ${color.hex}`).join(', '),
      ]
        .filter(Boolean)
        .join('\n');
      legacyId = (
        await client.query<{ id: string }>(
          `INSERT INTO dress_codes(trip_id,scope_type,plan_date,activity_id,label,description,source,created_by_user_id,reference_image_key)
         VALUES($1,$2,$3::date,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [
            input.tripId,
            proposal.scope_type,
            proposal.plan_date,
            proposal.scope_type === 'ACTIVITY' ? proposal.target_id : null,
            proposal.title,
            description,
            proposal.source,
            input.actorUserId,
            proposal.reference_image_key,
          ],
        )
      ).rows[0]!.id;
      changes.push({ type: 'DRESS_CODE', id: legacyId, action: 'UPSERT' });
    }
    const decision = (
      await client.query<Decision>(
        `INSERT INTO dresscode_decisions(trip_id,proposal_id,option_id,scope_key,scope_version,superseded_id,legacy_dress_code_id,decided_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [
          input.tripId,
          proposal.id,
          optionId,
          proposal.scope_key,
          (prior?.scope_version ?? 0) + 1,
          prior?.id ?? null,
          legacyId,
          input.actorUserId,
        ],
      )
    ).rows[0]!;
    if (!changes.length) changes.push({ type: 'DRESS_CODE', id: decision.id, action: 'UPSERT' });
    await client.query(
      "UPDATE dresscode_proposals SET status='CONFIRMED',version=version+1,updated_at=clock_timestamp() WHERE id=$1",
      [proposal.id],
    );
    await this.audit(client, input, proposal.id, 'DECISION_CONFIRMED', {
      decision_id: decision.id,
      superseded_id: prior?.id ?? null,
      option_id: optionId,
      scope_key: proposal.scope_key,
      scope_version: decision.scope_version,
    });
    return { ...decision, proposal_id: proposal.id, option, plan_changes: changes };
  }

  private participant(actorUserId: string) {
    const secret =
      this.config.get<string>('DRESSCODE_FEEDBACK_SECRET') ||
      this.config.get<string>('TRIP_TRAVEL_SECRET') ||
      '';
    if (secret.length < 32) return fail('SERVICE_UNAVAILABLE', 503);
    return createHmac('sha256', secret).update(`dresscode-feedback:${actorUserId}`).digest('hex');
  }
  private async challenge(input: DresscodeInput) {
    keys(input.payload, ['recommendation_id']);
    const command = this.auxiliaryCommand(input);
    return this.database.withTransaction(async (client) => {
      await lockOperation(client, command.operationId);
      const access = await this.access(client, input, true);
      const replay = await this.auxiliaryReplay(client, input, command);
      if (replay) return replay;
      if (access.archived_at !== null) return fail('STATE_CONFLICT', 409);
      const recommendation = await this.validRecommendation(
        client,
        input.tripId,
        input.payload.recommendation_id,
        access.plan_version,
      );
      const ranking = recommendation.result.ranking;
      if (!Array.isArray(ranking) || ranking.length < 2 || recommendation.result.status !== 'READY')
        return fail('STATE_CONFLICT', 409, { reason: 'NO_COMPARISON' });
      const participant = this.participant(input.actorUserId);
      const prior = (
        await client.query<{
          id: string;
          color_a: string;
          color_b: string;
          display_order: string[];
          expires_at: Date | string;
        }>(
          'SELECT id,color_a,color_b,display_order,expires_at FROM dresscode_pairwise_challenges WHERE recommendation_id=$1 AND participant_hash=$2',
          [recommendation.id, participant],
        )
      ).rows[0];
      const candidates = ranking.slice(0, Math.min(5, ranking.length)).map(object);
      const selected = [...candidates];
      const a = selected.splice(randomInt(selected.length), 1)[0]!;
      const b = selected[randomInt(selected.length)]!;
      const order = randomInt(2) ? [String(a.id), String(b.id)] : [String(b.id), String(a.id)];
      const row =
        prior ??
        (
          await client.query<{
            id: string;
            color_a: string;
            color_b: string;
            display_order: string[];
            expires_at: Date | string;
          }>(
            `INSERT INTO dresscode_pairwise_challenges(trip_id,recommendation_id,participant_hash,color_a,color_b,display_order)
         VALUES($1,$2,$3,$4,$5,$6::jsonb) RETURNING id,color_a,color_b,display_order,expires_at`,
            [
              input.tripId,
              recommendation.id,
              participant,
              String(a.id),
              String(b.id),
              JSON.stringify(order),
            ],
          )
        ).rows[0]!;
      return this.auxiliaryReceipt(client, input, command, access.plan_version, {
        challenge_id: row.id,
        expires_at: ISO(row.expires_at),
        context: Object.fromEntries(
          Object.entries(recommendation.context_snapshot).filter(
            ([key]) => key !== 'model_version',
          ),
        ),
        choices: row.display_order.map((id) => {
          const color =
            candidates.find((color) => color.id === id) ??
            object((ranking as unknown[]).find((raw) => object(raw).id === id));
          return { id: color.id, name_vi: color.name_vi, hex: color.hex };
        }),
      });
    });
  }
  private async feedback(input: DresscodeInput) {
    keys(input.payload, ['challenge_id', 'chosen_color_id']);
    const command = this.auxiliaryCommand(input);
    const challengeId = uuid(input.payload.challenge_id);
    const chosen = text(input.payload.chosen_color_id, 80)!;
    return this.database.withTransaction(async (client) => {
      await lockOperation(client, command.operationId);
      const access = await this.access(client, input, true);
      const replay = await this.auxiliaryReplay(client, input, command);
      if (replay) return replay;
      if (access.archived_at !== null) return fail('STATE_CONFLICT', 409);
      const participant = this.participant(input.actorUserId);
      const challenge =
        (
          await client.query<{
            id: string;
            recommendation_id: string;
            color_a: string;
            color_b: string;
            display_order: string[];
            expires_at: Date | string;
          }>(
            'SELECT * FROM dresscode_pairwise_challenges WHERE id=$1 AND trip_id=$2 AND participant_hash=$3 FOR UPDATE',
            [challengeId, input.tripId, participant],
          )
        ).rows[0] ?? fail('RESOURCE_NOT_FOUND', 404);
      if (![challenge.color_a, challenge.color_b].includes(chosen))
        return fail('VALIDATION_FAILED', 400);
      const prior = (
        await client.query<{ id: string; chosen_color_id: string }>(
          'SELECT id,chosen_color_id FROM dresscode_pairwise_feedback WHERE challenge_id=$1',
          [challengeId],
        )
      ).rows[0];
      if (prior) {
        if (prior.chosen_color_id !== chosen)
          return fail('STATE_CONFLICT', 409, { reason: 'FEEDBACK_ALREADY_SUBMITTED' });
        return this.auxiliaryReceipt(client, input, command, access.plan_version, {
          feedback_id: prior.id,
          accepted: true,
        });
      }
      if (new Date(challenge.expires_at).getTime() <= Date.now())
        return fail('STATE_CONFLICT', 409, { reason: 'CHALLENGE_EXPIRED' });
      const recommendation = await this.validRecommendation(
        client,
        input.tripId,
        challenge.recommendation_id,
        access.plan_version,
      );
      const result = recommendation.result;
      const ranking = Array.isArray(result.ranking)
        ? (result.ranking as Record<string, unknown>[])
        : [];
      const a = ranking.find((color) => color.id === challenge.color_a);
      const b = ranking.find((color) => color.id === challenge.color_b);
      if (!a || !b) return fail('STATE_CONFLICT', 409);
      const tripGroup = createHmac(
        'sha256',
        this.config.get<string>('DRESSCODE_FEEDBACK_SECRET') ||
          this.config.get<string>('TRIP_TRAVEL_SECRET')!,
      )
        .update(input.tripId)
        .digest('hex');
      const snapshot = researchSnapshot(recommendation.context_snapshot, result, a, b, tripGroup);
      const saved = (
        await client.query<{ id: string }>(
          `INSERT INTO dresscode_pairwise_feedback(challenge_id,trip_id,participant_hash,context_snapshot,model_version,color_a,color_b,chosen_color_id,display_order)
         VALUES($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9::jsonb) RETURNING id`,
          [
            challengeId,
            input.tripId,
            participant,
            JSON.stringify(snapshot),
            String(result.model_version ?? 'ahp-v1'),
            challenge.color_a,
            challenge.color_b,
            chosen,
            JSON.stringify(challenge.display_order),
          ],
        )
      ).rows[0]!;
      return this.auxiliaryReceipt(client, input, command, access.plan_version, {
        feedback_id: saved.id,
        accepted: true,
      });
    });
  }
}
