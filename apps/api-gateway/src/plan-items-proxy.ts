import type { IncomingMessage, ServerResponse } from 'node:http';
import { isInternalGrpcTarget } from '@wolfari/common';
import { TripClient } from './trip-client';
import {
  authenticate,
  ensureQuery,
  fail,
  grpcFailure,
  idempotencyKey,
  json,
  onlyKeys,
  record,
  requestBody,
  RequestError,
  responseRecord,
  uuid,
  type SessionValidator,
} from './trip-http';
import { projectLocation, projectPackingItem, projectPlanVersion } from './plan-proxy';

export function planItemRoute(method: string, path: string) {
  const match =
    /^\/api\/v1\/trips\/([^/]+)\/(packing-items|selected-locations)(?:\/([^/]+))?(?:\/(completion))?$/.exec(
      path,
    );
  if (!match) return null;
  const [, tripId, collection, itemId, completion] = match;
  if (!uuid.test(tripId!)) throw new RequestError('Invalid ID');
  // A named collection action, never a location UUID.
  if (collection === 'selected-locations' && itemId === 'order' && !completion) {
    return method === 'PUT'
      ? ({
          trip_id: tripId!.toLowerCase(),
          entity_type: 'SELECTED_LOCATION',
          action: 'REORDER',
        } as const)
      : null;
  }
  if (collection === 'packing-items' && itemId === 'batch' && !completion) {
    return method === 'POST'
      ? ({
          trip_id: tripId!.toLowerCase(),
          entity_type: 'PACKING_ITEM',
          action: 'CREATE_BATCH',
        } as const)
      : null;
  }
  if (itemId && !uuid.test(itemId)) throw new RequestError('Invalid ID');
  const entity_type = collection === 'selected-locations' ? 'SELECTED_LOCATION' : 'PACKING_ITEM';
  const action =
    !itemId && method === 'POST'
      ? 'CREATE'
      : itemId && completion && collection === 'packing-items' && method === 'PATCH'
        ? 'COMPLETE'
        : itemId && !completion && method === 'PATCH'
          ? 'UPDATE'
          : itemId && !completion && method === 'DELETE'
            ? 'DELETE'
            : null;
  return action
    ? ({
        trip_id: tripId!.toLowerCase(),
        item_id: itemId?.toLowerCase(),
        entity_type,
        action,
      } as const)
    : null;
}

export function locationOrder(body: Record<string, unknown>) {
  onlyKeys(body, ['expected_plan_version', 'location_ids']);
  const revision = body.expected_plan_version;
  if (
    typeof revision !== 'number' ||
    !Number.isInteger(revision) ||
    revision < 1 ||
    revision > 2147483647 ||
    !Array.isArray(body.location_ids) ||
    body.location_ids.length === 0 ||
    body.location_ids.some((id) => typeof id !== 'string' || !uuid.test(id))
  )
    throw new RequestError('Invalid location order');
  const ids = (body.location_ids as string[]).map((id) => id.toLowerCase());
  if (new Set(ids).size !== ids.length) throw new RequestError('Duplicate location ids');
  return { expected_plan_version: revision, location_ids: ids };
}

function expectedVersion(value: unknown): number {
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 2147483647)
    throw new RequestError('Invalid version');
  return Number(value);
}
/** Trip validates each item and answers with the position of the first wrong one. */
export function packingBatch(body: Record<string, unknown>) {
  onlyKeys(body, ['expected_plan_version', 'items']);
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 50)
    throw new RequestError('Invalid items');
  return {
    expected_plan_version: expectedVersion(body.expected_plan_version),
    items_json: JSON.stringify(body.items),
  };
}
/** Trip sends item rows as JSON: string enums and ISO times, unlike the protobuf Plan. */
function packingItemJson(value: unknown, tripId: string) {
  const item = responseRecord(value);
  if (item.trip_id !== tripId) throw new Error('Invalid Plan item response');
  return {
    ...projectPackingItem({
      ...item,
      source: ({ MANUAL: 1, PROVIDER: 2, DSS: 3 } as Record<string, number>)[String(item.source)],
      status: item.status === 'COMPLETED' ? 2 : 1,
      due_at: undefined,
      completed_at: undefined,
    }),
    due_at: item.due_at ?? null,
    completed_at: item.completed_at ?? null,
  };
}

export class PlanItemsProxy {
  private readonly client: TripClient;
  /**
   * A place picked from Places search arrives as a server-signed snapshot instead of free
   * fields; Trip verifies the signature and deduplicates by provider ID. The response keeps the
   * same envelope as a manual save; clients reload the Plan for the full location row.
   */
  private async saveSignedSelection(
    tripId: string,
    body: Record<string, unknown>,
    request: IncomingMessage,
    response: ServerResponse,
    auth: { actorUserId: string; correlationId: string },
  ) {
    onlyKeys(body, ['expected_plan_version', 'selection_token']);
    const revision = body.expected_plan_version;
    if (
      typeof revision !== 'number' ||
      !Number.isInteger(revision) ||
      revision < 1 ||
      revision > 2147483647
    )
      throw new RequestError('Invalid version');
    const token = body.selection_token;
    if (typeof token !== 'string' || !token || token.length > 16000)
      throw new RequestError('Invalid selection');
    const result = await this.client.call(
      'SaveSelectedLocation',
      {
        operation_id: idempotencyKey(request, true),
        actor_user_id: auth.actorUserId,
        trip_id: tripId,
        expected_plan_version: revision,
        selection_token: token,
      },
      auth.correlationId,
    );
    const version = projectPlanVersion(result.version);
    const id = String(result.location_id ?? '');
    if (!uuid.test(id)) throw new Error('Invalid location response');
    json(response, 201, {
      data: { id, location_id: id, ...version },
      meta: { correlation_id: auth.correlationId, export_revision: version.export_revision },
    });
  }
  constructor(private readonly validateSession: SessionValidator) {
    const target = process.env.TRIP_GRPC_TARGET ?? '127.0.0.1:3202',
      secret = process.env.GATEWAY_TRIP_SECRET ?? '';
    if (!isInternalGrpcTarget(target) || secret.length < 32)
      throw new Error('Gateway Trip configuration invalid');
    this.client = new TripClient(target, secret);
  }
  matches(request: IncomingMessage & { originalUrl?: string }) {
    return /^\/api\/v1\/trips\/[^/]+\/(packing-items|selected-locations)(?:\/|$)/.test(
      new URL(request.originalUrl ?? request.url ?? '/', 'http://localhost').pathname,
    );
  }
  async handle(request: IncomingMessage & { originalUrl?: string }, response: ServerResponse) {
    response.setHeader('Cache-Control', 'no-store');
    const url = new URL(request.originalUrl ?? request.url ?? '/', 'http://localhost');
    try {
      const route = planItemRoute(request.method ?? '', url.pathname);
      if (!route) return fail(response, 404, 'RESOURCE_NOT_FOUND');
      const auth = await authenticate(request, response, this.validateSession, true);
      if (!auth) return;
      ensureQuery(url, []);
      const body = record(await requestBody(request));
      if (route.action === 'REORDER') {
        const input = locationOrder(body);
        const result = await this.client.call(
          'ReorderSelectedLocations',
          {
            ...input,
            trip_id: route.trip_id,
            operation_id: idempotencyKey(request, true),
            actor_user_id: auth.actorUserId,
          },
          auth.correlationId,
        );
        const data = projectPlanVersion(result.version);
        if (data.trip_id !== route.trip_id) throw new Error('Invalid location order response');
        return json(response, 200, {
          data,
          meta: { correlation_id: auth.correlationId, export_revision: data.export_revision },
        });
      }
      if (route.action === 'CREATE_BATCH') {
        const result = await this.client.call(
          'CreatePackingItems',
          {
            ...packingBatch(body),
            trip_id: route.trip_id,
            operation_id: idempotencyKey(request, true),
            actor_user_id: auth.actorUserId,
          },
          auth.correlationId,
        );
        const version = projectPlanVersion(result.version);
        const items: unknown = JSON.parse(String(result.items_json));
        if (version.trip_id !== route.trip_id || !Array.isArray(items))
          throw new Error('Invalid packing batch response');
        return json(response, 201, {
          data: { ...version, items: items.map((item) => packingItemJson(item, route.trip_id)) },
          meta: { correlation_id: auth.correlationId, export_revision: version.export_revision },
        });
      }
      if (
        route.entity_type === 'SELECTED_LOCATION' &&
        route.action === 'CREATE' &&
        Object.hasOwn(body, 'selection_token')
      )
        return await this.saveSignedSelection(route.trip_id, body, request, response, auth);
      const fields =
        route.action === 'DELETE'
          ? []
          : route.action === 'COMPLETE'
            ? ['status']
            : route.entity_type === 'SELECTED_LOCATION'
              ? ['name', 'address', 'latitude', 'longitude', 'attribution']
              : ['name', 'quantity', 'unit', 'note', 'category', 'assigned_member_id', 'additional_member_ids', 'due_at'];
      onlyKeys(body, ['expected_plan_version', ...fields]);
      const revision = expectedVersion(body.expected_plan_version);
      const values = Object.fromEntries(
        fields.filter((key) => Object.hasOwn(body, key)).map((key) => [key, body[key]]),
      );
      const result = await this.client.call(
        'MutatePlanItem',
        {
          ...route,
          operation_id: idempotencyKey(request, true),
          actor_user_id: auth.actorUserId,
          expected_plan_version: revision,
          fields_json: JSON.stringify(values),
        },
        auth.correlationId,
      );
      const version = projectPlanVersion(result.version);
      // Trip has already validated and projected these rows; keep the public DTO allowlist here too.
      const item =
        result.item_json === undefined
          ? undefined
          : responseRecord(JSON.parse(String(result.item_json)));
      // JSON fields contain public string enums, unlike the protobuf Plan projection.
      const enumRow = item
        ? {
            ...item,
            scope_type: ({ TRIP: 1, DAY: 2, ACTIVITY: 3 } as Record<string, number>)[
              String(item.scope_type)
            ],
            source: ({ MANUAL: 1, PROVIDER: 2, DSS: 3 } as Record<string, number>)[
              String(item.source)
            ],
          }
        : undefined;
      if (item && (item.trip_id !== route.trip_id || (route.item_id && item.id !== route.item_id)))
        throw new Error('Invalid Plan item response');
      const data =
        route.action === 'DELETE'
          ? { ...version, deleted: true }
          : route.entity_type === 'SELECTED_LOCATION'
            ? {
                ...projectLocation({
                  ...enumRow,
                  metadata_json: JSON.stringify(item?.metadata ?? {}),
                  fetched_at: undefined,
                  planning_facts_json: item?.planning_facts
                    ? JSON.stringify(item.planning_facts)
                    : undefined,
                  opening_hours_json: JSON.stringify(item?.opening_hours ?? null),
                }),
                fetched_at: item?.fetched_at ?? null,
              }
            : {
                ...packingItemJson(item, route.trip_id),
                // An edit that made a finished item needed again; the client should say so.
                ...(route.action === 'UPDATE' ? { reopened: result.reopened === true } : {}),
              };
      json(response, route.action === 'CREATE' ? 201 : 200, {
        data,
        meta: { correlation_id: auth.correlationId, export_revision: version.export_revision },
      });
    } catch (error) {
      if (error instanceof RequestError) return fail(response, 400, 'VALIDATION_FAILED');
      return grpcFailure(response, error, true);
    }
  }
  close() {
    this.client.close();
  }
}
