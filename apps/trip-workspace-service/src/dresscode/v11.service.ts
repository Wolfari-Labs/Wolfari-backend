import type { DatabaseProvider } from '@wolfari/database';
import { randomUUID } from 'node:crypto';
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
import type { TravelClient } from '../planning/travel.client';
import type { DresscodeInput } from './dresscode.service';
import { futureDeadline, keys, object, text } from './domain';
import { outfitCatalogView, type OutfitActivityContext } from './outfit-catalog';
import { DRESSCODE_V13_PLACE_TYPE_LABELS_VI as PLACE_TYPE_LABELS_VI } from './dresscode-v13-policy';
import { recommendOutfits } from './dresscode-v13-recommendation';
import { enrichV13OutfitContext } from './dresscode-v13-weather';
import { fillMissingOutfitContext } from './outfit-preview';
import {
  assertAtomicReadiness,
  assertCanFinishRound,
  assertOwner,
  assertWinningOption,
  assertPollRule,
  assertOptionImagePolicy,
  assertOptionCombinations,
  assertCombinationAnswers,
  combinationKey,
  atomicReadiness,
  normalizeAttribute,
  normalizeAttributes,
  normalizeBallotAnswers,
  normalizeOption,
  normalizeQuestions,
  normalizeSelection,
  type Attribute,
  type ScopeSelection,
  type TypedQuestion,
  type TypedOption,
} from './v11-domain';
import {
  coversActivity,
  effectiveSession,
  resolveEffectiveDresscode,
  type ConfirmedScope,
  type EffectiveActivity,
} from './effective-dresscode';
import {
  coveredIds,
  effectiveMap,
  eligibleAt,
  loadV11State,
  proposalQuestions,
  roundView,
  scopesOf,
  stamp,
  type FrozenResult,
  type TypedProposal,
  type TypedRound,
  type TypedStoredOption,
  type V11State,
} from './v11-read-model';
import { assertTypedDresscodeScopeAvailable } from './v11-scope-occupancy';
import { replacementVote } from './v11-replacement-vote';

const SCOPE = ['scope_type', 'target_id', 'plan_date', 'session', 'selection_mode', 'activity_ids'];
const PROPOSAL = [
  ...SCOPE,
  'title',
  'instruction',
  'required_attributes',
  'questions',
  'expected_plan_version',
  'expected_version',
  'proposal_id',
  'base_decision_id',
];
const READ_ACTIONS = new Set(['LIST', 'PREVIEW', 'OUTFIT_LIBRARY']);
const MEMBER_ACTIONS = new Set(['VOTE', 'ADD_OPTION', 'ADD_COMBINATION', 'REPORT_MEDIA']);
const ACTIONS = new Set([
  ...READ_ACTIONS,
  ...MEMBER_ACTIONS,
  'CREATE_PROPOSAL',
  'UPDATE_PROPOSAL',
  'DELETE_PROPOSAL',
  'CANCEL_PROPOSAL',
  'OPEN_POLL',
  'CLOSE_POLL',
  'CANCEL_POLL',
  'DECIDE',
  'SET_SESSION',
  'HIDE_MEDIA',
]);
type CommandResult = {
  value: Record<string, unknown>;
  effective: boolean;
  notify: boolean;
  changes?: PlanChange[];
};
const command = (
  value: Record<string, unknown>,
  effective = false,
  notify = false,
  changes?: PlanChange[],
): CommandResult => ({ value, effective, notify, changes });

/** Typed workflow. All writes share the existing operation → Trip lock and receipt boundary. */
export class DresscodeV11Service {
  constructor(
    private readonly database: DatabaseProvider,
    private readonly travel?: Pick<TravelClient, 'rankDresscode'>,
  ) {}

  async execute(input: DresscodeInput, deadlineRetry = false): Promise<Record<string, unknown>> {
    if (!ACTIONS.has(input.action)) return fail('VALIDATION_FAILED', 400);
    const payload = { ...input.payload };
    delete payload.schema_version;
    input = { ...input, payload };
    if (input.action === 'OUTFIT_LIBRARY') return this.outfitLibrary(input);
    if (READ_ACTIONS.has(input.action)) {
      return this.database.withTransaction(async (client) => {
        if (input.action !== 'LIST')
          await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const access = await this.access(client, input, input.action === 'LIST');
        let state = await loadV11State(client, input.tripId);
        if (input.action === 'LIST') {
          await this.closeExpired(client, input, state);
          state = await loadV11State(client, input.tripId);
          return this.view(client, input, access, state);
        }
        return this.preview(input, access, state);
      });
    }
    const operationId = uuid(input.operationId);
    const operationType = `DRESSCODE_V11_${input.action}`;
    const requestHash = digest({
      operationType,
      actor: input.actorUserId,
      tripId: input.tripId,
      payload,
    });
    try {
      return await this.database.withTransaction(async (client) => {
        await lockOperation(client, operationId);
        const access = await this.access(client, input, true);
        if (
          !MEMBER_ACTIONS.has(input.action) &&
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
        if (access.archived_at !== null) return fail('STATE_CONFLICT', 409);
        if (
          input.action !== 'VOTE' &&
          positiveRevision(payload.expected_plan_version) !== access.plan_version
        )
          return fail('VERSION_CONFLICT', 409, { plan_version: access.plan_version });
        let state = await loadV11State(client, input.tripId);
        await this.closeExpired(client, input, state);
        state = await loadV11State(client, input.tripId);
        const result = await this.write(client, input, access, state);
        let version = access.plan_version,
          exportRevision = access.export_revision;
        if (result.effective || result.notify) {
          if (version >= MAX_INT32 || exportRevision >= MAX_INT32)
            return fail('STATE_CONFLICT', 409);
          const row = (
            await client.query<{ plan_version: number; export_revision: number }>(
              'UPDATE trips SET plan_version=plan_version+1,export_revision=export_revision+$2,updated_at=clock_timestamp() WHERE id=$1 RETURNING plan_version,export_revision',
              [input.tripId, result.effective ? 1 : 0],
            )
          ).rows[0]!;
          version = row.plan_version;
          exportRevision = row.export_revision;
          await insertPlanUpdated(client, {
            ...input,
            operationId,
            planVersion: version,
            changes: result.changes ?? [
              {
                type: 'DRESS_CODE',
                id: String(result.value.id ?? result.value.proposal_id ?? input.tripId),
                action: 'UPSERT',
              },
            ],
          });
        }
        await client.query(
          `INSERT INTO trip_audit_logs(trip_id,actor_user_id,action,entity_type,entity_id,from_version,to_version,details,correlation_id)
          VALUES($1,$2,$3,'DRESS_CODE',$4,$5,$6,$7::jsonb,$8)`,
          [
            input.tripId,
            input.actorUserId,
            operationType,
            result.value.proposal_id ?? result.value.id ?? input.tripId,
            access.plan_version,
            version,
            JSON.stringify({ ...result.value, schema_version: 2 }),
            input.correlationId,
          ],
        );
        const outcome = {
          ...result.value,
          schema_version: 2,
          trip_id: input.tripId,
          plan_version: version,
          export_revision: exportRevision,
        };
        await insertReceipt(client, {
          ...input,
          operationId,
          operationType,
          requestHash,
          contextRevision: version,
          outcome,
          commandPayload: payload,
        });
        return outcome;
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      // The logical early-close instant can cross the deadline before the SQL
      // guard runs. The rolled-back operation is safe to retry once at deadline.
      if (
        !deadlineRetry &&
        code === '23514' &&
        (error as Error).message === 'Expired round cutoff must equal its published deadline'
      )
        return this.execute(input, true);
      if (code === '23505') return fail('STATE_CONFLICT', 409, { reason: 'REPLACEMENT_PENDING' });
      if (code === '23514' || code === '23503')
        return fail('STATE_CONFLICT', 409, { reason: 'DRESSCODE_CONSTRAINT' });
      throw error;
    }
  }

  private async access(client: QueryClient, input: DresscodeInput, lock = false) {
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
  private async now(client: QueryClient) {
    return stamp(
      (await client.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0]!.now,
    );
  }
  private async outfitLibrarySnapshot(
    client: QueryClient,
    input: DresscodeInput,
    access: AccessRow,
    state: V11State,
  ) {
    keys(input.payload, [...SCOPE, 'expected_plan_version', 'per_visit_contexts']);
    if (
      input.payload.expected_plan_version !== undefined &&
      positiveRevision(input.payload.expected_plan_version) !== access.plan_version
    )
      return fail('VERSION_CONFLICT', 409, { plan_version: access.plan_version });
    const selected = this.scopeFields({ scope_type: 'TRIP', ...input.payload });
    this.assertScope(state, selected, access);
    const ids = coveredIds(state, selected);
    const context = await client.query<OutfitActivityContext>(
      `SELECT a.id,a.activity_type,l.provider,l.provider_place_id,l.metadata,
         l.name,l.address,l.planning_facts,l.latitude,l.longitude,a.starts_at,a.ends_at,a.duration_minutes
       FROM activities a JOIN trips t ON t.id=a.trip_id
       LEFT JOIN selected_locations l
         ON l.trip_id=a.trip_id AND l.id=a.selected_location_id
       WHERE a.trip_id=$1 AND a.id=ANY($2::uuid[])
       ORDER BY coalesce((a.starts_at AT TIME ZONE t.timezone)::date,a.scheduled_date) NULLS LAST,
         a.position,a.starts_at NULLS LAST,a.id`,
      [input.tripId, ids],
    );
    const occurrences = new Map(state.activities.map((activity) => [activity.id, activity]));
    const savedContext = context.rows.map((activity) => {
      const occurrence = activity.id ? occurrences.get(activity.id) : undefined;
      return {
        ...activity,
        plan_date: occurrence?.plan_date ?? null,
        local_hour: occurrence?.local_hour ?? null,
        visit_time_band: occurrence?.session?.toLowerCase() ?? null,
      };
    });
    const confirmedContext = fillMissingOutfitContext(
      savedContext,
      input.payload.per_visit_contexts,
    );
    for (const [index, activity] of confirmedContext.entries())
      if (!savedContext[index]?.plan_date && activity.plan_date)
        this.assertScope(
          state,
          this.scopeFields({ scope_type: 'DAY', plan_date: activity.plan_date }),
          access,
        );
    return { access, selected, activities: confirmedContext };
  }
  private async outfitLibrary(input: DresscodeInput) {
    const snapshot = await this.database.withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const access = await this.access(client, input);
      if (access.archived_at !== null) return fail('STATE_CONFLICT', 409);
      const state = await loadV11State(client, input.tripId);
      return this.outfitLibrarySnapshot(client, input, access, state);
    });
    // End the snapshot transaction before calling Travel/provider.
    const activities = await enrichV13OutfitContext(
      snapshot.activities,
      snapshot.access.timezone,
      snapshot.selected.scope_type,
      this.travel,
      input.correlationId,
    );
    await this.database.withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const current = await this.access(client, input);
      if (
        current.archived_at !== null ||
        current.plan_version !== snapshot.access.plan_version ||
        current.membership_id !== snapshot.access.membership_id
      )
        return fail('VERSION_CONFLICT', 409, { plan_version: current.plan_version });
    });
    const recommendation = recommendOutfits(activities, snapshot.selected.scope_type);
    return {
      schema_version: 2,
      plan_version: snapshot.access.plan_version,
      scope: snapshot.selected,
      ...recommendation,
      catalog: outfitCatalogView(),
      place_type_labels_vi: PLACE_TYPE_LABELS_VI,
      assets: [],
    };
  }
  private proposal(state: V11State, id: unknown) {
    return (
      state.proposals.find((p) => p.id === uuid(id) && !p.deleted_at) ??
      fail('RESOURCE_NOT_FOUND', 404)
    );
  }
  private round(state: V11State, id: unknown) {
    const round = state.rounds.find((p) => p.id === uuid(id)) ?? fail('RESOURCE_NOT_FOUND', 404);
    this.proposal(state, round.proposal_id);
    return round;
  }
  private scopeFields(payload: Record<string, unknown>) {
    return normalizeSelection(
      Object.fromEntries(
        SCOPE.filter((k) => Object.hasOwn(payload, k)).map((k) => [k, payload[k]]),
      ),
    );
  }
  private enforceOptionImagePolicy(
    attribute: Attribute,
    option: TypedOption,
    saved?: TypedStoredOption,
  ) {
    if (attribute !== 'GARMENT') return;
    const prior =
      saved &&
      normalizeOption(attribute, {
        label: saved.label,
        rule: saved.value,
        image_ids: saved.media_ids,
        description: saved.description,
        outfit_id: saved.outfit_id,
        combination_id: saved.combination_id,
      });
    if (prior?.outfit_id) {
      const preserved =
        prior.rule.mode === 'RECOMMENDED' && option.rule.mode === 'REQUIRED'
          ? { ...prior, rule: { ...prior.rule, mode: option.rule.mode } }
          : prior;
      if (
        digest({ ...preserved, combination_id: null }) !==
        digest({ ...option, combination_id: null })
      )
        return fail('VALIDATION_FAILED', 400, { reason: 'CATALOG_OUTFIT_READ_ONLY' });
      return;
    }
    if (
      prior &&
      digest({ ...prior, combination_id: null }) === digest({ ...option, combination_id: null })
    )
      return;
    assertOptionImagePolicy(attribute, option);
  }
  private questions(raw: unknown, savedOptions: TypedStoredOption[] = []) {
    if (!Array.isArray(raw)) return fail('VALIDATION_FAILED', 400);
    const sourceIds = new Map<Attribute, (string | null)[]>();
    const questions = normalizeQuestions(
      raw.map((entry) => {
        const q = object(entry);
        keys(q, ['attribute', 'options']);
        if (!Array.isArray(q.options)) return fail('VALIDATION_FAILED', 400);
        const attribute = normalizeAttribute(q.attribute);
        const ids: (string | null)[] = [];
        sourceIds.set(attribute, ids);
        return {
          attribute_type: attribute,
          options: q.options.map((entry) => {
            const o = object(entry);
            keys(o, [
              'id',
              'label',
              'value',
              'media_ids',
              'description',
              'outfit_id',
              'combination_id',
            ]);
            const id = o.id == null ? null : uuid(o.id);
            ids.push(id);
            const candidate = {
              label: o.label,
              rule: o.value,
              image_ids: o.media_ids ?? [],
              description: o.description,
              outfit_id: o.outfit_id,
              combination_id: o.combination_id,
            };
            const saved = savedOptions.find(
              (option) => option.id === id && option.attribute === attribute,
            );
            if (saved?.outfit_id) {
              let normalized: TypedOption;
              try {
                normalized = normalizeOption(attribute, candidate);
              } catch {
                return fail('VALIDATION_FAILED', 400, { reason: 'CATALOG_OUTFIT_READ_ONLY' });
              }
              this.enforceOptionImagePolicy(attribute, normalized, saved);
            }
            return candidate;
          }),
        };
      }),
    );
    for (const question of questions)
      for (const [index, option] of question.options.entries()) {
        const id = sourceIds.get(question.attribute_type)?.[index];
        const saved = savedOptions.find(
          (entry) => entry.id === id && entry.attribute === question.attribute_type,
        );
        this.enforceOptionImagePolicy(question.attribute_type, option, saved);
      }
    return questions;
  }
  private assertScope(state: V11State, selected: ScopeSelection, access: AccessRow) {
    if (
      selected.scope_type === 'ACTIVITY' &&
      !state.activities.some((a) => a.id === selected.target_id)
    )
      return fail('VALIDATION_FAILED', 400, { reason: 'ACTIVITY_OUTSIDE_SCOPE' });
    if (
      selected.activity_ids.some(
        (id) =>
          !state.activities.some(
            (a) =>
              a.id === id &&
              coversActivity(a, { ...selected, selection_mode: 'ALL', activity_ids: [] }),
          ),
      )
    )
      return fail('VALIDATION_FAILED', 400, { reason: 'ACTIVITY_OUTSIDE_SCOPE' });
    if (selected.plan_date) {
      const date = selected.plan_date;
      const start = new Intl.DateTimeFormat('en-CA', {
        timeZone: access.timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(access.start_at));
      const end = new Intl.DateTimeFormat('en-CA', {
        timeZone: access.timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(access.end_at));
      if (date < start || date > end) return fail('VALIDATION_FAILED', 400);
    }
    if (coveredIds(state, selected).length > 200)
      return fail('VALIDATION_FAILED', 400, { reason: 'ACTIVITY_LIMIT_EXCEEDED' });
  }
  private fingerprint(state: V11State, selected: ScopeSelection, attributes: Attribute[]) {
    const ids = coveredIds(state, selected);
    const points = this.scopePoints(state, selected);
    const scopes = scopesOf(state);
    const stableSource = (
      source: { scope_type: string; scope_key: string; provenance: unknown } | null,
    ) =>
      source
        ? {
            scope_type: source.scope_type,
            scope_key: source.scope_key,
            provenance: source.provenance,
          }
        : null;
    // Preserve attribute independence: unrelated inherited fields do not invalidate a ballot.
    return digest({
      scope_key: selected.scope_key,
      ids,
      values: points.map((point) =>
        attributes.map((a) => {
          const value = resolveEffectiveDresscode(point, scopes)[
            a === 'COLOR' ? 'color' : 'garment'
          ];
          return {
            mode: value.mode,
            rule: value.rule,
            source: stableSource(value.source),
            inheritance_path: value.inheritance_path.map(stableSource),
          };
        }),
      ),
      official: state.decisions
        .filter((d) => d.active && d.scope_key === selected.scope_key)
        .map((d) => d.id),
      legacy: state.legacy_decisions
        .filter((d) => points.some((point) => coversActivity(point, d)))
        .map((d) => d.id),
    });
  }
  private scopePoints(state: V11State, selected: ScopeSelection): EffectiveActivity[] {
    const points: EffectiveActivity[] = state.activities.filter((a) => coversActivity(a, selected));
    // ALL also covers future occurrences. Check each possible session even when a
    // day/buổi has no activities, so an empty child cannot bypass an ancestor vote.
    if (selected.selection_mode === 'ALL' && ['DAY', 'SESSION'].includes(selected.scope_type)) {
      const sessions =
        selected.scope_type === 'SESSION'
          ? [selected.session]
          : ([null, 'MORNING', 'AFTERNOON', 'EVENING'] as const);
      for (const session of sessions)
        points.push({
          id: `future:${selected.scope_key}:${session ?? 'NONE'}`,
          plan_date: selected.plan_date,
          local_hour: null,
          session,
        });
    }
    return points.sort((a, b) => a.id.localeCompare(b.id));
  }
  private assertReplacementSelection(
    state: V11State,
    selected: ScopeSelection,
    required: Attribute[],
  ) {
    const own = state.decisions.find((d) => d.active && d.scope_key === selected.scope_key);
    if (!own) return;
    const selection = (scope: ScopeSelection) => ({
      mode: scope.selection_mode,
      ids: [...scope.activity_ids].sort(),
    });
    if (digest(selection(own.snapshot)) === digest(selection(selected))) return;
    const missing = (Object.keys(own.attributes) as Attribute[]).filter(
      (attribute) => !required.includes(attribute),
    );
    if (missing.length)
      return fail('STATE_CONFLICT', 409, {
        reason: 'SCOPE_CHANGE_REQUIRES_ATTRIBUTES',
        missing_attributes: missing,
      });
  }
  private protection(
    state: V11State,
    selected: ScopeSelection,
    attributes: Attribute[],
    rules: Partial<Record<Attribute, TypedStoredOption['value']>> = {},
  ) {
    const beforeScopes = scopesOf(state);
    const own = state.decisions.find((d) => d.active && d.scope_key === selected.scope_key);
    // Replacing an official dresscode is a group proposal, including when its
    // original rules were confirmed directly. Only a new scope can skip voting.
    if (own) return [...attributes];
    const candidate: ConfirmedScope['attributes'] = {};
    for (const attribute of attributes)
      candidate[attribute] = {
        rule: rules[attribute] ?? { mode: 'FREE' },
        provenance: { origin: 'DIRECT' },
      } as never;
    const afterScopes = [
      ...beforeScopes.filter((s) => s.scope_key !== selected.scope_key),
      { ...selected, decision_id: 'preview', status: 'CONFIRMED', attributes: candidate },
    ];
    return attributes.filter((attribute) => {
      const key = attribute === 'COLOR' ? 'color' : 'garment';
      // Separate scopes can override inherited rules without replacing the voted decision.
      return this.scopePoints(state, selected).some((point) => {
        const before = resolveEffectiveDresscode(point, beforeScopes)[key];
        const after = resolveEffectiveDresscode(point, afterScopes)[key];
        return (
          (before.source?.scope_key === selected.scope_key &&
            before.source.provenance.origin === 'POLL' &&
            digest({ rule: before.rule, scope: before.source.scope_key }) !==
              digest({ rule: after.rule, scope: after.source?.scope_key })) ||
          state.legacy_decisions.some(
            (d) =>
              d.scope_key === selected.scope_key && d.poll_id !== null && coversActivity(point, d),
          )
        );
      });
    });
  }
  private preview(input: DresscodeInput, access: AccessRow, state: V11State) {
    keys(input.payload, PROPOSAL);
    const selected = this.scopeFields(input.payload);
    this.assertScope(state, selected, access);
    const required = normalizeAttributes(input.payload.required_attributes);
    this.assertReplacementSelection(state, selected, required);
    const questions = this.questions(input.payload.questions, state.options);
    if (digest(questions.map((q) => q.attribute_type)) !== digest(required))
      return fail('VALIDATION_FAILED', 400);
    const own = state.decisions.find((d) => d.active && d.scope_key === selected.scope_key);
    const attributes: ConfirmedScope['attributes'] = { ...own?.attributes };
    for (const q of questions)
      attributes[q.attribute_type] = {
        rule: q.options[0]!.rule,
        provenance: { origin: 'DIRECT' },
      } as never;
    const hypothetical: ConfirmedScope = { ...selected, decision_id: 'preview', attributes };
    return {
      schema_version: 2,
      plan_version: access.plan_version,
      before_by_activity: effectiveMap(state),
      after_by_activity: effectiveMap(state, [
        ...scopesOf(state).filter((s) => s.scope_key !== selected.scope_key),
        hypothetical,
      ]),
      affected_activity_ids: coveredIds(state, selected),
      requires_revote_attributes: this.protection(
        state,
        selected,
        required,
        Object.fromEntries(questions.map((q) => [q.attribute_type, q.options[0]!.rule])),
      ),
      warnings: [],
    };
  }
  private async view(
    client: QueryClient,
    input: DresscodeInput,
    access: AccessRow,
    state: V11State,
  ) {
    keys(input.payload, []);
    const now = await this.now(client);
    const canEdit =
      access.archived_at === null &&
      isPlanEditor(access.role, access.plan_edit_policy, access.selected_editor);
    return {
      schema_version: 2,
      trip_id: input.tripId,
      plan_version: access.plan_version,
      export_revision: access.export_revision,
      permissions: {
        can_edit: canEdit,
        can_confirm: access.role === 'OWNER' && access.archived_at === null,
        can_vote: access.archived_at === null,
      },
      activities: state.activities.map((activity) => ({
        ...activity,
        session: effectiveSession(activity),
        manual_session: activity.session ?? null,
        session_source: activity.session == null ? 'AUTO' : 'MANUAL',
      })),
      effective_by_activity: effectiveMap(state),
      proposals: state.proposals
        .filter((p) => !p.deleted_at)
        .map((p) => {
          const visible = { ...p };
          delete visible.deleted_at;
          delete visible.deleted_by;
          const rounds = state.rounds.filter((r) => r.proposal_id === p.id);
          const readiness = atomicReadiness(p.required_attributes, p.ready_results);
          const roundViews = rounds.map((r) => roundView(state, r, access.membership_id, now));
          const live = roundViews.find((r) => r.status === 'OPEN' && r.all_voted);
          const provisional = atomicReadiness(p.required_attributes, {
            ...p.ready_results,
            ...(live?.tally ?? {}),
          });
          const baseChanged =
            p.base_fingerprint !== this.fingerprint(state, p, p.required_attributes);
          const questions = proposalQuestions(state, p);
          const needsRevote = this.protection(
            state,
            p,
            p.required_attributes,
            Object.fromEntries(questions.map((q) => [q.attribute, q.options[0]?.value])),
          );
          const replacement = replacementVote(state, p, now);
          const replacementReason = replacement
            ? !replacement.summary.deadline_reached
              ? 'REPLACEMENT_VOTE_OPEN'
              : !replacement.completeBallot
                ? 'REPLACEMENT_FULL_BALLOT_REQUIRED'
                : !replacement.summary.has_majority
                  ? 'REPLACEMENT_MAJORITY_REQUIRED'
                  : replacement.unchanged
                    ? 'DRESSCODE_UNCHANGED'
                    : null
            : null;
          return {
            ...visible,
            created_at: stamp(p.created_at),
            updated_at: stamp(p.updated_at),
            questions,
            content_locked: rounds.length > 0,
            rounds: roundViews,
            base_decision_id:
              state.decisions.find((d) => d.active && d.scope_key === p.scope_key)?.id ?? null,
            ...(replacement ? { replacement_vote: replacement.summary } : {}),
            ...readiness,
            can_confirm:
              !baseChanged &&
              !['CONFIRMED', 'CANCELLED'].includes(p.status) &&
              access.role === 'OWNER' &&
              access.archived_at === null &&
              !replacementReason &&
              (rounds.length === 0 ? needsRevote.length === 0 : provisional.can_confirm),
            requires_revote_attributes: needsRevote,
            cannot_confirm_reason:
              access.role !== 'OWNER'
                ? 'OWNER_REQUIRED'
                : baseChanged
                  ? 'BASE_DECISION_CHANGED'
                  : rounds.length === 0 && needsRevote.length
                    ? 'REQUIRES_REVOTE'
                    : replacementReason
                      ? replacementReason
                      : rounds.length > 0 && !provisional.can_confirm
                        ? 'MISSING_QUESTION_RESULT'
                        : null,
          };
        }),
      decisions: state.decisions.map((d) => ({
        ...d,
        effective_at: stamp(d.effective_at),
        ended_at: d.ended_at ? stamp(d.ended_at) : null,
        values: Object.fromEntries(Object.entries(d.attributes).map(([a, v]) => [a, v!.rule])),
        origins: Object.fromEntries(
          Object.entries(d.attributes).map(([a, v]) => [a, v!.provenance.origin]),
        ),
      })),
      legacy: state.legacy.map((l) => ({ ...l, read_only: true, review_required: true })),
    };
  }
  private async write(
    client: QueryClient,
    input: DresscodeInput,
    access: AccessRow,
    state: V11State,
  ): Promise<CommandResult> {
    if (input.action === 'CREATE_PROPOSAL' || input.action === 'UPDATE_PROPOSAL')
      return this.saveProposal(client, input, access, state);
    if (input.action === 'ADD_OPTION') return this.addOption(client, input, access, state);
    if (input.action === 'ADD_COMBINATION')
      return this.addCombination(client, input, access, state);
    if (input.action === 'OPEN_POLL') return this.openPoll(client, input, state);
    if (input.action === 'VOTE') return this.vote(client, input, access, state);
    if (input.action === 'CLOSE_POLL') {
      keys(input.payload, ['poll_id', 'expected_plan_version']);
      assertOwner(access.role);
      const round = this.round(state, input.payload.poll_id);
      await this.finish(client, state, round);
      return command({ poll_id: round.id, proposal_id: round.proposal_id });
    }
    if (input.action === 'DECIDE') return this.decide(client, input, access, state);
    if (input.action === 'DELETE_PROPOSAL') return this.deleteProposal(client, input, state);
    if (['CANCEL_PROPOSAL', 'CANCEL_POLL'].includes(input.action))
      return this.cancel(client, input, state);
    if (input.action === 'SET_SESSION') return this.setSession(client, input, state);
    if (input.action === 'HIDE_MEDIA' || input.action === 'REPORT_MEDIA')
      return this.moderate(client, input, access);
    return fail('VALIDATION_FAILED', 400);
  }
  private async attach(client: QueryClient, tripId: string, actor: string, ids: string[]) {
    if (!ids.length) return;
    const rows = (
      await client.query<{ id: string; uploader_id: string; status: string; fresh: boolean }>(
        "SELECT id,uploader_id,status,(created_at>clock_timestamp()-interval '24 hours') AS fresh FROM dresscode_v11_media_assets WHERE trip_id=$1 AND id=ANY($2::uuid[]) FOR UPDATE",
        [tripId, ids],
      )
    ).rows;
    if (
      rows.length !== ids.length ||
      rows.some(
        (r) =>
          r.status === 'HIDDEN' || (r.status === 'STAGED' && (r.uploader_id !== actor || !r.fresh)),
      )
    )
      return fail('PERMISSION_DENIED', 403);
    await client.query(
      "UPDATE dresscode_v11_media_assets SET status='AVAILABLE' WHERE trip_id=$1 AND id=ANY($2::uuid[]) AND status='STAGED'",
      [tripId, ids],
    );
  }
  private async insertOptions(
    client: QueryClient,
    input: DresscodeInput,
    proposalId: string,
    questions: TypedQuestion[],
    roundId: string | null,
  ) {
    for (const q of questions)
      for (const [position, option] of q.options.entries()) {
        await this.attach(client, input.tripId, input.actorUserId, option.image_ids);
        await client.query(
          `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,label,value,position,media_ids,created_by,description,outfit_id,combination_id)
        VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12)`,
          [
            input.tripId,
            proposalId,
            roundId,
            q.attribute_type,
            option.label,
            JSON.stringify(option.rule),
            position,
            option.image_ids,
            input.actorUserId,
            option.description ?? null,
            option.outfit_id ?? null,
            option.combination_id ?? null,
          ],
        );
      }
  }
  private async saveProposal(
    client: QueryClient,
    input: DresscodeInput,
    access: AccessRow,
    state: V11State,
  ) {
    keys(input.payload, PROPOSAL);
    const selected = this.scopeFields(input.payload);
    this.assertScope(state, selected, access);
    const required = normalizeAttributes(input.payload.required_attributes);
    this.assertReplacementSelection(state, selected, required);
    const savedId = input.action === 'UPDATE_PROPOSAL' ? uuid(input.payload.proposal_id) : null;
    const questions = this.questions(
      input.payload.questions,
      state.options.filter((option) => option.proposal_id === savedId && option.round_id === null),
    );
    if (digest(required) !== digest(questions.map((q) => q.attribute_type)))
      return fail('VALIDATION_FAILED', 400);
    const title = text(input.payload.title, 100)!;
    const instruction = text(input.payload.instruction, 10000, true);
    const fingerprint = this.fingerprint(state, selected, required);
    const actualBase =
      state.decisions.find((d) => d.active && d.scope_key === selected.scope_key)?.id ?? null;
    let permittedBase: string | null = null;
    if (Object.hasOwn(input.payload, 'base_decision_id')) {
      const expectedBase =
        input.payload.base_decision_id == null ? null : uuid(input.payload.base_decision_id);
      if (expectedBase !== actualBase)
        return fail('VERSION_CONFLICT', 409, { reason: 'BASE_DECISION_CHANGED' });
      permittedBase = expectedBase;
    }
    const prior = savedId ? this.proposal(state, savedId) : null;
    if (prior) {
      if (positiveRevision(input.payload.expected_version) !== prior.version)
        return fail('VERSION_CONFLICT', 409);
      if (prior.status !== 'DRAFT' || state.rounds.some((r) => r.proposal_id === prior.id))
        return fail('STATE_CONFLICT', 409, { reason: 'QUESTION_LOCKED' });
      // A replacement draft already records its base in the fingerprint. Editing
      // that draft can retain its base; moving another draft here cannot acquire it.
      if (
        !Object.hasOwn(input.payload, 'base_decision_id') &&
        prior.scope_key === selected.scope_key &&
        prior.base_fingerprint === this.fingerprint(state, prior, prior.required_attributes)
      )
        permittedBase = actualBase;
    }
    assertTypedDresscodeScopeAvailable(state, selected.scope_key, {
      ...(prior ? { excludeProposalId: prior.id } : {}),
      baseDecisionId: permittedBase,
    });
    if (input.action === 'CREATE_PROPOSAL') {
      const id = randomUUID();
      await client.query(
        `INSERT INTO dresscode_v11_proposals(id,trip_id,scope_type,scope_key,target_id,plan_date,session,title,instruction,required_attributes,
        selection_mode,activity_ids,base_fingerprint,created_by) VALUES($1,$2,$3,$4,$5,$6::date,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          id,
          input.tripId,
          selected.scope_type,
          selected.scope_key,
          selected.target_id,
          selected.plan_date,
          selected.session,
          title,
          instruction,
          required,
          selected.selection_mode,
          selected.activity_ids,
          fingerprint,
          input.actorUserId,
        ],
      );
      await this.insertOptions(client, input, id, questions, null);
      return command({ proposal_id: id, version: 1 });
    }
    if (!prior) return fail('RESOURCE_NOT_FOUND', 404);
    await client.query(
      `UPDATE dresscode_v11_proposals SET scope_type=$2,scope_key=$3,target_id=$4,plan_date=$5::date,session=$6,
      title=$7,instruction=$8,required_attributes=$9,selection_mode=$10,activity_ids=$11,base_fingerprint=$12,version=version+1,updated_at=clock_timestamp() WHERE id=$1`,
      [
        prior.id,
        selected.scope_type,
        selected.scope_key,
        selected.target_id,
        selected.plan_date,
        selected.session,
        title,
        instruction,
        required,
        selected.selection_mode,
        selected.activity_ids,
        fingerprint,
      ],
    );
    await client.query(
      'DELETE FROM dresscode_v11_options WHERE proposal_id=$1 AND round_id IS NULL',
      [prior.id],
    );
    await this.insertOptions(client, input, prior.id, questions, null);
    return command({ proposal_id: prior.id, version: prior.version + 1 });
  }
  private async addOption(
    client: QueryClient,
    input: DresscodeInput,
    access: AccessRow,
    state: V11State,
  ) {
    keys(input.payload, [
      'proposal_id',
      'attribute',
      'label',
      'value',
      'media_ids',
      'description',
      'outfit_id',
      'expected_plan_version',
    ]);
    const proposal = this.proposal(state, input.payload.proposal_id);
    if (!['DRAFT', 'VOTING'].includes(proposal.status))
      return fail('STATE_CONFLICT', 409, { reason: 'QUESTION_LOCKED' });
    if (
      proposal.status === 'DRAFT' &&
      !isPlanEditor(access.role, access.plan_edit_policy, access.selected_editor)
    )
      return fail('PERMISSION_DENIED', 403);
    const attribute = normalizeAttribute(input.payload.attribute);
    const round = state.rounds.find((r) => r.proposal_id === proposal.id && r.status === 'OPEN');
    if (
      (proposal.status === 'VOTING' && !round) ||
      (proposal.status === 'DRAFT' && state.rounds.some((r) => r.proposal_id === proposal.id))
    )
      return fail('STATE_CONFLICT', 409, { reason: 'QUESTION_LOCKED' });
    if (
      state.options.some(
        (o) =>
          o.proposal_id === proposal.id && o.round_id === (round?.id ?? null) && o.combination_id,
      )
    )
      return fail('VALIDATION_FAILED', 400, { reason: 'COMPLETE_COMBINATIONS_REQUIRED' });
    if (
      !proposal.required_attributes.includes(attribute) ||
      (round && !round.attributes.includes(attribute))
    )
      return fail('VALIDATION_FAILED', 400);
    const option = normalizeOption(attribute, {
      label: input.payload.label,
      rule: input.payload.value,
      image_ids: input.payload.media_ids ?? [],
      description: input.payload.description,
      outfit_id: input.payload.outfit_id,
    });
    this.enforceOptionImagePolicy(attribute, option);
    if (round) assertPollRule(attribute, option.rule);
    const existing = state.options.filter(
      (o) =>
        o.proposal_id === proposal.id &&
        o.round_id === (round?.id ?? null) &&
        o.attribute === attribute,
    );
    if (
      existing.length >= 10 ||
      existing.some(
        (o) =>
          o.label.normalize('NFKC').toLowerCase() === option.label.normalize('NFKC').toLowerCase(),
      )
    )
      return fail('VALIDATION_FAILED', 400);
    await this.attach(client, input.tripId, input.actorUserId, option.image_ids);
    const saved = (
      await client.query<{ id: string }>(
        `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,label,value,position,media_ids,created_by,description,outfit_id)
      VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11) RETURNING id`,
        [
          input.tripId,
          proposal.id,
          round?.id ?? null,
          attribute,
          option.label,
          JSON.stringify(option.rule),
          existing.length,
          option.image_ids,
          input.actorUserId,
          option.description ?? null,
          option.outfit_id ?? null,
        ],
      )
    ).rows[0]!;
    await client.query(
      'UPDATE dresscode_v11_proposals SET version=version+1,updated_at=clock_timestamp() WHERE id=$1',
      [proposal.id],
    );
    return command({ proposal_id: proposal.id, option_id: saved.id });
  }
  private async addCombination(
    client: QueryClient,
    input: DresscodeInput,
    access: AccessRow,
    state: V11State,
  ) {
    keys(input.payload, ['proposal_id', 'color', 'garment', 'expected_plan_version']);
    const proposal = this.proposal(state, input.payload.proposal_id);
    if (
      proposal.status === 'DRAFT' &&
      !isPlanEditor(access.role, access.plan_edit_policy, access.selected_editor)
    )
      return fail('PERMISSION_DENIED', 403);
    const round = state.rounds.find((r) => r.proposal_id === proposal.id && r.status === 'OPEN');
    if (
      !['DRAFT', 'VOTING'].includes(proposal.status) ||
      (proposal.status === 'VOTING' && !round) ||
      (proposal.status === 'DRAFT' && state.rounds.some((r) => r.proposal_id === proposal.id))
    )
      return fail('STATE_CONFLICT', 409, { reason: 'QUESTION_LOCKED' });
    const existing = state.options.filter(
      (o) => o.proposal_id === proposal.id && o.round_id === (round?.id ?? null),
    );
    if (!existing.length || existing.some((o) => !o.combination_id))
      return fail('VALIDATION_FAILED', 400, { reason: 'PAIRED_POLL_REQUIRED' });
    if (existing.filter((o) => o.attribute === 'COLOR').length >= 10)
      return fail('VALIDATION_FAILED', 400, { reason: 'INVALID_OPTION_COUNT' });
    const combinationId = randomUUID();
    const questions = this.questions(
      (
        [
          ['COLOR', input.payload.color],
          ['GARMENT', input.payload.garment],
        ] as const
      ).map(([attribute, raw]) => {
        const option = object(raw);
        keys(option, ['label', 'value', 'media_ids', 'description', 'outfit_id']);
        return { attribute, options: [{ ...option, combination_id: combinationId }] };
      }),
    );
    const proposedKey = combinationKey(
      questions.find((q) => q.attribute_type === 'COLOR')!.options[0]!.rule,
      questions.find((q) => q.attribute_type === 'GARMENT')!.options[0]!.rule,
    );
    if (
      existing
        .filter((o) => o.attribute === 'COLOR')
        .some((color) => {
          const garment = existing.find(
            (o) => o.attribute === 'GARMENT' && o.combination_id === color.combination_id,
          );
          return garment && combinationKey(color.value, garment.value) === proposedKey;
        })
    )
      return fail('VALIDATION_FAILED', 400, { reason: 'DUPLICATE_COMBINATION' });
    // Insert both rules under the same Trip lock and transaction; a failure attaches neither.
    for (const question of questions) {
      const option = question.options[0]!;
      await this.attach(client, input.tripId, input.actorUserId, option.image_ids);
      await client.query(
        `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,label,value,position,media_ids,created_by,description,outfit_id,combination_id)
        VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12)`,
        [
          input.tripId,
          proposal.id,
          round?.id ?? null,
          question.attribute_type,
          option.label,
          JSON.stringify(option.rule),
          existing.filter((o) => o.attribute === question.attribute_type).length,
          option.image_ids,
          input.actorUserId,
          option.description ?? null,
          option.outfit_id ?? null,
          combinationId,
        ],
      );
    }
    await client.query(
      'UPDATE dresscode_v11_proposals SET version=version+1,updated_at=clock_timestamp() WHERE id=$1',
      [proposal.id],
    );
    return command({ proposal_id: proposal.id, combination_id: combinationId });
  }
  private async openPoll(client: QueryClient, input: DresscodeInput, state: V11State) {
    keys(input.payload, [
      'proposal_id',
      'attributes',
      'questions',
      'closes_at',
      'expected_plan_version',
    ]);
    const proposal = this.proposal(state, input.payload.proposal_id);
    if (
      !['DRAFT', 'CLOSED'].includes(proposal.status) ||
      state.rounds.some((r) => r.proposal_id === proposal.id && r.status === 'OPEN')
    )
      return fail('STATE_CONFLICT', 409);
    const openingReplacement = replacementVote(state, proposal, await this.now(client));
    const attributes = openingReplacement
      ? [...proposal.required_attributes]
      : normalizeAttributes(
          input.payload.attributes ??
            proposal.required_attributes.filter((a) => !proposal.ready_results[a]),
        );
    if (attributes.some((a) => !proposal.required_attributes.includes(a)))
      return fail('VALIDATION_FAILED', 400);
    const openedAt = await this.now(client);
    const closes = openingReplacement
      ? new Date(Date.parse(openedAt) + 24 * 60 * 60 * 1000).toISOString()
      : futureDeadline(input.payload.closes_at, Date.parse(openedAt));
    const old = proposalQuestions(state, proposal);
    const questions =
      input.payload.questions === undefined
        ? old
            .filter((q) => attributes.includes(q.attribute))
            .map((q) => ({
              attribute_type: q.attribute,
              options: q.options.map((o) => ({
                label: o.label,
                rule: o.value,
                image_ids: o.media_ids,
                description: o.description,
                outfit_id: o.outfit_id,
                combination_id: o.combination_id,
              })),
            }))
        : this.questions(
            input.payload.questions,
            state.options.filter((option) => option.proposal_id === proposal.id),
          );
    if (
      digest(questions.map((q) => q.attribute_type)) !== digest(attributes) ||
      questions.some((q) => q.options.length < 2)
    )
      return fail('VALIDATION_FAILED', 400, { reason: 'INVALID_OPTION_COUNT' });
    const paired = assertOptionCombinations(questions);
    if (old.some((q) => q.options.some((o) => o.combination_id)) && !paired)
      return fail('VALIDATION_FAILED', 400, { reason: 'COMPLETE_COMBINATIONS_REQUIRED' });
    for (const question of questions)
      for (const option of question.options) assertPollRule(question.attribute_type, option.rule);
    const roundId = randomUUID();
    await client.query(
      `INSERT INTO dresscode_v11_rounds(id,trip_id,proposal_id,round_number,attributes,closes_at,opened_by)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [
        roundId,
        input.tripId,
        proposal.id,
        state.rounds.filter((r) => r.proposal_id === proposal.id).length + 1,
        attributes,
        closes,
        input.actorUserId,
      ],
    );
    const draft = state.options.filter((o) => o.proposal_id === proposal.id && o.round_id === null);
    if (draft.length && input.payload.questions === undefined) {
      await client.query(
        'UPDATE dresscode_v11_options SET round_id=$2 WHERE proposal_id=$1 AND round_id IS NULL AND attribute=ANY($3::text[])',
        [proposal.id, roundId, attributes],
      );
    } else await this.insertOptions(client, input, proposal.id, questions, roundId);
    const ready = { ...proposal.ready_results };
    for (const a of attributes) delete ready[a];
    await client.query(
      "UPDATE dresscode_v11_proposals SET status='VOTING',ready_results=$2::jsonb,version=version+1,updated_at=clock_timestamp() WHERE id=$1",
      [proposal.id, JSON.stringify(ready)],
    );
    return command({ poll_id: roundId, proposal_id: proposal.id }, false, true);
  }
  private async vote(
    client: QueryClient,
    input: DresscodeInput,
    access: AccessRow,
    state: V11State,
  ) {
    keys(input.payload, ['poll_id', 'answers', 'expected_plan_version']);
    if (input.payload.expected_plan_version !== undefined)
      positiveRevision(input.payload.expected_plan_version);
    const round = this.round(state, input.payload.poll_id);
    if (round.status !== 'OPEN') return fail('STATE_CONFLICT', 409, { reason: 'POLL_CLOSED' });
    const answers = normalizeBallotAnswers(input.payload.answers, round.attributes);
    if (
      answers.some(
        (answer) =>
          !state.options.some(
            (o) =>
              o.id === answer.option_id &&
              o.round_id === round.id &&
              o.attribute === answer.attribute,
          ),
      )
    )
      return fail('VALIDATION_FAILED', 400, { reason: 'INVALID_BALLOT_OPTION' });
    assertCombinationAnswers(
      state.options.filter((o) => o.round_id === round.id),
      answers,
    );
    for (const answer of answers) {
      await client.query(
        `INSERT INTO dresscode_v11_votes(poll_id,trip_id,proposal_id,attribute,member_id,option_id)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(poll_id,attribute,member_id) DO UPDATE SET option_id=excluded.option_id,updated_at=clock_timestamp()`,
        [
          round.id,
          input.tripId,
          round.proposal_id,
          answer.attribute,
          access.membership_id,
          answer.option_id,
        ],
      );
    }
    return command({ poll_id: round.id, proposal_id: round.proposal_id });
  }
  private async closeExpired(client: QueryClient, input: DresscodeInput, state: V11State) {
    const now = await this.now(client);
    for (const round of state.rounds.filter(
      (r) => r.status === 'OPEN' && new Date(r.closes_at).getTime() <= new Date(now).getTime(),
    ))
      await this.finish(client, state, round, now);
    void input;
  }
  private async finish(
    client: QueryClient,
    state: V11State,
    round: TypedRound,
    timestamp?: string,
  ) {
    if (round.status === 'CLOSED') return;
    const now = timestamp ?? (await this.now(client));
    const proposal = this.proposal(state, round.proposal_id);
    if (
      replacementVote(state, proposal, now) &&
      new Date(round.closes_at).getTime() > Date.parse(now)
    )
      return fail('STATE_CONFLICT', 409, { reason: 'REPLACEMENT_VOTE_OPEN' });
    const cutoff =
      new Date(round.closes_at).getTime() <= new Date(now).getTime() ? stamp(round.closes_at) : now;
    const eligible = eligibleAt(state.members, cutoff);
    const votes = state.votes.filter(
      (v) =>
        v.poll_id === round.id && new Date(v.updated_at).getTime() <= new Date(cutoff).getTime(),
    );
    assertCanFinishRound({
      status: round.status,
      closes_at: round.closes_at,
      now,
      required_attributes: round.attributes,
      eligible_member_ids: eligible,
      votes: votes.map((v) => ({ ...v, attribute_type: v.attribute })),
    });
    const view = roundView(state, round, '', cutoff);
    const results: Partial<Record<Attribute, FrozenResult>> = {};
    const ready = { ...proposal.ready_results };
    for (const a of round.attributes) {
      results[a] = {
        ...(view.tally[a] as FrozenResult),
        poll_id: round.id,
        cutoff_at: cutoff,
        eligible_member_ids: [...eligible].sort(),
      };
      if (results[a]!.total_votes > 0) ready[a] = results[a];
      else delete ready[a];
    }
    await client.query(
      "UPDATE dresscode_v11_rounds SET status='CLOSED',cutoff_at=$2,results=$3::jsonb,version=version+1 WHERE id=$1",
      [round.id, cutoff, JSON.stringify(results)],
    );
    await client.query(
      "UPDATE dresscode_v11_proposals SET status='CLOSED',ready_results=$2::jsonb,version=version+1,updated_at=clock_timestamp() WHERE id=$1",
      [proposal.id, JSON.stringify(ready)],
    );
    round.status = 'CLOSED';
    round.cutoff_at = cutoff;
    round.results = results;
    proposal.status = 'CLOSED';
    proposal.ready_results = ready;
  }
  private async decide(
    client: QueryClient,
    input: DresscodeInput,
    access: AccessRow,
    state: V11State,
  ) {
    keys(input.payload, [
      'proposal_id',
      'selections',
      'direct',
      'expected_plan_version',
      'expected_scope_version',
    ]);
    assertOwner(access.role);
    const proposal = this.proposal(state, input.payload.proposal_id);
    if (['CONFIRMED', 'CANCELLED'].includes(proposal.status)) return fail('STATE_CONFLICT', 409);
    this.assertScope(state, proposal, access);
    this.assertReplacementSelection(state, proposal, proposal.required_attributes);
    if (
      proposal.base_fingerprint !== this.fingerprint(state, proposal, proposal.required_attributes)
    )
      return fail('VERSION_CONFLICT', 409, { reason: 'BASE_DECISION_CHANGED' });
    const direct = input.payload.direct === true;
    if (input.payload.direct !== undefined && typeof input.payload.direct !== 'boolean')
      return fail('VALIDATION_FAILED', 400);
    const selections = object(input.payload.selections);
    keys(selections, proposal.required_attributes);
    const selectedRules: Partial<Record<Attribute, TypedStoredOption['value']>> = {};
    assertCombinationAnswers(
      proposalQuestions(state, proposal).flatMap((q) => q.options),
      proposal.required_attributes.map((attribute) => ({
        attribute,
        option_id: uuid(selections[attribute]),
      })),
    );
    for (const attribute of proposal.required_attributes) {
      const option = state.options.find(
        (o) =>
          o.id === uuid(selections[attribute]) &&
          o.proposal_id === proposal.id &&
          o.attribute === attribute,
      );
      if (!option) return fail('VALIDATION_FAILED', 400);
      selectedRules[attribute] = option.value;
    }
    const rounds = state.rounds.filter((r) => r.proposal_id === proposal.id);
    if (
      direct &&
      (rounds.length ||
        this.protection(state, proposal, proposal.required_attributes, selectedRules).length)
    )
      return fail('STATE_CONFLICT', 409, { reason: 'REQUIRES_REVOTE' });
    if (!direct) {
      for (const r of rounds.filter((r) => r.status === 'OPEN'))
        await this.finish(client, state, r);
      assertAtomicReadiness(proposal.required_attributes, proposal.ready_results);
      const replacement = replacementVote(state, proposal, await this.now(client));
      if (replacement) {
        if (!replacement.summary.deadline_reached)
          return fail('STATE_CONFLICT', 409, { reason: 'REPLACEMENT_VOTE_OPEN' });
        if (!replacement.completeBallot)
          return fail('STATE_CONFLICT', 409, { reason: 'REPLACEMENT_FULL_BALLOT_REQUIRED' });
        if (
          !replacement.summary.has_majority ||
          proposal.required_attributes.some(
            (attribute) =>
              !replacement.summary.majority_option_ids[attribute]?.includes(
                uuid(selections[attribute]),
              ),
          )
        )
          return fail('STATE_CONFLICT', 409, { reason: 'REPLACEMENT_MAJORITY_REQUIRED' });
        if (replacement.unchanged)
          return fail('STATE_CONFLICT', 409, { reason: 'DRESSCODE_UNCHANGED' });
      }
    }
    const prior = state.decisions.filter((d) => d.scope_key === proposal.scope_key).at(-1);
    if (
      !Number.isInteger(input.payload.expected_scope_version) ||
      input.payload.expected_scope_version !== (prior?.scope_version ?? 0)
    )
      return fail('VERSION_CONFLICT', 409, { reason: 'SCOPE_VERSION_CONFLICT' });
    const now = await this.now(client);
    const id = randomUUID();
    const attrs: ConfirmedScope['attributes'] = { ...(prior?.active ? prior.attributes : {}) };
    for (const attribute of proposal.required_attributes) {
      const optionId = uuid(selections[attribute]);
      const option = state.options.find(
        (o) => o.id === optionId && o.proposal_id === proposal.id && o.attribute === attribute,
      );
      if (!option) return fail('VALIDATION_FAILED', 400);
      if (!direct) assertWinningOption(proposal.ready_results[attribute]!, optionId);
      else if (option.round_id !== null) return fail('STATE_CONFLICT', 409);
      attrs[attribute] = {
        rule: option.value,
        provenance: {
          origin: direct ? 'DIRECT' : 'POLL',
          confirmed_by: input.actorUserId,
          confirmed_at: now,
          option_id: optionId,
          source_decision_id: id,
          poll_id: direct ? null : proposal.ready_results[attribute]!.poll_id,
        },
      } as never;
    }
    if (prior?.active)
      await client.query(
        'UPDATE dresscode_v11_decisions SET active=false,ended_at=$2 WHERE id=$1',
        [prior.id, now],
      );
    const snapshot = {
      ...Object.fromEntries(SCOPE.map((k) => [k, proposal[k as keyof TypedProposal]])),
      scope_key: proposal.scope_key,
      title: proposal.title,
    };
    await client.query(
      `INSERT INTO dresscode_v11_decisions(id,trip_id,proposal_id,scope_key,scope_version,attributes,snapshot,coverage,superseded_id,decided_by,effective_at)
      VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11)`,
      [
        id,
        input.tripId,
        proposal.id,
        proposal.scope_key,
        (prior?.scope_version ?? 0) + 1,
        JSON.stringify(attrs),
        JSON.stringify(snapshot),
        coveredIds(state, proposal),
        prior?.id ?? null,
        input.actorUserId,
        now,
      ],
    );
    await client.query(
      "UPDATE dresscode_v11_proposals SET status='CONFIRMED',version=version+1,updated_at=clock_timestamp() WHERE id=$1",
      [proposal.id],
    );
    return command(
      {
        id,
        proposal_id: proposal.id,
        scope_key: proposal.scope_key,
        scope_version: (prior?.scope_version ?? 0) + 1,
        changed_attributes: proposal.required_attributes,
      },
      true,
    );
  }
  private async deleteProposal(client: QueryClient, input: DresscodeInput, state: V11State) {
    keys(input.payload, ['proposal_id', 'expected_plan_version']);
    const proposal = this.proposal(state, input.payload.proposal_id);
    if (proposal.status !== 'CANCELLED')
      return fail('STATE_CONFLICT', 409, { reason: 'PROPOSAL_NOT_CANCELLED' });
    if (proposal.version >= MAX_INT32) return fail('STATE_CONFLICT', 409);
    const active = state.decisions.filter(
      (decision) => decision.proposal_id === proposal.id && decision.active,
    );
    if (
      active.length ||
      state.rounds.some((round) => round.proposal_id === proposal.id && round.status === 'OPEN')
    )
      return fail('STATE_CONFLICT', 409, { reason: 'PROPOSAL_STILL_ACTIVE' });
    await client.query(
      `UPDATE dresscode_v11_proposals SET deleted_at=clock_timestamp(),deleted_by=$2,
       version=version+1,updated_at=clock_timestamp() WHERE id=$1`,
      [proposal.id, input.actorUserId],
    );
    return command({ proposal_id: proposal.id, deleted: true }, false, true, [
      { type: 'DRESS_CODE', id: proposal.id, action: 'DELETE' },
    ]);
  }
  private async cancel(client: QueryClient, input: DresscodeInput, state: V11State) {
    keys(input.payload, ['proposal_id', 'poll_id', 'expected_plan_version']);
    const round =
      input.action === 'CANCEL_POLL' ? this.round(state, input.payload.poll_id) : undefined;
    const proposal = this.proposal(state, round?.proposal_id ?? input.payload.proposal_id);
    if (proposal.status === 'CANCELLED' || (round && proposal.status === 'CONFIRMED'))
      return fail('STATE_CONFLICT', 409);
    if (proposal.version >= MAX_INT32) return fail('STATE_CONFLICT', 409);
    const active = round
      ? []
      : state.decisions.filter(
          (decision) => decision.proposal_id === proposal.id && decision.active,
        );
    if (round) {
      if (round.status !== 'OPEN') return fail('STATE_CONFLICT', 409);
      await client.query(
        "UPDATE dresscode_v11_rounds SET status='CANCELLED',cutoff_at=clock_timestamp(),version=version+1 WHERE id=$1",
        [round.id],
      );
      await client.query(
        "UPDATE dresscode_v11_proposals SET status='CLOSED',version=version+1,updated_at=clock_timestamp() WHERE id=$1",
        [proposal.id],
      );
    } else {
      await client.query(
        "UPDATE dresscode_v11_rounds SET status='CANCELLED',cutoff_at=clock_timestamp(),version=version+1 WHERE proposal_id=$1 AND status='OPEN'",
        [proposal.id],
      );
      await client.query(
        'UPDATE dresscode_v11_decisions SET active=false,ended_at=clock_timestamp() WHERE proposal_id=$1 AND trip_id=$2 AND active',
        [proposal.id, input.tripId],
      );
      await client.query(
        "UPDATE dresscode_v11_proposals SET status='CANCELLED',version=version+1,updated_at=clock_timestamp() WHERE id=$1",
        [proposal.id],
      );
    }
    return command(
      { proposal_id: proposal.id, ...(round ? { poll_id: round.id } : {}), cancelled: true },
      active.length > 0,
      true,
      active.length
        ? active.map(({ id }) => ({ type: 'DRESS_CODE', id, action: 'DELETE' }))
        : undefined,
    );
  }
  private async setSession(client: QueryClient, input: DresscodeInput, state: V11State) {
    keys(input.payload, ['activity_id', 'session', 'expected_plan_version']);
    const id = uuid(input.payload.activity_id);
    const activity = state.activities.find((a) => a.id === id);
    if (!activity) return fail('RESOURCE_NOT_FOUND', 404);
    if (
      input.payload.session !== null &&
      !['MORNING', 'AFTERNOON', 'EVENING'].includes(String(input.payload.session))
    )
      return fail('VALIDATION_FAILED', 400);
    if ((activity.session ?? null) === input.payload.session)
      return command({ id, activity_id: id, affected_activity_ids: [], effective_changed: false });
    const before = effectiveMap(state)[id];
    if (input.payload.session === null)
      await client.query(
        'DELETE FROM dresscode_v11_session_assignments WHERE activity_id=$1 AND trip_id=$2',
        [id, input.tripId],
      );
    else {
      await client.query(
        `INSERT INTO dresscode_v11_session_assignments(activity_id,trip_id,session,updated_by)
        VALUES($1,$2,$3,$4) ON CONFLICT(activity_id) DO UPDATE SET session=excluded.session,updated_by=excluded.updated_by,updated_at=clock_timestamp()`,
        [id, input.tripId, input.payload.session, input.actorUserId],
      );
    }
    activity.session = input.payload.session as typeof activity.session;
    const changed = digest(before) !== digest(effectiveMap(state)[id]);
    return command(
      {
        id,
        activity_id: id,
        affected_activity_ids: changed ? [id] : [],
        effective_changed: changed,
      },
      true,
    );
  }
  private async moderate(client: QueryClient, input: DresscodeInput, access: AccessRow) {
    keys(input.payload, ['media_id', 'reason', 'expected_plan_version']);
    const id = uuid(input.payload.media_id);
    const asset = (
      await client.query<{ id: string }>(
        'SELECT id FROM dresscode_v11_media_assets WHERE id=$1 AND trip_id=$2',
        [id, input.tripId],
      )
    ).rows[0];
    if (!asset) return fail('RESOURCE_NOT_FOUND', 404);
    const reason = text(input.payload.reason, 1000)!;
    if (input.action === 'HIDE_MEDIA') {
      assertOwner(access.role);
      await client.query(
        "UPDATE dresscode_v11_media_assets SET status='HIDDEN',hidden_at=clock_timestamp(),hidden_by=$3 WHERE id=$1 AND trip_id=$2 AND status<>'HIDDEN'",
        [id, input.tripId, input.actorUserId],
      );
    }
    return command({
      id,
      media_id: id,
      reason,
      status: input.action === 'HIDE_MEDIA' ? 'HIDDEN' : 'REPORTED',
    });
  }
}
