import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { DresscodeProxy, dresscodeRoute } from './dresscode-proxy';
import type { TripClient } from './trip-client';
import { CorrelationMiddleware } from '@wolfari/common';

const trip = '10000000-0000-4000-8000-000000000001';
const actor = '10000000-0000-4000-8000-000000000002';
const poll = '10000000-0000-4000-8000-000000000003';
async function fixture() {
  const client = {
    call: vi.fn().mockResolvedValue({ result_json: JSON.stringify({ trip_id: trip }) }),
    close: vi.fn(),
  };
  const validate = vi.fn().mockResolvedValue({ user_id: actor });
  const proxy = new DresscodeProxy(validate, client as unknown as TripClient);
  const server = createServer((request, response) => {
    new CorrelationMiddleware().use(request, response, () => {
      void proxy.handle(request, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing server address');
  return {
    client,
    validate,
    url: `http://127.0.0.1:${address.port}`,
    headers: {
      authorization: 'Bearer access-token',
      'x-client-type': 'mobile',
      'content-type': 'application/json',
      'idempotency-key': randomUUID(),
    },
    close: async () => {
      proxy.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('dresscode Gateway boundary', () => {
  it('recognizes the report routes and rejects invalid or unintended routes', () => {
    expect(dresscodeRoute('GET', `/api/v1/trips/${trip}/dresscode`)).toMatchObject({
      action: 'LIST',
      tripId: trip,
    });
    expect(
      dresscodeRoute('PUT', `/api/v1/trips/${trip}/dresscode/polls/${poll}/vote`),
    ).toMatchObject({ action: 'VOTE', resourceId: poll });
    expect(dresscodeRoute('POST', '/api/v1/dresscode/feedback/pairwise')).toMatchObject({
      action: 'PAIRWISE_FEEDBACK',
    });
    expect(
      dresscodeRoute('POST', `/api/v1/trips/${trip}/dresscode/clothing-notices/preview`),
    ).toMatchObject({ action: 'PREVIEW_CLOTHING_NOTICES', status: 200 });
    expect(
      dresscodeRoute('GET', `/api/v1/trips/${trip}/dresscode/clothing-notices/preview`),
    ).toBeNull();
    expect(dresscodeRoute('DELETE', `/api/v1/trips/${trip}/dresscode`)).toBeNull();
    expect(() => dresscodeRoute('GET', '/api/v1/trips/bad/dresscode')).toThrow();
  });

  it('derives actor from session, binds IDs from the path, and forwards idempotency', async () => {
    const f = await fixture();
    try {
      const response = await fetch(`${f.url}/api/v1/trips/${trip}/dresscode/polls/${poll}/vote`, {
        method: 'PUT',
        headers: f.headers,
        body: JSON.stringify({ option_id: trip }),
      });
      expect(response.status).toBe(200);
      const call = f.client.call.mock.calls[0]!;
      expect(call[0]).toBe('ExecuteDresscode');
      expect(call[1]).toMatchObject({
        actor_user_id: actor,
        trip_id: trip,
        action: 'VOTE',
        operation_id: f.headers['idempotency-key'],
      });
      expect(JSON.parse(call[1].payload_json)).toEqual({ poll_id: poll, option_id: trip });
      expect(response.headers.get('cache-control')).toBe('no-store');
    } finally {
      await f.close();
    }
  });

  it('rejects injected activity snapshots, actor fields, queries and missing idempotency keys before RPC', async () => {
    const f = await fixture();
    try {
      for (const body of [
        { scope_type: 'TRIP', activities: [{ category: 'temple' }] },
        { scope_type: 'TRIP', actor_user_id: actor },
      ]) {
        const response = await fetch(`${f.url}/api/v1/trips/${trip}/dresscode/recommendations`, {
          method: 'POST',
          headers: f.headers,
          body: JSON.stringify(body),
        });
        expect(response.status).toBe(400);
      }
      const noKey: Record<string, string> = { ...f.headers };
      delete noKey['idempotency-key'];
      expect(
        (
          await fetch(`${f.url}/api/v1/trips/${trip}/dresscode/recommendations`, {
            method: 'POST',
            headers: noKey,
            body: JSON.stringify({ scope_type: 'TRIP' }),
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await fetch(`${f.url}/api/v1/trips/${trip}/dresscode?actor=${actor}`, {
            headers: f.headers,
          })
        ).status,
      ).toBe(400);
      expect(f.client.call).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('requires authentication for reads and validates feedback Trip scope', async () => {
    const f = await fixture();
    try {
      expect((await fetch(`${f.url}/api/v1/trips/${trip}/dresscode`)).status).toBe(401);
      expect(
        (
          await fetch(`${f.url}/api/v1/dresscode/feedback/pairwise`, {
            method: 'POST',
            headers: f.headers,
            body: JSON.stringify({
              trip_id: 'invalid',
              challenge_id: poll,
              chosen_color_id: 'white',
            }),
          })
        ).status,
      ).toBe(400);
      expect(f.client.call).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('reports an invalid upstream result as unavailable', async () => {
    const f = await fixture();
    try {
      f.client.call.mockResolvedValue({ result_json: 'null' });
      expect(
        (await fetch(`${f.url}/api/v1/trips/${trip}/dresscode`, { headers: f.headers })).status,
      ).toBe(503);
    } finally {
      await f.close();
    }
  });

  it('previews a POST body without requiring or forwarding an operation ID', async () => {
    const f = await fixture();
    try {
      const headers: Record<string, string> = { ...f.headers };
      delete headers['idempotency-key'];
      const body = { scope_type: 'DAY', plan_date: '2026-12-08', activity_ids: [poll] };
      const response = await fetch(
        `${f.url}/api/v1/trips/${trip}/dresscode/clothing-notices/preview`,
        { method: 'POST', headers, body: JSON.stringify(body) },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const call = f.client.call.mock.calls[0]!;
      expect(call[1]).toMatchObject({
        action: 'PREVIEW_CLOTHING_NOTICES',
        actor_user_id: actor,
        trip_id: trip,
      });
      expect(call[1]).not.toHaveProperty('operation_id');
      expect(JSON.parse(call[1].payload_json)).toEqual(body);
    } finally {
      await f.close();
    }
  });

  it('authenticates previews and rejects client-supplied evidence before calling Trip', async () => {
    const f = await fixture();
    try {
      const path = `${f.url}/api/v1/trips/${trip}/dresscode/clothing-notices/preview`;
      expect(
        (await fetch(path, { method: 'POST', body: JSON.stringify({ scope_type: 'TRIP' }) }))
          .status,
      ).toBe(401);
      for (const field of ['actor_user_id', 'category', 'weather', 'environment', 'waterEntry']) {
        expect(
          (
            await fetch(path, {
              method: 'POST',
              headers: f.headers,
              body: JSON.stringify({ scope_type: 'TRIP', [field]: 'injected' }),
            })
          ).status,
        ).toBe(400);
      }
      expect(f.client.call).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });
});
