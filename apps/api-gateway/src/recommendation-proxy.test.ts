import type { IncomingMessage, ServerResponse } from 'node:http';
import { CorrelationMiddleware } from '@wolfari/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecommendationProxy, recommendationRoute } from './recommendation-proxy';
import { weatherRequest } from './travel-proxy';
import { TripClient } from './trip-client';

const trip = '10000000-0000-4000-8000-000000000001';
const rec = '30000000-0000-4000-8000-000000000003';

describe('Recommendation Gateway routes', () => {
  it('matches the two dedicated DSS routes only for POST', () => {
    for (const [suffix, action] of [
      ['recommendations/route-order', 'ROUTE_ORDER'],
      ['schedule-validation', 'VALIDATE_SCHEDULE'],
    ]) {
      const path = '/api/v1/trips/' + trip + '/' + suffix;
      expect(recommendationRoute('POST', path)).toEqual({ action, id: trip });
      expect(recommendationRoute('GET', path)).toBeNull();
      expect(() => recommendationRoute('POST', path.replace(trip, 'x'))).toThrow();
    }
  });
  it('maps preview, apply, ignore and undo and rejects other methods', () => {
    expect(recommendationRoute('POST', `/api/v1/trips/${trip}/recommendations`)).toEqual({
      action: 'PREVIEW',
      id: trip,
    });
    expect(recommendationRoute('POST', `/api/v1/recommendations/${rec}/apply`)).toEqual({
      action: 'APPLY',
      id: rec,
    });
    expect(recommendationRoute('POST', `/api/v1/recommendations/${rec}/ignore`)).toEqual({
      action: 'IGNORE',
      id: rec,
    });
    expect(recommendationRoute('POST', `/api/v1/recommendations/${rec}/undo`)).toEqual({
      action: 'UNDO',
      id: rec,
    });
    expect(recommendationRoute('GET', `/api/v1/recommendations/${rec}/undo`)).toBeNull();
    expect(recommendationRoute('GET', `/api/v1/trips/${trip}/recommendations`)).toBeNull();
    expect(recommendationRoute('DELETE', `/api/v1/recommendations/${rec}/apply`)).toBeNull();
    expect(recommendationRoute('POST', `/api/v1/recommendations/${rec}`)).toBeNull();
    expect(() => recommendationRoute('POST', '/api/v1/recommendations/nope/apply')).toThrow();
  });
});

describe('Trip planner calls', () => {
  const actor = '20000000-0000-4000-8000-000000000002';
  const key = '40000000-0000-4000-8000-000000000004';
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  async function send(path: string, body: unknown, reply: unknown, headers = {}) {
    vi.stubEnv('TRIP_GRPC_TARGET', '127.0.0.1:3202');
    vi.stubEnv('GATEWAY_TRIP_SECRET', 't'.repeat(64));
    const proxy = new RecommendationProxy(async () => ({ user_id: actor }));
    const rpc = vi.spyOn(TripClient.prototype, 'call');
    if ((reply as { details?: string }).details) rpc.mockRejectedValue(reply);
    else rpc.mockResolvedValue(reply as Record<string, unknown>);
    const request = {
      method: 'POST',
      url: path,
      headers: { 'content-type': 'application/json', authorization: 'Bearer fixture', ...headers },
      body,
    } as unknown as IncomingMessage;
    const end = vi.fn();
    const response = {
      setHeader: vi.fn(),
      end,
      once: vi.fn(),
      off: vi.fn(),
    } as unknown as ServerResponse;
    await new Promise<void>((resolve, reject) => {
      new CorrelationMiddleware().use(request, response, () => {
        proxy.handle(request, response).then(resolve, reject);
      });
    });
    proxy.close();
    return { rpc, status: response.statusCode, body: JSON.parse(end.mock.calls[0]![0]) };
  }
  const plan = `/api/v1/trips/${trip}/recommendations/route-order`;
  const undo = `/api/v1/recommendations/${rec}/undo`;

  it('forwards an automatic plan request untouched', async () => {
    const request = { expected_plan_version: 3, auto: { pace: 'RELAXED' } };
    const data = { recommendation_id: rec, summary: { scheduled: 4 } };
    const sent = await send(plan, request, { result_json: JSON.stringify(data) });
    expect(sent.status).toBe(200);
    expect(sent.body.data).toEqual(data);
    const [method, payload] = sent.rpc.mock.calls[0]!;
    expect(method).toBe('PreviewRouteOrder');
    expect(JSON.parse((payload as { request_json: string }).request_json)).toEqual(request);
  });
  it('tells the client why there is nothing to plan', async () => {
    const details = JSON.stringify({
      code: 'UNSUPPORTED_DSS_SCOPE',
      details: { reason: 'NOTHING_TO_SCHEDULE' },
    });
    const sent = await send(plan, { expected_plan_version: 3, auto: {} }, { details });
    expect(sent.status).toBe(422);
    expect(sent.body.error).toMatchObject({
      code: 'UNSUPPORTED_DSS_SCOPE',
      details: { reason: 'NOTHING_TO_SCHEDULE' },
    });
  });
  it('undoes with an idempotency key and an empty body', async () => {
    const headers = { 'idempotency-key': key };
    const reply = { recommendation_json: JSON.stringify({ id: rec, can_undo: false }) };
    const sent = await send(undo, {}, reply, headers);
    expect(sent.status).toBe(200);
    expect(sent.rpc).toHaveBeenCalledWith(
      'UndoRecommendation',
      { actor_user_id: actor, recommendation_id: rec, undo_request_id: key },
      expect.any(String),
    );
    for (const [body, given] of [
      [{}, {}],
      [{ expected_plan_version: 3 }, headers],
    ]) {
      const refused = await send(undo, body, reply, given);
      expect(refused.status).toBe(400);
    }
    const details = JSON.stringify({ code: 'STATE_CONFLICT', details: { reason: 'PLAN_CHANGED' } });
    const late = await send(undo, {}, { details }, headers);
    expect(late.status).toBe(409);
    expect(late.body.error.details).toEqual({ reason: 'PLAN_CHANGED' });
  });
});

describe('Weather query', () => {
  it('accepts a coordinate and an ISO date', () => {
    const query = new URLSearchParams({
      latitude: '16.05',
      longitude: '108.2',
      date: '2026-12-01',
    });
    expect(weatherRequest(query)).toEqual({
      coordinate: { latitude: 16.05, longitude: 108.2 },
      date: '2026-12-01',
    });
  });
  it('rejects missing or malformed values', () => {
    for (const q of <Record<string, string>[]>[
      { latitude: '16', longitude: '108' },
      { latitude: 'x', longitude: '108', date: '2026-12-01' },
      { latitude: '', longitude: '108', date: '2026-12-01' },
      { latitude: '95', longitude: '108', date: '2026-12-01' },
      { latitude: '16', longitude: '108', date: '01/12/2026' },
    ])
      expect(() => weatherRequest(new URLSearchParams(q))).toThrow();
  });
});
