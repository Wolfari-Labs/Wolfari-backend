import { isInternalGrpcTarget, productionTransportBlocked } from '@wolfari/common';
import {
  type RpcMessage,
  type SessionValidator,
  uuid,
  RequestError,
  responseRecord,
  onlyKeys,
  requiredString,
  requiredInteger,
  optionalString,
  enumValue,
  timestampToIso,
  json,
  fail,
  grpcFailure,
  parseTimestamp,
  validTimezone,
  idempotencyKey,
  requestBody,
  ensureQuery,
  authenticate,
} from './trip-http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { TripClient } from './trip-client';

type Route =
  | 'create'
  | 'list'
  | 'get'
  | 'update'
  | 'planPolicy'
  | 'getPlanPolicy'
  | 'getDraft'
  | 'saveDraft'
  | 'recap'
  | 'stats';

const lifecycleValues: Record<string, number> = {
  UPCOMING: 1,
  ONGOING: 2,
  COMPLETED: 3,
  ARCHIVED: 4,
};
const lifecycleNames: Record<number, string> = {
  1: 'UPCOMING',
  2: 'ONGOING',
  3: 'COMPLETED',
  4: 'ARCHIVED',
};
const membershipRoles: Record<number, string> = { 1: 'OWNER', 2: 'MEMBER' };
const planPolicies: Record<number, string> = {
  1: 'OWNER_ONLY',
  2: 'SELECTED_MEMBERS',
  3: 'ALL_MEMBERS',
};
const planPolicyValues: Record<string, number> = {
  OWNER_ONLY: 1,
  SELECTED_MEMBERS: 2,
  ALL_MEMBERS: 3,
};

export function tripOverlapFilter(url: URL) {
  const from = url.searchParams.get('overlaps_from');
  const to = url.searchParams.get('overlaps_to');
  if (from === null && to === null) return {};
  const start = parseTimestamp(from);
  const end = parseTimestamp(to);
  const duration =
    (BigInt(end.seconds) - BigInt(start.seconds)) * 1_000_000_000n +
    BigInt(end.nanos - start.nanos);
  if (duration <= 0n || duration > 400n * 86_400_000_000_000n)
    throw new RequestError('Invalid overlap window');
  return { overlaps_from: start, overlaps_to: end };
}

function projectMembership(value: unknown) {
  const membership = responseRecord(value);
  return {
    id: requiredString(membership.id),
    trip_id: requiredString(membership.trip_id),
    user_id: requiredString(membership.user_id),
    role: enumValue(membership.role, membershipRoles),
    joined_at: timestampToIso(membership.joined_at),
    left_at:
      membership.left_at === undefined || membership.left_at === null
        ? null
        : timestampToIso(membership.left_at),
  };
}

export function projectTrip(value: unknown) {
  const trip = responseRecord(value);
  const permissions = responseRecord(trip.permissions);
  if (
    typeof permissions.can_read !== 'boolean' ||
    typeof permissions.can_update !== 'boolean' ||
    !permissions.can_read
  ) {
    throw new Error('Invalid Trip response');
  }
  return {
    id: requiredString(trip.id),
    name: requiredString(trip.name),
    description: optionalString(trip.description),
    start_at: timestampToIso(trip.start_at),
    end_at: timestampToIso(trip.end_at),
    timezone: requiredString(trip.timezone),
    lifecycle: enumValue(trip.lifecycle, lifecycleNames),
    archived_at:
      trip.archived_at === undefined || trip.archived_at === null
        ? null
        : timestampToIso(trip.archived_at),
    public_description: optionalString(trip.public_description),
    plan_edit_policy: enumValue(trip.plan_edit_policy, planPolicies),
    plan_version: requiredInteger(trip.plan_version),
    membership_revision: requiredInteger(trip.membership_revision),
    export_revision: requiredInteger(trip.export_revision),
    current_membership: projectMembership(trip.current_membership),
    permissions: {
      can_read: permissions.can_read,
      can_update: permissions.can_update,
      can_invite: permissions.can_invite === true,
      can_edit_plan: permissions.can_edit_plan === true,
    },
    budget_amount: trip.budget_amount === undefined ? null : budgetValue(trip.budget_amount),
    cover_image_available: trip.cover_image_available === true,
  };
}

function budgetValue(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,11}$/.test(value))
    throw new Error('Invalid budget');
  return value;
}

function projectPlanPolicy(value: unknown) {
  const planPolicy = responseRecord(value);
  if (planPolicy.editor_member_ids !== undefined && !Array.isArray(planPolicy.editor_member_ids)) {
    throw new Error('Invalid Trip response');
  }
  const editorMemberIds = (planPolicy.editor_member_ids ?? []).map(requiredString);
  if (new Set(editorMemberIds).size !== editorMemberIds.length) {
    throw new Error('Invalid Trip response');
  }
  return {
    policy: enumValue(planPolicy.policy, planPolicies),
    editor_member_ids: editorMemberIds,
    membership_revision: requiredInteger(planPolicy.membership_revision),
  };
}

/** protobuf omits a zero counter. */
function counter(value: unknown): number {
  const number = value ?? 0;
  if (!Number.isSafeInteger(number) || Number(number) < 0) throw new Error('Invalid Trip response');
  return Number(number);
}
function destinationNames(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 20 ||
    value.some((name) => typeof name !== 'string' || !name.trim() || [...name.trim()].length > 200)
  )
    throw new RequestError('Invalid destination names');
  return (value as string[]).map((name) => name.trim());
}
export function draftRequest(body: RpcMessage) {
  onlyKeys(body, ['names', 'expected_version']);
  if (
    !Number.isInteger(body.expected_version) ||
    Number(body.expected_version) < 0 ||
    Number(body.expected_version) > 2_147_483_647
  )
    throw new RequestError('Invalid draft version');
  return { names: destinationNames(body.names), expected_version: body.expected_version };
}
export function projectDraft(value: unknown) {
  const draft = responseRecord(value ?? {});
  if (draft.names !== undefined && !Array.isArray(draft.names))
    throw new Error('Invalid Trip response');
  return {
    names: ((draft.names ?? []) as unknown[]).map(requiredString),
    version: counter(draft.version),
    updated_at: draft.updated_at === undefined ? null : timestampToIso(draft.updated_at),
  };
}
/** `null` is "nothing to measure"; it never becomes 0 here. */
export function projectRecap(value: RpcMessage) {
  const confirmed = (count: unknown) => (count === undefined ? null : counter(count));
  const phase = requiredString(value.phase);
  if (!['NOT_STARTED', 'IN_PROGRESS', 'ENDED'].includes(phase))
    throw new Error('Invalid Trip response');
  const current = counter(value.members_current);
  const left = counter(value.members_left);
  return {
    trip_id: requiredString(value.trip_id),
    phase,
    activities: {
      planned: counter(value.activities_planned),
      confirmed: confirmed(value.activities_confirmed),
    },
    places: {
      planned: counter(value.places_planned),
      confirmed: confirmed(value.places_confirmed),
      without_activity: counter(value.places_without_activity),
    },
    packing: {
      planned: counter(value.packing_planned),
      confirmed: confirmed(value.packing_confirmed),
    },
    members: { current, left, total: current + left },
  };
}
export function projectStats(value: RpcMessage) {
  return {
    total: counter(value.total),
    upcoming: counter(value.upcoming),
    ongoing: counter(value.ongoing),
    completed: counter(value.completed),
    archived: counter(value.archived),
    days_travelled: counter(value.days_travelled),
  };
}

export { projectMembership };
export {
  RequestError,
  uuid,
  record,
  responseRecord,
  onlyKeys,
  requiredString,
  requiredInteger,
  timestampToIso,
  json,
  fail,
  grpcFailure,
  parseTimestamp,
  idempotencyKey,
  requestBody,
  ensureQuery,
} from './trip-http';

function routeFor(method: string, pathname: string): { route: Route; tripId?: string } | null {
  if (pathname === '/api/v1/trips') {
    if (method === 'POST') return { route: 'create' };
    if (method === 'GET') return { route: 'list' };
    return null;
  }
  if (pathname === '/api/v1/me/trip-stats') return method === 'GET' ? { route: 'stats' } : null;
  const memberMatch = /^\/api\/v1\/trips\/([^/]+)\/(destination-draft|recap)$/.exec(pathname);
  if (memberMatch) {
    const draft = memberMatch[2] === 'destination-draft';
    if (method !== 'GET' && !(draft && method === 'PUT')) return null;
    if (!uuid.test(memberMatch[1]!)) throw new RequestError('Invalid trip id');
    return {
      route: draft ? (method === 'GET' ? 'getDraft' : 'saveDraft') : 'recap',
      tripId: memberMatch[1]!.toLowerCase(),
    };
  }
  const planPolicyMatch = /^\/api\/v1\/trips\/([^/]+)\/plan-policy$/.exec(pathname);
  if (planPolicyMatch) {
    if (method !== 'PUT' && method !== 'GET') return null;
    if (!uuid.test(planPolicyMatch[1]!)) throw new RequestError('Invalid trip id');
    return {
      route: method === 'GET' ? 'getPlanPolicy' : 'planPolicy',
      tripId: planPolicyMatch[1]!.toLowerCase(),
    };
  }
  const match = /^\/api\/v1\/trips\/([^/]+)$/.exec(pathname);
  if (!match) return null;
  if (method !== 'GET' && method !== 'PATCH') return null;
  if (!uuid.test(match[1]!)) throw new RequestError('Invalid trip id');
  return { route: method === 'GET' ? 'get' : 'update', tripId: match[1]!.toLowerCase() };
}

function planPolicyRequest(
  body: RpcMessage,
  actorUserId: string,
  tripId: string,
  operationId: string,
): RpcMessage {
  onlyKeys(body, ['policy', 'editor_member_ids', 'expected_membership_revision']);
  if (!Object.hasOwn(body, 'policy') || !Object.hasOwn(body, 'editor_member_ids')) {
    throw new RequestError('Missing plan policy fields');
  }
  if (!Object.hasOwn(body, 'expected_membership_revision')) {
    throw new RequestError('Missing membership revision');
  }
  const policy = body.policy;
  if (typeof policy !== 'string' || planPolicyValues[policy] === undefined) {
    throw new RequestError('Invalid plan policy');
  }
  if (!Array.isArray(body.editor_member_ids)) throw new RequestError('Invalid editor list');
  const editorMemberIds = body.editor_member_ids.map((value) => {
    if (typeof value !== 'string' || !uuid.test(value)) {
      throw new RequestError('Invalid editor member id');
    }
    return value.toLowerCase();
  });
  if (new Set(editorMemberIds).size !== editorMemberIds.length) {
    throw new RequestError('Duplicate editor member id');
  }
  editorMemberIds.sort();
  if (policy !== 'SELECTED_MEMBERS' && editorMemberIds.length > 0) {
    throw new RequestError('Editor list requires SELECTED_MEMBERS');
  }
  if (
    !Number.isSafeInteger(body.expected_membership_revision) ||
    Number(body.expected_membership_revision) < 1 ||
    Number(body.expected_membership_revision) > 2_147_483_647
  ) {
    throw new RequestError('Invalid membership revision');
  }
  return {
    operation_id: operationId,
    actor_user_id: actorUserId,
    trip_id: tripId,
    policy: planPolicyValues[policy],
    editor_member_ids: editorMemberIds,
    expected_membership_revision: body.expected_membership_revision,
  };
}

function createRequest(body: RpcMessage, actorUserId: string, headerKey?: string): RpcMessage {
  onlyKeys(body, [
    'name',
    'description',
    'start_at',
    'end_at',
    'timezone',
    'client_request_id',
    'budget_amount',
    'pending_destinations',
  ]);
  const pending =
    body.pending_destinations === undefined ? [] : destinationNames(body.pending_destinations);
  if (
    body.budget_amount !== undefined &&
    (typeof body.budget_amount !== 'string' || !/^[1-9][0-9]{0,11}$/.test(body.budget_amount))
  )
    throw new RequestError('Invalid budget');
  if (typeof body.name !== 'string') throw new RequestError('Invalid name');
  const name = body.name.trim();
  if (name.length < 1 || name.length > 200) throw new RequestError('Invalid name');
  if (typeof body.client_request_id !== 'string' || !uuid.test(body.client_request_id))
    throw new RequestError('Invalid client_request_id');
  const operationId = body.client_request_id.toLowerCase();
  if (headerKey && headerKey !== operationId) throw new RequestError('Idempotency keys differ');
  if (body.description !== undefined && typeof body.description !== 'string')
    throw new RequestError('Invalid description');
  const timezone = body.timezone ?? 'Asia/Ho_Chi_Minh';
  if (!validTimezone(timezone)) throw new RequestError('Invalid timezone');
  const startAt = parseTimestamp(body.start_at);
  const endAt = parseTimestamp(body.end_at);
  if (
    BigInt(endAt.seconds) * 1_000_000_000n + BigInt(endAt.nanos) <=
    BigInt(startAt.seconds) * 1_000_000_000n + BigInt(startAt.nanos)
  ) {
    throw new RequestError('Invalid date range');
  }
  return {
    operation_id: operationId,
    actor_user_id: actorUserId,
    name,
    start_at: startAt,
    end_at: endAt,
    timezone,
    ...(typeof body.description === 'string' ? { description: body.description } : {}),
    ...(typeof body.budget_amount === 'string' ? { budget_amount: body.budget_amount } : {}),
    ...(pending.length ? { pending_destinations: pending } : {}),
  };
}

function updateRequest(
  body: RpcMessage,
  actorUserId: string,
  tripId: string,
  operationId: string,
): RpcMessage {
  onlyKeys(body, [
    'name',
    'description',
    'public_description',
    'expected_plan_version',
    'expected_export_revision',
    'start_at',
    'end_at',
    'timezone',
    'budget_amount',
  ]);
  const updatable = [
    'name',
    'description',
    'public_description',
    'start_at',
    'end_at',
    'timezone',
    'budget_amount',
  ];
  if (!updatable.some((key) => Object.hasOwn(body, key))) throw new RequestError('Missing update');
  if (
    !Number.isSafeInteger(body.expected_plan_version) ||
    Number(body.expected_plan_version) < 1 ||
    Number(body.expected_plan_version) > 2_147_483_647
  )
    throw new RequestError('Invalid plan revision');
  if (
    !Number.isSafeInteger(body.expected_export_revision) ||
    Number(body.expected_export_revision) < 1 ||
    Number(body.expected_export_revision) > 2_147_483_647
  )
    throw new RequestError('Invalid export revision');
  const request: RpcMessage = {
    operation_id: operationId,
    actor_user_id: actorUserId,
    trip_id: tripId,
    expected_plan_version: body.expected_plan_version,
    expected_export_revision: body.expected_export_revision,
  };
  if (Object.hasOwn(body, 'name')) {
    if (typeof body.name !== 'string') throw new RequestError('Invalid name');
    const name = body.name.trim();
    if (name.length < 1 || name.length > 200) throw new RequestError('Invalid name');
    request.name = name;
  }
  for (const field of ['description', 'public_description'] as const) {
    if (!Object.hasOwn(body, field)) continue;
    if (body[field] === null) request[field] = { clear: true };
    else if (typeof body[field] === 'string') request[field] = { value: body[field] };
    else throw new RequestError(`Invalid ${field}`);
  }
  if (Object.hasOwn(body, 'start_at')) request.start_at = parseTimestamp(body.start_at);
  if (Object.hasOwn(body, 'end_at')) request.end_at = parseTimestamp(body.end_at);
  if (Object.hasOwn(body, 'timezone')) {
    if (!validTimezone(body.timezone)) throw new RequestError('Invalid timezone');
    request.timezone = body.timezone;
  }
  if (Object.hasOwn(body, 'budget_amount')) {
    if (body.budget_amount === null) request.budget_amount = { clear: true };
    else if (
      typeof body.budget_amount === 'string' &&
      /^[1-9][0-9]{0,11}$/.test(body.budget_amount)
    )
      request.budget_amount = { value: body.budget_amount };
    else throw new RequestError('Invalid budget');
  }
  return request;
}

export class TripProxy {
  private readonly client: TripClient;

  constructor(private readonly validateSession: SessionValidator) {
    const target = process.env.TRIP_GRPC_TARGET ?? '127.0.0.1:3202';
    const secret = process.env.GATEWAY_TRIP_SECRET ?? '';
    if (!isInternalGrpcTarget(target) || secret.length < 32)
      throw new Error('Gateway Trip configuration invalid');
    if (productionTransportBlocked())
      throw new Error('Gateway Trip transport requires TLS in production');
    this.client = new TripClient(target, secret);
  }

  matches(request: IncomingMessage & { originalUrl?: string }): boolean {
    try {
      const path = new URL(request.originalUrl ?? request.url ?? '/', 'http://localhost').pathname;
      return path.startsWith('/api/v1/trips') || path === '/api/v1/me/trip-stats';
    } catch {
      return false;
    }
  }

  async handle(request: IncomingMessage & { originalUrl?: string }, response: ServerResponse) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    const method = request.method ?? '';
    let url: URL;
    let route: { route: Route; tripId?: string } | null;
    try {
      url = new URL(request.originalUrl ?? request.url ?? '/', 'http://localhost');
      route = routeFor(method, url.pathname);
    } catch (error) {
      if (error instanceof RequestError) return fail(response, 400, 'VALIDATION_FAILED');
      return fail(response, 404, 'RESOURCE_NOT_FOUND');
    }
    if (!route) return fail(response, 404, 'RESOURCE_NOT_FOUND');
    const write =
      route.route === 'create' ||
      route.route === 'update' ||
      route.route === 'planPolicy' ||
      route.route === 'saveDraft';

    const auth = await authenticate(request, response, this.validateSession, write);
    if (!auth) return;
    const { actorUserId, correlationId } = auth;

    try {
      let result: RpcMessage;
      if (route.route === 'create') {
        ensureQuery(url, []);
        const body = await requestBody(request);
        result = await this.client.createTrip(
          createRequest(body, actorUserId, idempotencyKey(request, false)),
          correlationId,
        );
        return json(response, 201, {
          data: projectTrip(result.trip),
          meta: { correlation_id: correlationId },
        });
      }
      if (route.route === 'list') {
        ensureQuery(url, ['limit', 'cursor', 'lifecycle', 'overlaps_from', 'overlaps_to']);
        const rawLimit = url.searchParams.get('limit');
        if (rawLimit !== null && !/^(?:[1-9]|[1-9]\d|100)$/.test(rawLimit))
          throw new RequestError('Invalid limit');
        const cursor = url.searchParams.get('cursor');
        if (cursor !== null && (cursor.length < 1 || cursor.length > 4096))
          throw new RequestError('Invalid cursor');
        const lifecycle = url.searchParams.get('lifecycle');
        if (lifecycle !== null && lifecycleValues[lifecycle] === undefined)
          throw new RequestError('Invalid lifecycle');
        result = await this.client.listTrips(
          {
            actor_user_id: actorUserId,
            limit: rawLimit === null ? 20 : Number(rawLimit),
            ...(cursor === null ? {} : { cursor }),
            ...(lifecycle === null ? {} : { lifecycle: lifecycleValues[lifecycle] }),
            ...tripOverlapFilter(url),
          },
          correlationId,
        );
        const items = result.items;
        if (items !== undefined && !Array.isArray(items)) throw new Error('Invalid Trip response');
        const nextCursor = result.next_cursor;
        if (nextCursor !== undefined && typeof nextCursor !== 'string')
          throw new Error('Invalid Trip response');
        return json(response, 200, {
          data: { items: (items ?? []).map(projectTrip), next_cursor: nextCursor ?? null },
          meta: { correlation_id: correlationId },
        });
      }
      if (route.route === 'get') {
        ensureQuery(url, []);
        result = await this.client.getTrip(
          { actor_user_id: actorUserId, trip_id: route.tripId },
          correlationId,
        );
        return json(response, 200, {
          data: projectTrip(result.trip),
          meta: { correlation_id: correlationId },
        });
      }
      const meta = { correlation_id: correlationId };
      const actor = { actor_user_id: actorUserId };
      if (route.route === 'stats') {
        ensureQuery(url, []);
        result = await this.client.call('GetTripStats', actor, correlationId);
        return json(response, 200, { data: projectStats(result), meta });
      }
      if (route.route === 'recap') {
        ensureQuery(url, []);
        const input = { ...actor, trip_id: route.tripId };
        result = await this.client.call('GetTripRecap', input, correlationId);
        return json(response, 200, { data: projectRecap(result), meta });
      }
      if (route.route === 'getDraft' || route.route === 'saveDraft') {
        ensureQuery(url, []);
        const save = route.route === 'saveDraft';
        const input = {
          ...(save ? draftRequest(await requestBody(request)) : {}),
          ...actor,
          trip_id: route.tripId,
        };
        result = await this.client.call(
          save ? 'SaveDestinationDraft' : 'GetDestinationDraft',
          input,
          correlationId,
        );
        return json(response, 200, { data: projectDraft(result.draft), meta });
      }
      if (route.route === 'getPlanPolicy') {
        ensureQuery(url, []);
        result = await this.client.call(
          'GetPlanPolicy',
          { actor_user_id: actorUserId, trip_id: route.tripId },
          correlationId,
        );
        return json(response, 200, {
          data: projectPlanPolicy(result.plan_policy),
          meta: { correlation_id: correlationId },
        });
      }
      if (route.route === 'planPolicy') {
        ensureQuery(url, []);
        const operationId = idempotencyKey(request, true)!;
        const body = await requestBody(request);
        result = await this.client.updatePlanPolicy(
          planPolicyRequest(body, actorUserId, route.tripId!, operationId),
          correlationId,
        );
        return json(response, 200, {
          data: projectPlanPolicy(result.plan_policy),
          meta: { correlation_id: correlationId },
        });
      }
      ensureQuery(url, []);
      const operationId = idempotencyKey(request, true)!;
      const body = await requestBody(request);
      result = await this.client.updateTrip(
        updateRequest(body, actorUserId, route.tripId!, operationId),
        correlationId,
      );
      return json(response, 200, {
        data: projectTrip(result.trip),
        meta: { correlation_id: correlationId },
      });
    } catch (cause) {
      if (cause instanceof RequestError) return fail(response, 400, 'VALIDATION_FAILED');
      return grpcFailure(response, cause, write);
    }
  }

  close() {
    this.client.close();
  }
}
