import type { IncomingMessage, ServerResponse } from 'node:http';
import { CorrelationMiddleware } from '@wolfari/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlanItemsProxy, planItemRoute } from './plan-items-proxy';
import { TripClient } from './trip-client';
const root = '/api/v1/trips/10000000-0000-4000-8000-000000000001';
const id = '20000000-0000-4000-8000-000000000001';
describe('Plan collection Gateway routes', () => {
  it('maps supported actions and rejects methods that would change their meaning', () => {
    expect(planItemRoute('POST', root + '/selected-locations')).toMatchObject({
      entity_type: 'SELECTED_LOCATION',
      action: 'CREATE',
    });
    expect(planItemRoute('PATCH', root + '/packing-items/' + id + '/completion')).toMatchObject({
      entity_type: 'PACKING_ITEM',
      action: 'COMPLETE',
      item_id: id,
    });
    expect(planItemRoute('DELETE', root + '/packing-items/' + id)).toMatchObject({
      action: 'DELETE',
    });
    expect(planItemRoute('POST', root + '/dress-codes')).toBeNull();
    expect(planItemRoute('PATCH', root + '/packing-items')).toBeNull();
    expect(() => planItemRoute('POST', '/api/v1/trips/invalid/packing-items')).toThrow();
  });
});

describe('packing writes', () => {
  const trip = root.split('/').at(-1)!;
  const actor = '30000000-0000-4000-8000-000000000001';
  const operation = '40000000-0000-4000-8000-000000000001';
  const version = { trip_id: trip, plan_version: 5, export_revision: 8 };
  const row = {
    id,
    trip_id: trip,
    name: 'Lều',
    quantity: '3.00',
    unit: null,
    note: null,
    category: null,
    assigned_member_id: null,
    due_at: '2026-12-30T00:00:00.000Z',
    status: 'TODO',
    source: 'MANUAL',
    completed_by_user_id: null,
    completed_at: null,
    plan_version: 5,
    can_change_completion: false,
    internal: 'private',
  };
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  async function send(method: string, path: string, body: unknown, reply: unknown) {
    vi.stubEnv('TRIP_GRPC_TARGET', '127.0.0.1:3202');
    vi.stubEnv('GATEWAY_TRIP_SECRET', 't'.repeat(64));
    const proxy = new PlanItemsProxy(async () => ({ user_id: actor }));
    const rpc = vi.spyOn(TripClient.prototype, 'call');
    if ((reply as { details?: string }).details) rpc.mockRejectedValue(reply);
    else rpc.mockResolvedValue(reply as Record<string, unknown>);
    const request = {
      method,
      url: root + path,
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer fixture',
        'idempotency-key': operation,
      },
      body,
    } as unknown as IncomingMessage;
    const end = vi.fn();
    const response = { setHeader: vi.fn(), end } as unknown as ServerResponse;
    await new Promise<void>((resolve, reject) => {
      new CorrelationMiddleware().use(request, response, () => {
        proxy.handle(request, response).then(resolve, reject);
      });
    });
    proxy.close();
    return { rpc, status: response.statusCode, body: JSON.parse(end.mock.calls[0]![0]) };
  }

  it('reserves packing-items/batch for POST only', () => {
    expect(planItemRoute('POST', root + '/packing-items/batch')).toMatchObject({
      action: 'CREATE_BATCH',
      trip_id: trip,
    });
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE'])
      expect(planItemRoute(method, root + '/packing-items/batch')).toBeNull();
    expect(() => planItemRoute('POST', root + '/selected-locations/batch')).toThrow();
  });
  it('creates a batch in one call and returns allowlisted items', async () => {
    const items = [{ name: 'Lều', quantity: '3' }];
    const result = await send(
      'POST',
      '/packing-items/batch',
      { expected_plan_version: 4, items },
      { version, items_json: JSON.stringify([row]) },
    );
    expect(result.rpc).toHaveBeenCalledWith(
      'CreatePackingItems',
      {
        trip_id: trip,
        actor_user_id: actor,
        operation_id: operation,
        expected_plan_version: 4,
        items_json: JSON.stringify(items),
      },
      expect.any(String),
    );
    expect(result.status).toBe(201);
    const visible: Record<string, unknown> = { ...row };
    delete visible.internal;
    expect(result.body.data).toEqual({ ...version, items: [visible] });
  });
  it.each([[[]], [Array.from({ length: 51 }, () => ({ name: 'Lều' }))], ['Lều'], [undefined]])(
    'rejects an unusable list before calling Trip',
    async (items) => {
      const result = await send(
        'POST',
        '/packing-items/batch',
        { expected_plan_version: 4, items },
        {},
      );
      expect(result.status).toBe(400);
      expect(result.rpc).not.toHaveBeenCalled();
    },
  );
  it('tells the client which item was wrong, including the first one', async () => {
    const details = { reason: 'PACKING_ITEM_INVALID', item_index: 0, field: 'quantity' };
    const result = await send(
      'POST',
      '/packing-items/batch',
      { expected_plan_version: 4, items: [{ name: 'Lều', quantity: '0' }] },
      {
        details: JSON.stringify({
          code: 'VALIDATION_FAILED',
          details: { ...details, value: 'private' },
        }),
      },
    );
    expect(result).toMatchObject({ status: 400, body: { error: { code: 'VALIDATION_FAILED' } } });
    expect(result.body.error.details).toEqual(details);
  });
  it.each([
    [true, true],
    [undefined, false],
  ])('says whether an edit reopened the item (%s)', async (reopened, shown) => {
    const result = await send(
      'PATCH',
      '/packing-items/' + id,
      { expected_plan_version: 4, quantity: '3' },
      { version, item_json: JSON.stringify(row), reopened },
    );
    expect(result.body.data).toMatchObject({
      status: 'TODO',
      due_at: row.due_at,
      reopened: shown,
      can_change_completion: false,
    });
  });
});

describe('PUT selected-locations/order', () => {
  const trip = root.split('/').at(-1)!;
  const actor = '30000000-0000-4000-8000-000000000001';
  const operation = '40000000-0000-4000-8000-000000000001';
  const other = 'aa000000-0000-4000-8000-000000000002';
  const path = root + '/selected-locations/order';
  const order = { expected_plan_version: 4, location_ids: [other.toUpperCase(), id] };
  const version = { trip_id: trip, plan_version: 5, export_revision: 8 };

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function setup(
    options: {
      method?: string;
      url?: string;
      body?: unknown;
      key?: string | null;
      auth?: boolean;
    } = {},
  ) {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('TRIP_GRPC_TARGET', '127.0.0.1:3202');
    vi.stubEnv('GATEWAY_TRIP_SECRET', 't'.repeat(64));
    const proxy = new PlanItemsProxy(async () => ({ user_id: actor }));
    const rpc = vi.spyOn(TripClient.prototype, 'call').mockResolvedValue({ version });
    const request = {
      method: options.method ?? 'PUT',
      url: options.url ?? path,
      headers: {
        'content-type': 'application/json',
        ...(options.auth === false ? {} : { authorization: 'Bearer fixture' }),
        ...(options.key === null ? {} : { 'idempotency-key': options.key ?? operation }),
      },
      body: options.body ?? order,
    } as unknown as IncomingMessage;
    const end = vi.fn();
    const response = { setHeader: vi.fn(), end } as unknown as ServerResponse;
    async function run() {
      try {
        expect(proxy.matches(request)).toBe(true);
        await new Promise<void>((resolve, reject) => {
          new CorrelationMiddleware().use(request, response, () => {
            proxy.handle(request, response).then(resolve, reject);
          });
        });
        expect(end).toHaveBeenCalledTimes(1);
        return { status: response.statusCode, body: JSON.parse(end.mock.calls[0]![0]) };
      } finally {
        proxy.close();
      }
    }
    return { run, rpc };
  }

  it('reserves the named collection action for PUT only', () => {
    expect(planItemRoute('PUT', path)).toEqual({
      trip_id: trip,
      entity_type: 'SELECTED_LOCATION',
      action: 'REORDER',
    });
    for (const method of ['POST', 'GET', 'PATCH', 'DELETE'])
      expect(planItemRoute(method, path)).toBeNull();
    expect(planItemRoute('PUT', root + '/selected-locations/' + id)).toBeNull();
    expect(() => planItemRoute('PUT', root + '/packing-items/order')).toThrow();
  });

  it('passes normalized IDs in the requested order and returns only the trip version envelope', async () => {
    const { rpc, run } = setup();
    const result = await run();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith(
      'ReorderSelectedLocations',
      {
        operation_id: operation,
        actor_user_id: actor,
        trip_id: trip,
        expected_plan_version: 4,
        location_ids: [other, id],
      },
      expect.any(String),
    );
    expect(result).toEqual({
      status: 200,
      body: { data: version, meta: { correlation_id: rpc.mock.calls[0]![2], export_revision: 8 } },
    });
  });

  it.each([
    { expected_plan_version: 0 },
    { expected_plan_version: 2147483648 },
    { expected_plan_version: 1.5 },
    { expected_plan_version: '4' },
    { location_ids: null },
    { location_ids: [] },
    { location_ids: [id, 7] },
    { location_ids: [other, other.toUpperCase()] },
    { location_ids: ['bogus'] },
    { location_ids: id },
    { actor_user_id: actor },
    { trip_id: trip },
    { position: 1 },
  ])('rejects %j before calling Trip', async (patch) => {
    const { run, rpc } = setup({ body: { ...order, ...patch } });
    expect(await run()).toMatchObject({
      status: 400,
      body: { error: { code: 'VALIDATION_FAILED' } },
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    { options: { auth: false }, status: 401 },
    { options: { key: null }, status: 400 },
    { options: { key: 'bad' }, status: 400 },
    { options: { method: 'PATCH' }, status: 404 },
    { options: { url: path + '?position=0' }, status: 400 },
  ])('returns $status without dispatching $options', async ({ options, status }) => {
    const { run, rpc } = setup(options);
    expect((await run()).status).toBe(status);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    { code: 'VALIDATION_FAILED', status: 400 },
    { code: 'PERMISSION_DENIED', status: 403 },
    { code: 'RESOURCE_NOT_FOUND', status: 404 },
    { code: 'STATE_CONFLICT', status: 409 },
    { code: 'IDEMPOTENCY_CONFLICT', status: 409 },
    { code: 'VERSION_CONFLICT', status: 409 },
  ])('maps $code to $status and exposes only safe conflict details', async ({ code, status }) => {
    const { rpc, run } = setup();
    rpc.mockRejectedValueOnce({
      details: JSON.stringify({
        code,
        details: code === 'VERSION_CONFLICT' ? { plan_version: 9, internal: 'private' } : null,
      }),
    });
    const result = await run();
    expect(result).toMatchObject({ status, body: { error: { code, retryable: false } } });
    expect(result.body.error.details).toEqual(
      code === 'VERSION_CONFLICT' ? { plan_version: 9 } : null,
    );
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('never reports a cross-trip acknowledgement as a successful reorder', async () => {
    const { rpc, run } = setup();
    rpc.mockResolvedValueOnce({ version: { ...version, trip_id: actor } });
    expect(await run()).toMatchObject({
      status: 503,
      body: { error: { code: 'SERVICE_UNAVAILABLE', retryable: true } },
    });
  });
});
