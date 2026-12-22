import { isInternalGrpcTarget, productionTransportBlocked } from '@wolfari/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { TripClient } from './trip-client';
import { DressCodeImageHttp, dressImageRoute } from './dress-code-image-http';
import { TripCoverHttp, tripCoverRoute } from './trip-cover-http';
import { projectTrip } from './trip-proxy';
import { isCalendarDate } from '@wolfari/common';
import {
  authenticate,
  ensureQuery,
  enumValue,
  fail,
  grpcFailure,
  idempotencyKey,
  json,
  onlyKeys,
  optionalString,
  parseTimestamp,
  requestBody,
  RequestError,
  requiredInteger,
  requiredString,
  responseRecord,
  timestampToIso,
  uuid,
  type RpcMessage,
  type SessionValidator,
} from './trip-http';

type DressKind = 'dress-list' | 'dress-create' | 'dress-update' | 'dress-delete';
type Route = {
  kind: 'get' | 'conflicts' | 'create' | 'update' | 'delete' | 'reorder' | 'completion' | DressKind;
  tripId: string;
  activityId?: string;
  dressCodeId?: string;
};
/** Server features a client may rely on; absent keys mean the write is not offered yet. */
export const PLAN_CAPABILITIES = {
  dress_codes_write: false,
  packing_write: true,
  locations_write: true,
} as const;
const scopeNumbers: Record<string, number> = { TRIP: 1, DAY: 2, ACTIVITY: 3 };
const DRESS_TEXT_MAX = 10_000;
const statuses = { 1: 'TODO', 2: 'COMPLETED' };
const sources = { 1: 'MANUAL', 2: 'PROVIDER', 3: 'DSS' };
const scopes = { 1: 'TRIP', 2: 'DAY', 3: 'ACTIVITY' };
function dressRoute(method: string, path: string): Route | null | undefined {
  const match = /^\/api\/v1\/trips\/([^/]+)\/dress-codes(?:\/([^/]+))?$/.exec(path);
  if (!match) return undefined;
  const [, tripId, id] = match;
  const kind: DressKind | null = !id
    ? method === 'GET'
      ? 'dress-list'
      : method === 'POST'
        ? 'dress-create'
        : null
    : method === 'PATCH'
      ? 'dress-update'
      : method === 'DELETE'
        ? 'dress-delete'
        : null;
  if (!kind) return null;
  if (!uuid.test(tripId!)) throw new RequestError('Invalid trip id');
  if (id && !uuid.test(id)) throw new RequestError('Invalid dress code id');
  return { kind, tripId: tripId!.toLowerCase(), ...(id ? { dressCodeId: id.toLowerCase() } : {}) };
}
export function planRoute(method: string, path: string): Route | null {
  const dress = dressRoute(method, path);
  if (dress !== undefined) return dress;
  const match =
    /^\/api\/v1\/trips\/([^/]+)\/(plan|activities)(?:\/([^/]+))?(?:\/(completion))?$/.exec(path);
  if (!match) return null;
  const [, tripId, group, part, completion] = match;
  let kind: Route['kind'];
  if (group === 'plan' && !part && method === 'GET') kind = 'get';
  else if (group === 'plan' && part === 'conflicts' && !completion && method === 'GET')
    kind = 'conflicts';
  else if (group === 'activities' && !part && method === 'POST') kind = 'create';
  else if (group === 'activities' && part === 'order' && !completion && method === 'PUT')
    kind = 'reorder';
  else if (group === 'activities' && part && part !== 'order' && completion && method === 'PATCH')
    kind = 'completion';
  else if (group === 'activities' && part && part !== 'order' && !completion && method === 'PATCH')
    kind = 'update';
  else if (group === 'activities' && part && part !== 'order' && !completion && method === 'DELETE')
    kind = 'delete';
  else return null;
  if (!uuid.test(tripId!)) throw new RequestError('Invalid trip id');
  const activityId = ['update', 'delete', 'completion'].includes(kind) ? part : undefined;
  if (activityId && !uuid.test(activityId)) throw new RequestError('Invalid activity id');
  return {
    kind,
    tripId: tripId!.toLowerCase(),
    ...(activityId ? { activityId: activityId.toLowerCase() } : {}),
  };
}
export function nonNegativeInteger(value: unknown): number {
  const number = value ?? 0;
  if (!Number.isInteger(number) || Number(number) < 0) throw new Error('Invalid Plan response');
  return Number(number);
}
const optionalTime = (value: unknown) =>
  value === undefined || value === null ? null : timestampToIso(value);
const bool = (value: unknown) => {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new Error('Invalid Plan permission');
  return value;
};
function list(value: unknown): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Invalid Plan list');
  return value;
}
function calendarDateProjection(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!isCalendarDate(value)) throw new Error('Invalid activity date');
  return value;
}
export function projectActivity(value: unknown) {
  const row = responseRecord(value);
  return {
    id: requiredString(row.id),
    trip_id: requiredString(row.trip_id),
    title: requiredString(row.title),
    description: optionalString(row.description),
    public_description: optionalString(row.public_description),
    activity_type: requiredString(row.activity_type),
    selected_location_id: optionalString(row.selected_location_id),
    starts_at: optionalTime(row.starts_at),
    ends_at: optionalTime(row.ends_at),
    scheduled_date: calendarDateProjection(row.scheduled_date),
    position: nonNegativeInteger(row.position),
    status: enumValue(row.status, statuses),
    source: enumValue(row.source, sources),
    completed_by_user_id: optionalString(row.completed_by_user_id),
    completed_at: optionalTime(row.completed_at),
    created_by_user_id: requiredString(row.created_by_user_id),
    plan_version: requiredInteger(row.plan_version),
  };
}
export function projectLocation(value: unknown) {
  const row = responseRecord(value);
  return {
    id: requiredString(row.id),
    trip_id: requiredString(row.trip_id),
    name: requiredString(row.name),
    address: optionalString(row.address),
    latitude: optionalString(row.latitude),
    longitude: optionalString(row.longitude),
    provider: optionalString(row.provider),
    provider_place_id: optionalString(row.provider_place_id),
    source: enumValue(row.source, sources),
    fetched_at: optionalTime(row.fetched_at),
    metadata: responseRecord(JSON.parse(requiredString(row.metadata_json))),
    ...(row.planning_facts_json
      ? { planning_facts: responseRecord(JSON.parse(requiredString(row.planning_facts_json))) }
      : {}),
    opening_hours:
      row.opening_hours_json === undefined
        ? null
        : (JSON.parse(requiredString(row.opening_hours_json)) as unknown),
    plan_version: requiredInteger(row.plan_version),
    ...(row.category === undefined || row.category === null
      ? {}
      : { category: requiredString(row.category) }),
  };
}
function projectDayAnchor(value: unknown) {
  const row = responseRecord(value);
  return {
    plan_date: calendarDateProjection(requiredString(row.plan_date)),
    source: optionalString(row.source),
    selected_location_id: optionalString(row.selected_location_id),
    activity_id: optionalString(row.activity_id),
    arrival_location_id: optionalString(row.arrival_location_id),
    missing_reason: optionalString(row.missing_reason),
  };
}
export function projectDressCode(value: unknown) {
  const row = responseRecord(value);
  return {
    id: requiredString(row.id),
    trip_id: requiredString(row.trip_id),
    scope_type: enumValue(row.scope_type, scopes),
    plan_date: optionalString(row.plan_date),
    activity_id: optionalString(row.activity_id),
    label: requiredString(row.label),
    description: optionalString(row.description),
    public_description: optionalString(row.public_description),
    source: enumValue(row.source, sources),
    plan_version: requiredInteger(row.plan_version),
    ...(row.reference_image_available === true ? { reference_image_available: true } : {}),
  };
}
export function projectPackingItem(value: unknown) {
  const row = responseRecord(value);
  return {
    id: requiredString(row.id),
    trip_id: requiredString(row.trip_id),
    name: requiredString(row.name),
    quantity: requiredString(row.quantity),
    unit: optionalString(row.unit),
    note: optionalString(row.note),
    category: optionalString(row.category),
    assigned_member_id: optionalString(row.assigned_member_id),
    due_at: optionalTime(row.due_at),
    status: enumValue(row.status, statuses),
    source: enumValue(row.source, sources),
    completed_by_user_id: optionalString(row.completed_by_user_id),
    completed_at: optionalTime(row.completed_at),
    plan_version: requiredInteger(row.plan_version),
    // Absent from an older Trip service or receipt: unknown, not "no".
    ...(typeof row.can_change_completion === 'boolean'
      ? { can_change_completion: row.can_change_completion }
      : {}),
  };
}
export function projectPlanVersion(value: unknown) {
  const row = responseRecord(value);
  return {
    trip_id: requiredString(row.trip_id),
    plan_version: requiredInteger(row.plan_version),
    export_revision: requiredInteger(row.export_revision),
  };
}
export function projectPlan(value: unknown) {
  const row = responseRecord(value),
    permissions = responseRecord(row.permissions ?? {});
  return {
    ...projectPlanVersion(row),
    activities: list(row.activities).map(projectActivity),
    selected_locations: list(row.selected_locations).map(projectLocation),
    dress_codes: list(row.dress_codes).map(projectDressCode),
    packing_items: list(row.packing_items).map(projectPackingItem),
    // Absent from a Trip version that does not compute them, which is not "no anchor".
    ...(row.day_anchors ? { day_anchors: list(row.day_anchors).map(projectDayAnchor) } : {}),
    permissions: {
      can_read: bool(permissions.can_read),
      can_edit: bool(permissions.can_edit),
      can_complete: bool(permissions.can_complete),
    },
    capabilities: {
      ...PLAN_CAPABILITIES,
      ...(row.locations_reorder === true ? { locations_reorder: true } : {}),
      dress_codes_write: row.dress_codes_write === true,
      ...(row.dress_code_images_write === true ? { dress_code_images_write: true } : {}),
    },
    ...(typeof row.effective_dresscode_json === 'string' && row.effective_dresscode_json
      ? { effective_dresscode: responseRecord(JSON.parse(row.effective_dresscode_json)) }
      : {}),
  };
}
const TRAVEL_MODES = ['DRIVING', 'WALKING', 'CYCLING'];
function projectTravelCoverage(value: unknown) {
  const row = responseRecord(value);
  return {
    travel_mode: requiredString(row.travel_mode),
    total_legs: nonNegativeInteger(row.total_legs),
    checked_legs: nonNegativeInteger(row.checked_legs),
    unchecked_legs: nonNegativeInteger(row.unchecked_legs),
    unchecked: list(row.unchecked).map((raw) => {
      const leg = responseRecord(raw);
      return {
        from_activity_id: requiredString(leg.from_activity_id),
        to_activity_id: requiredString(leg.to_activity_id),
        plan_date: calendarDateProjection(requiredString(leg.plan_date)),
        gap_seconds: nonNegativeInteger(leg.gap_seconds),
        reason: requiredString(leg.reason),
      };
    }),
  };
}
export function projectPlanConflicts(row: RpcMessage) {
  const kinds = ['OVERLAP', 'TIGHT_TRANSFER', 'LONG_DAY', 'PAST_MIDNIGHT'];
  const seconds = (value: unknown) => (value === undefined ? null : nonNegativeInteger(value));
  return {
    plan_version: requiredInteger(row.plan_version),
    travel_checked: bool(row.travel_checked),
    ...(row.travel_coverage ? { travel_coverage: projectTravelCoverage(row.travel_coverage) } : {}),
    items: list(row.items).map((raw) => {
      const item = responseRecord(raw);
      const kind = requiredString(item.kind);
      const plan_date = calendarDateProjection(item.plan_date);
      const activity_ids = list(item.activity_ids).map(requiredString);
      if (
        !kinds.includes(kind) ||
        !plan_date ||
        !activity_ids.length ||
        activity_ids.some((id) => !uuid.test(id))
      )
        throw new Error('Invalid Plan conflict');
      return {
        kind,
        plan_date,
        activity_ids,
        overlap_seconds: seconds(item.overlap_seconds),
        gap_seconds: seconds(item.gap_seconds),
        travel_seconds: seconds(item.travel_seconds),
        planned_seconds: seconds(item.planned_seconds),
      };
    }),
  };
}
function revision(value: unknown): number {
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 2_147_483_647)
    throw new RequestError('Invalid plan revision');
  return Number(value);
}
export function planRequest(
  route: Route,
  body: RpcMessage,
  actorId: string,
  operationId: string,
): RpcMessage {
  const request: RpcMessage = {
    operation_id: operationId,
    actor_user_id: actorId,
    trip_id: route.tripId,
    expected_plan_version: revision(body.expected_plan_version),
  };
  if (route.activityId) request.activity_id = route.activityId;
  if (route.kind === 'delete') {
    onlyKeys(body, ['expected_plan_version', 'confirmed']);
    if (body.confirmed !== true) throw new RequestError('Deletion requires confirmation');
    return { ...request, confirmed: true };
  }
  if (route.kind === 'reorder') {
    onlyKeys(body, ['expected_plan_version', 'activity_ids']);
    if (
      !Array.isArray(body.activity_ids) ||
      body.activity_ids.some((id) => typeof id !== 'string' || !uuid.test(id))
    )
      throw new RequestError('Invalid activity ids');
    const ids = (body.activity_ids as string[]).map((id) => id.toLowerCase());
    if (new Set(ids).size !== ids.length) throw new RequestError('Duplicate activity ids');
    return { ...request, activity_ids: ids };
  }
  if (route.kind === 'completion') {
    onlyKeys(body, ['expected_plan_version', 'status']);
    if (body.status !== 'TODO' && body.status !== 'COMPLETED')
      throw new RequestError('Invalid status');
    return { ...request, status: body.status === 'TODO' ? 1 : 2 };
  }
  onlyKeys(body, [
    'expected_plan_version',
    'title',
    'activity_type',
    'description',
    'public_description',
    'selected_location_id',
    'starts_at',
    'ends_at',
    'scheduled_date',
    'position',
  ]);
  const create = route.kind === 'create';
  if (!create && Object.keys(body).length < 2) throw new RequestError('Missing update');
  for (const [key, max] of [
    ['title', 255],
    ['activity_type', 40],
  ] as const) {
    if (!create && !Object.hasOwn(body, key)) continue;
    if (typeof body[key] !== 'string' || !body[key].trim() || body[key].trim().length > max)
      throw new RequestError(`Invalid ${key}`);
    request[key] = body[key].trim();
  }
  if (create || Object.hasOwn(body, 'position')) {
    if (
      !Number.isInteger(body.position) ||
      Number(body.position) < 0 ||
      Number(body.position) > 2_147_483_647
    )
      throw new RequestError('Invalid position');
    request.position = body.position;
  }
  for (const key of [
    'description',
    'public_description',
    'selected_location_id',
    'starts_at',
    'ends_at',
    'scheduled_date',
  ] as const) {
    if (!Object.hasOwn(body, key)) continue;
    const value = body[key];
    if (value === null) {
      if (!create) request[key] = { clear: true };
      continue;
    }
    if (typeof value !== 'string') throw new RequestError(`Invalid ${key}`);
    if (key === 'selected_location_id' && !uuid.test(value))
      throw new RequestError('Invalid location id');
    if (key === 'scheduled_date' && !isCalendarDate(value))
      throw new RequestError('Invalid calendar date');
    const normalized =
      key === 'starts_at' || key === 'ends_at'
        ? parseTimestamp(value)
        : key === 'selected_location_id'
          ? value.toLowerCase()
          : value;
    request[key] = create ? normalized : { value: normalized };
  }
  return request;
}
/** API051-053. Null clears an optional field on PATCH and is the same as omission on POST. */
export function dressCodeRequest(
  route: Route,
  body: RpcMessage,
  actorId: string,
  operationId: string,
): RpcMessage {
  const request: RpcMessage = {
    operation_id: operationId,
    actor_user_id: actorId,
    trip_id: route.tripId,
    expected_plan_version: revision(body.expected_plan_version),
  };
  if (route.dressCodeId) request.dress_code_id = route.dressCodeId;
  if (route.kind === 'dress-delete') {
    onlyKeys(body, ['expected_plan_version']);
    return request;
  }
  onlyKeys(body, [
    'expected_plan_version',
    'scope_type',
    'plan_date',
    'activity_id',
    'label',
    'description',
    'public_description',
    'reference_image_id',
  ]);
  const create = route.kind === 'dress-create';
  if (!create && Object.keys(body).length < 2) throw new RequestError('Missing update');
  if (create || Object.hasOwn(body, 'scope_type')) {
    const scope = typeof body.scope_type === 'string' ? scopeNumbers[body.scope_type] : undefined;
    if (!scope) throw new RequestError('Invalid scope_type');
    request.scope_type = scope;
  }
  if (create || Object.hasOwn(body, 'label')) {
    if (typeof body.label !== 'string' || !body.label.trim() || [...body.label.trim()].length > 100)
      throw new RequestError('Invalid label');
    request.label = body.label.trim();
  }
  for (const key of [
    'description',
    'public_description',
    'plan_date',
    'activity_id',
    'reference_image_id',
  ] as const) {
    if (!Object.hasOwn(body, key)) continue;
    const value = body[key];
    if (value === null) {
      if (!create) request[key] = { clear: true };
      continue;
    }
    if (typeof value !== 'string') throw new RequestError(`Invalid ${key}`);
    if (key === 'plan_date' && !isCalendarDate(value)) throw new RequestError('Invalid plan_date');
    if ((key === 'activity_id' || key === 'reference_image_id') && !uuid.test(value))
      throw new RequestError('Invalid activity id');
    if (
      (key === 'description' || key === 'public_description') &&
      [...value].length > DRESS_TEXT_MAX
    )
      throw new RequestError(`Invalid ${key}`);
    const normalized =
      key === 'activity_id' || key === 'reference_image_id' ? value.toLowerCase() : value;
    request[key] = create ? normalized : { value: normalized };
  }
  return request;
}
export class PlanProxy {
  private readonly client: TripClient;
  private readonly images: DressCodeImageHttp;
  private readonly covers: TripCoverHttp;
  constructor(private readonly validateSession: SessionValidator) {
    const target = process.env.TRIP_GRPC_TARGET ?? '127.0.0.1:3202',
      secret = process.env.GATEWAY_TRIP_SECRET ?? '';
    if (!isInternalGrpcTarget(target) || secret.length < 32)
      throw new Error('Gateway Trip configuration invalid');
    if (productionTransportBlocked())
      throw new Error('Gateway Trip transport requires TLS in production');
    this.client = new TripClient(target, secret);
    this.images = new DressCodeImageHttp(validateSession, this.client);
    this.covers = new TripCoverHttp(validateSession, this.client, projectTrip);
  }
  matches(request: IncomingMessage & { originalUrl?: string }): boolean {
    try {
      return /^\/api\/v1\/trips\/[^/]+\/(plan|activities|dress-codes|dress-code-images|cover)(\/.*)?$/.test(
        new URL(request.originalUrl ?? request.url ?? '/', 'http://localhost').pathname,
      );
    } catch {
      return false;
    }
  }
  async handle(request: IncomingMessage & { originalUrl?: string }, response: ServerResponse) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    let route: Route | null, url: URL;
    try {
      url = new URL(request.originalUrl ?? request.url ?? '/', 'http://localhost');
      const imageRoute = dressImageRoute(url.pathname);
      if (imageRoute) return this.images.handle(request, response, url, imageRoute);
      const coverTrip = tripCoverRoute(url.pathname);
      if (coverTrip) return this.covers.handle(request, response, url, coverTrip);
      route = planRoute(request.method ?? '', url.pathname);
    } catch (error) {
      return fail(
        response,
        error instanceof RequestError ? 400 : 404,
        error instanceof RequestError ? 'VALIDATION_FAILED' : 'RESOURCE_NOT_FOUND',
      );
    }
    if (!route) return fail(response, 404, 'RESOURCE_NOT_FOUND');
    const read = route.kind === 'get' || route.kind === 'conflicts' || route.kind === 'dress-list';
    const auth = await authenticate(request, response, this.validateSession, !read);
    if (!auth) return;
    try {
      ensureQuery(url, route.kind === 'conflicts' ? ['travel_mode'] : []);
      if (route.kind === 'conflicts') {
        const travelMode = url.searchParams.get('travel_mode');
        if (travelMode !== null && !TRAVEL_MODES.includes(travelMode))
          throw new RequestError('Invalid travel mode');
        if (response.destroyed) return;
        const controller = new AbortController();
        const cancel = () => controller.abort();
        response.once('close', cancel);
        try {
          const result = await this.client.call(
            'GetPlanConflicts',
            {
              actor_user_id: auth.actorUserId,
              trip_id: route.tripId,
              ...(travelMode === null ? {} : { travel_mode: travelMode }),
            },
            auth.correlationId,
            controller.signal,
          );
          return json(response, 200, {
            data: projectPlanConflicts(result),
            meta: { correlation_id: auth.correlationId },
          });
        } finally {
          response.removeListener('close', cancel);
        }
      }
      if (route.kind === 'get') {
        const result = await this.client.getPlan(
          { actor_user_id: auth.actorUserId, trip_id: route.tripId },
          auth.correlationId,
        );
        const data = projectPlan(result.plan);
        return json(response, 200, {
          data,
          meta: { correlation_id: auth.correlationId, export_revision: data.export_revision },
        });
      }
      if (route.kind === 'dress-list') {
        // API050: the Plan snapshot is the single read model, so the list is one complete page.
        const result = await this.client.getPlan(
          { actor_user_id: auth.actorUserId, trip_id: route.tripId },
          auth.correlationId,
        );
        const data = projectPlan(result.plan);
        return json(response, 200, {
          data: { items: data.dress_codes, next_cursor: null },
          meta: { correlation_id: auth.correlationId, export_revision: data.export_revision },
        });
      }
      if (
        route.kind === 'dress-create' ||
        route.kind === 'dress-update' ||
        route.kind === 'dress-delete'
      ) {
        const dressInput = dressCodeRequest(
          route,
          await requestBody(request),
          auth.actorUserId,
          idempotencyKey(request, true)!,
        );
        if (route.kind === 'dress-delete') {
          const version = projectPlanVersion(
            (await this.client.deleteDressCode(dressInput, auth.correlationId)).version,
          );
          return json(response, 200, {
            data: version,
            meta: { correlation_id: auth.correlationId, export_revision: version.export_revision },
          });
        }
        const saved = await this.client[
          route.kind === 'dress-create' ? 'createDressCode' : 'updateDressCode'
        ](dressInput, auth.correlationId);
        return json(response, route.kind === 'dress-create' ? 201 : 200, {
          data: projectDressCode(saved.dress_code),
          meta: {
            correlation_id: auth.correlationId,
            export_revision: requiredInteger(saved.export_revision),
          },
        });
      }
      const operationId = idempotencyKey(request, true)!;
      const input = planRequest(route, await requestBody(request), auth.actorUserId, operationId);
      const method = {
        create: 'createActivity',
        update: 'updateActivity',
        delete: 'deleteActivity',
        reorder: 'reorderActivities',
        completion: 'setActivityCompletion',
      } as const;
      const result = await this.client[method[route.kind]](input, auth.correlationId);
      const isVersion = route.kind === 'delete' || route.kind === 'reorder';
      const data = isVersion
        ? projectPlanVersion(result.version)
        : projectActivity(result.activity);
      const exportRevision = isVersion
        ? projectPlanVersion(result.version).export_revision
        : requiredInteger(result.export_revision);
      return json(response, route.kind === 'create' ? 201 : 200, {
        data,
        meta: { correlation_id: auth.correlationId, export_revision: exportRevision },
      });
    } catch (error) {
      if (error instanceof RequestError) return fail(response, 400, 'VALIDATION_FAILED');
      return grpcFailure(response, error, !read);
    }
  }
  close() {
    this.client.close();
  }
}
