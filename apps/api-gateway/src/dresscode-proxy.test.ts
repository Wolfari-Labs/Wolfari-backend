import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { DresscodeProxy, dresscodeRoute } from './dresscode-proxy';
import type { TripClient } from './trip-client';
import { CorrelationMiddleware } from '@wolfari/common';

const trip = '10000000-0000-4000-8000-000000000001';
const actor = '10000000-0000-4000-8000-000000000002';
const poll = '10000000-0000-4000-8000-000000000003';
const media = 'a0000000-0000-4000-8000-000000000004';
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
  it('binds paired contributions to the proposal route and preserves the complete pair and idempotency key', async () => {
    const f = await fixture();
    try {
      const payload = {
        schema_version: 2,
        expected_plan_version: 3,
        color: {
          label: 'Trắng',
          value: { mode: 'FIXED', primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' } },
        },
        garment: { label: 'Tự do', value: { mode: 'FREE' } },
      };
      const response = await fetch(
        `${f.url}/api/v1/trips/${trip}/dresscode/proposals/${poll}/combinations`,
        { method: 'POST', headers: f.headers, body: JSON.stringify(payload) },
      );
      expect(response.status).toBe(201);
      expect(f.client.call.mock.calls[0]![1]).toMatchObject({
        action: 'ADD_COMBINATION',
        operation_id: f.headers['idempotency-key'],
      });
      expect(JSON.parse(f.client.call.mock.calls[0]![1].payload_json)).toEqual({
        ...payload,
        proposal_id: poll,
      });
    } finally {
      await f.close();
    }
  });
  it('previews missing visit context with POST without requiring or forwarding an operation ID', async () => {
    const f = await fixture();
    try {
      const { 'idempotency-key': unused, ...headers } = f.headers;
      void unused;
      const payload = {
        schema_version: 2,
        scope_type: 'ACTIVITY',
        target_id: poll,
        expected_plan_version: 4,
        per_visit_contexts: [{ activity_id: poll, planned_duration_hours: 2 }],
      };
      const response = await fetch(`${f.url}/api/v1/trips/${trip}/dresscode/outfit-library`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      expect(response.status).toBe(200);
      const call = f.client.call.mock.calls[0]!;
      expect(call[1]).toMatchObject({ action: 'OUTFIT_LIBRARY', actor_user_id: actor });
      expect(call[1]).not.toHaveProperty('operation_id');
      expect(JSON.parse(call[1].payload_json)).toEqual(payload);
      f.client.call.mockClear();
      for (const extra of [{ actor_user_id: actor }, { venue_rules_status: 'OK' }]) {
        const rejected = await fetch(`${f.url}/api/v1/trips/${trip}/dresscode/outfit-library`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...payload, ...extra }),
        });
        expect(rejected.status).toBe(400);
      }
      expect(f.client.call).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('forwards typed outfit scope, CSV subsets and version as a read without an operation ID', async () => {
    const f = await fixture();
    try {
      const query = new URLSearchParams({
        schema_version: '2',
        scope_type: 'SESSION',
        plan_date: '2026-12-09',
        session: 'MORNING',
        selection_mode: 'SELECTED',
        activity_ids: `${poll},${media}`,
        expected_plan_version: '4',
      });
      const response = await fetch(
        `${f.url}/api/v1/trips/${trip}/dresscode/outfit-library?${query}`,
        {
          headers: f.headers,
        },
      );
      expect(response.status).toBe(200);
      const call = f.client.call.mock.calls[0]!;
      expect(call[1]).toMatchObject({ action: 'OUTFIT_LIBRARY', actor_user_id: actor });
      expect(call[1]).not.toHaveProperty('operation_id');
      expect(JSON.parse(call[1].payload_json)).toEqual({
        schema_version: 2,
        scope_type: 'SESSION',
        plan_date: '2026-12-09',
        session: 'MORNING',
        selection_mode: 'SELECTED',
        activity_ids: [poll, media],
        expected_plan_version: 4,
      });
      f.client.call.mockClear();
      for (const invalid of [
        'schema_version=2&scope_type=TRIP&scope_type=DAY',
        'schema_version=2&actor_user_id=x',
      ]) {
        expect(
          (
            await fetch(`${f.url}/api/v1/trips/${trip}/dresscode/outfit-library?${invalid}`, {
              headers: f.headers,
            })
          ).status,
        ).toBe(400);
      }
      expect(f.client.call).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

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

  it('routes typed media upload and download through the actual Dresscode proxy', async () => {
    const f = await fixture();
    try {
      f.client.call.mockResolvedValueOnce({
        image_id: media,
        mime_type: 'image/jpeg',
        size_bytes: 4,
        private_key: 'never-expose',
      });
      const headers: Record<string, string> = { ...f.headers };
      delete headers['content-type'];
      delete headers['idempotency-key'];
      const body = new FormData();
      body.append('file', new Blob(['jpeg'], { type: 'image/jpeg' }), 'reference.jpg');
      const upload = await fetch(`${f.url}/api/v1/trips/${trip}/dresscode/media`, {
        method: 'POST',
        headers,
        body,
      });
      expect(upload.status).toBe(201);
      expect(((await upload.json()) as { data: unknown }).data).toEqual({
        image_id: media,
        media_id: media,
        mime_type: 'image/jpeg',
        size_bytes: 4,
      });
      expect(f.client.call).toHaveBeenCalledWith(
        'UploadDressCodeImage',
        expect.objectContaining({
          trip_id: trip,
          actor_user_id: actor,
          schema_version: 2,
          mime_type: 'image/jpeg',
          content: Buffer.from('jpeg'),
        }),
        expect.any(String),
      );
      expect(upload.headers.get('cache-control')).toBe('no-store');
      expect(upload.headers.get('referrer-policy')).toBe('no-referrer');

      f.client.call.mockResolvedValueOnce({
        content: Buffer.from('jpeg'),
        mime_type: 'image/jpeg',
        size_bytes: 4,
      });
      const download = await fetch(
        `${f.url}/api/v1/trips/${trip}/dresscode/media/${media.toUpperCase()}`,
        { headers },
      );
      expect(download.status).toBe(200);
      expect(download.headers.get('content-type')).toBe('image/jpeg');
      expect(download.headers.get('cache-control')).toBe('no-store');
      expect(await download.text()).toBe('jpeg');
      expect(f.client.call).toHaveBeenLastCalledWith(
        'GetDressCodeImage',
        { trip_id: trip, actor_user_id: actor, media_id: media },
        expect.any(String),
      );
      expect(f.client.call).toHaveBeenCalledTimes(2);
    } finally {
      await f.close();
    }
  });

  it('rejects unauthorized, malformed and unintended typed media requests before RPC', async () => {
    const f = await fixture();
    try {
      const base = `${f.url}/api/v1/trips/${trip}/dresscode/media`;
      expect((await fetch(`${base}/${media}`)).status).toBe(401);
      for (const path of [
        `${base}/invalid`,
        `${base}/${media}?private_key=injected`,
        `${f.url}/api/v1/trips/invalid/dresscode/media/${media}`,
      ]) {
        expect((await fetch(path, { headers: f.headers })).status).toBe(400);
      }
      expect((await fetch(base, { headers: f.headers })).status).toBe(404);
      expect((await fetch(`${base}/${media}`, { method: 'POST', headers: f.headers })).status).toBe(
        404,
      );
      const headers: Record<string, string> = { ...f.headers };
      delete headers['content-type'];
      const body = new FormData();
      body.append('file', new Blob(['invalid'], { type: 'image/gif' }), 'reference.gif');
      expect((await fetch(base, { method: 'POST', headers, body })).status).toBe(400);
      expect(f.client.call).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('forwards schema-v2 reads without creating operations and rejects unsupported versions', async () => {
    const f = await fixture();
    try {
      const headers: Record<string, string> = { ...f.headers };
      delete headers['idempotency-key'];
      for (const [suffix, action] of [
        ['', 'LIST'],
        ['/outfit-library', 'OUTFIT_LIBRARY'],
      ]) {
        const response = await fetch(
          `${f.url}/api/v1/trips/${trip}/dresscode${suffix}?schema_version=2`,
          { headers },
        );
        expect(response.status).toBe(200);
        const call = f.client.call.mock.calls.at(-1)!;
        expect(call[0]).toBe('ExecuteDresscode');
        expect(call[1]).toMatchObject({
          actor_user_id: actor,
          trip_id: trip,
          action,
          payload_json: JSON.stringify({ schema_version: 2 }),
        });
        expect(call[1]).not.toHaveProperty('operation_id');
      }
      for (const query of [
        'schema_version=1',
        'schema_version=invalid',
        'schema_version=2&actor=x',
      ]) {
        expect(
          (await fetch(`${f.url}/api/v1/trips/${trip}/dresscode?${query}`, { headers })).status,
        ).toBe(400);
      }
      expect(f.client.call).toHaveBeenCalledTimes(2);
    } finally {
      await f.close();
    }
  });

  it('binds the typed vote poll ID from the path and rejects injected legacy or actor fields', async () => {
    const f = await fixture();
    try {
      const path = `${f.url}/api/v1/trips/${trip}/dresscode/polls/${poll}/vote`;
      const body = {
        schema_version: 2,
        answers: [{ attribute: 'COLOR', option_id: media }],
        expected_plan_version: 8,
      };
      expect(
        (await fetch(path, { method: 'PUT', headers: f.headers, body: JSON.stringify(body) }))
          .status,
      ).toBe(200);
      const call = f.client.call.mock.calls[0]!;
      expect(call[1]).toMatchObject({
        action: 'VOTE',
        actor_user_id: actor,
        operation_id: f.headers['idempotency-key'],
      });
      expect(JSON.parse(call[1].payload_json)).toEqual({ ...body, poll_id: poll });
      for (const field of ['option_id', 'poll_id', 'actor_user_id', 'trip_id']) {
        expect(
          (
            await fetch(path, {
              method: 'PUT',
              headers: f.headers,
              body: JSON.stringify({ ...body, [field]: trip }),
            })
          ).status,
        ).toBe(400);
      }
      expect(f.client.call).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  });

  it('previews typed attributes without an operation and rejects client supplied results', async () => {
    const f = await fixture();
    try {
      const headers: Record<string, string> = { ...f.headers };
      delete headers['idempotency-key'];
      const path = `${f.url}/api/v1/trips/${trip}/dresscode/preview`;
      const body = {
        schema_version: 2,
        scope_type: 'TRIP',
        title: 'Typed preview',
        required_attributes: ['COLOR'],
        questions: [
          {
            attribute: 'COLOR',
            options: [{ label: 'Tự do', value: { mode: 'FREE' }, media_ids: [] }],
          },
        ],
        base_decision_id: null,
      };
      expect(
        (await fetch(path, { method: 'POST', headers, body: JSON.stringify(body) })).status,
      ).toBe(200);
      const call = f.client.call.mock.calls[0]!;
      expect(call[1]).toMatchObject({ action: 'PREVIEW', actor_user_id: actor });
      expect(call[1]).not.toHaveProperty('operation_id');
      expect(JSON.parse(call[1].payload_json)).toEqual(body);
      for (const field of [
        'effective_by_activity',
        'requires_revote_attributes',
        'actor_user_id',
      ]) {
        expect(
          (
            await fetch(path, {
              method: 'POST',
              headers,
              body: JSON.stringify({ ...body, [field]: [] }),
            })
          ).status,
        ).toBe(400);
      }
      expect(f.client.call).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  });

  it('previews typed color suggestions without an operation while retaining legacy recommendation idempotency', async () => {
    const f = await fixture();
    try {
      const headers: Record<string, string> = { ...f.headers };
      delete headers['idempotency-key'];
      const path = `${f.url}/api/v1/trips/${trip}/dresscode/recommendations`;
      const body = {
        schema_version: 2,
        scope_type: 'DAY',
        plan_date: '2026-12-09',
        selection_mode: 'SELECTED',
        activity_ids: [poll],
      };
      const response = await fetch(path, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const call = f.client.call.mock.calls[0]!;
      expect(call[1]).toMatchObject({ action: 'RECOMMEND', actor_user_id: actor, trip_id: trip });
      expect(call[1]).not.toHaveProperty('operation_id');
      expect(JSON.parse(call[1].payload_json)).toEqual(body);
      expect(
        (
          await fetch(path, {
            method: 'POST',
            headers,
            body: JSON.stringify({ scope_type: 'TRIP' }),
          })
        ).status,
      ).toBe(400);
      for (const field of ['weather', 'activities', 'actor_user_id', 'primary_color']) {
        expect(
          (
            await fetch(path, {
              method: 'POST',
              headers,
              body: JSON.stringify({ ...body, [field]: {} }),
            })
          ).status,
        ).toBe(400);
      }
      expect(f.client.call).toHaveBeenCalledTimes(1);

      f.client.call.mockRejectedValueOnce({ code: 14 });
      const unavailable = await fetch(path, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      expect(unavailable.status).toBe(503);
      expect(JSON.stringify(await unavailable.json())).not.toContain('khóa chống lặp');
    } finally {
      await f.close();
    }
  });

  it.each([
    ['proposals', 'CANCEL_PROPOSAL', 'proposal_id'],
    ['polls', 'CANCEL_POLL', 'poll_id'],
  ])('binds typed %s cancellation IDs from the URL', async (resource, action, idField) => {
    const f = await fixture();
    try {
      const path = `${f.url}/api/v1/trips/${trip}/dresscode/${resource}/${poll}/cancel`;
      const body = { schema_version: 2, expected_plan_version: 8 };
      expect(
        (await fetch(path, { method: 'POST', headers: f.headers, body: JSON.stringify(body) }))
          .status,
      ).toBe(200);
      const call = f.client.call.mock.calls[0]!;
      expect(call[1]).toMatchObject({
        action,
        operation_id: f.headers['idempotency-key'],
      });
      expect(JSON.parse(call[1].payload_json)).toEqual({ ...body, [idField]: poll });
      expect(
        (
          await fetch(path, {
            method: 'POST',
            headers: f.headers,
            body: JSON.stringify({ ...body, [idField]: trip }),
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await fetch(path, {
            method: 'POST',
            headers: f.headers,
            body: JSON.stringify({ expected_plan_version: 8 }),
          })
        ).status,
      ).toBe(400);
      expect(f.client.call).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  });
});
