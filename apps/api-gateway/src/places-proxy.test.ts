import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { status } from '@grpc/grpc-js';
import { CorrelationMiddleware } from '@wolfari/common';
import { TripClient } from './trip-client';
import { BboxError, PLACE_SEARCH_GROUPS, PlacesProxy, parseBbox, publicPlace } from './places-proxy';

describe('Places bbox parameter (POI-OVERTURE O8)', () => {
  it('parses minLon,minLat,maxLon,maxLat', () => {
    expect(parseBbox('108.1,16.0,108.3,16.1')).toEqual({
      min_longitude: 108.1,
      min_latitude: 16,
      max_longitude: 108.3,
      max_latitude: 16.1,
    });
    expect(parseBbox(null)).toBeUndefined();
  });
  it.each(['', '1,2,3', 'a,b,c,d', '108.3,16,108.1,16.1', '108,16,108,16.1', '200,0,201,1', '1e1,1,2,2'])(
    'rejects %j as INVALID_BBOX',
    (value) => {
      expect(() => parseBbox(value)).toThrow(BboxError);
      expect(() => parseBbox(value)).toThrow('INVALID_BBOX');
    },
  );
  it('rejects frames wider than 2° as BBOX_TOO_LARGE', () => {
    expect(() => parseBbox('105,20,107.5,21')).toThrow('BBOX_TOO_LARGE');
    expect(() => parseBbox('105,19,106,21.5')).toThrow('BBOX_TOO_LARGE');
    expect(parseBbox('105,19,107,21')).toBeTruthy();
  });
  it('accepts the documented category groups', () => {
    expect(PLACE_SEARCH_GROUPS).toContain('services');
    expect(PLACE_SEARCH_GROUPS).toContain('all');
    expect(PLACE_SEARCH_GROUPS).not.toContain('');
  });
});

describe('publicPlace (POI-OVERTURE fields)', () => {
  it('exposes Overture provenance and province', () => {
    const place = publicPlace({
      id: 'ov-1',
      name: 'Hồ Hoàn Kiếm',
      provider: 'WOLFARI',
      tier: 9,
      source_dataset: 'overture',
      category: 'nature_area',
      category_group: 'tourism',
      province_code: '01',
      province_name: 'Hà Nội',
      confidence: 0.77,
      _confidence: 'confidence',
      data_release: '2026-10-21.0',
      fetched_at: { seconds: '1795530600', nanos: 0 },
    });
    expect(place).toMatchObject({
      source_dataset: 'overture',
      category_group: 'tourism',
      province_code: '01',
      province_name: 'Hà Nội',
      confidence: 0.77,
      data_release: '2026-10-21.0',
      fetched_at: '2026-11-24T14:30:00.000Z',
    });
    expect(place).not.toHaveProperty('_confidence');
  });
  it('defaults the new fields for golden and Geoapify rows', () => {
    expect(publicPlace({ id: 'dn-cho-han', provider: 'WOLFARI', tier: 1 })).toMatchObject({
      source_dataset: 'golden',
      province_name: null,
      confidence: null,
      data_release: null,
      fetched_at: null,
    });
    expect(publicPlace({ id: 'g', provider: 'GEOAPIFY' })).toMatchObject({
      source_dataset: 'geoapify',
      category_group: null,
    });
  });
});

describe('authorized scoped place search', () => {
  const actor = '10000000-0000-4000-8000-000000000001';
  const trip = '20000000-0000-4000-8000-000000000001';
  const view = 'scope=viewport&bbox=105.8481,21.0283,105.8524,21.0311';
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  function setup(params: string, scope?: string) {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('GATEWAY_TRIP_SECRET', 't'.repeat(64));
    vi.stubEnv('TRIP_GRPC_TARGET', '127.0.0.1:3202');
    const proxy = new PlacesProxy(async () => ({ user_id: actor }));
    const tripCall = vi.spyOn(TripClient.prototype, 'call').mockResolvedValue({});
    const search = vi.spyOn(proxy as unknown as {
      search: (input: Record<string, unknown>, id: string, signal: AbortSignal) => Promise<Record<string, unknown>>;
    }, 'search').mockResolvedValue({ data: [], meta: {
      status: 2, scope, provider: 'WOLFARI', bbox_truncated: false, warnings: [],
    } });
    const request = {
      url: '/api/v1/trips/' + trip + '/places/search?' + params,
      method: 'GET',
      headers: { authorization: 'Bearer fixture' },
    } as IncomingMessage;
    const end = vi.fn();
    const response = Object.assign(new EventEmitter(), { setHeader: vi.fn(), end }) as unknown as ServerResponse;
    const run = async () => {
      try {
        await new Promise<void>((resolve, reject) => {
          new CorrelationMiddleware().use(request, response, () => {
            proxy.handle(request, response).then(resolve, reject);
          });
        });
        return { status: response.statusCode, body: end.mock.calls.length ? JSON.parse(end.mock.calls[0]![0]) : null };
      } finally {
        proxy.close();
      }
    };
    return { run, tripCall, search, response };
  }
  it.each([
    [view + '&q=ph&limit=10', 'viewport'],
    [view, 'viewport'],
    ['scope=nationwide&q=Huế&limit=8', 'nationwide'],
  ])('checks membership with GetTrip and requires a positive scope confirmation for %s', async (params, scope) => {
    const { run, tripCall, search } = setup(params, scope);
    const result = await run();
    expect(tripCall).toHaveBeenCalledWith('GetTrip', { actor_user_id: actor, trip_id: trip },
      expect.any(String), expect.any(AbortSignal));
    expect(tripCall).toHaveBeenCalledTimes(1);
    const input = search.mock.calls[0]![0];
    expect(input).toMatchObject({ actor_user_id: actor, trip_id: trip, scope });
    expect(input).not.toHaveProperty('coordinates');
    if (params === view) expect(input).not.toHaveProperty('query');
    expect(result).toMatchObject({ status: 200, body: { data: [], meta: { scope, status: 'NO_RESULT' } } });
  });
  it('rejects an old Travel response instead of presenting unfiltered matches', async () => {
    expect(await setup(view + '&q=ph').run()).toMatchObject({
      status: 503, body: { error: { code: 'PLACES_SCOPE_UNSUPPORTED' } },
    });
  });
  it.each([view + '&limit=11', view + '&q=', view + '&q=%20a', view + '&geocode=true',
    'scope=viewport&q=ph', 'scope=nationwide', 'scope=nationwide&bbox=1,1,2,2&q=hu', 'scope=other',
  ])('rejects %s without invoking Travel', async (params) => {
    const { run, search } = setup(params);
    expect((await run()).status).toBe(400);
    expect(search).not.toHaveBeenCalled();
  });
  it('does not call Travel if Trip rejects membership', async () => {
    const { run, tripCall, search } = setup(view);
    tripCall.mockRejectedValueOnce({ code: status.NOT_FOUND });
    expect((await run()).status).toBe(404);
    expect(search).not.toHaveBeenCalled();
  });
  it.each(['membership', 'search'])('abandons %s after the client disconnects', async (phase) => {
    const { run, tripCall, search, response } = setup(view, 'viewport');
    const disconnect = (signal?: AbortSignal) => {
      response.emit('close');
      expect(signal?.aborted).toBe(true);
      return Promise.reject(new Error('cancelled'));
    };
    if (phase === 'membership') tripCall.mockImplementationOnce((_method, _request, _id, signal) => disconnect(signal));
    else search.mockImplementationOnce((_request, _id, signal) => disconnect(signal));
    expect((await run()).body).toBeNull();
    expect(response.listenerCount('close')).toBe(0);
    expect(search).toHaveBeenCalledTimes(phase === 'membership' ? 0 : 1);
  });
});
