import { createServer, type IncomingMessage, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminProxy } from './admin-proxy';

const target = '20000000-0000-4000-8000-000000000002';
const origin = 'http://localhost:5173';
const servers: Server[] = [];
let calls: Array<{
  method?: string;
  url?: string;
  headers: IncomingMessage['headers'];
  body: string;
}>;

async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
beforeEach(async () => {
  calls = [];
  const upstream = await listen(
    createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += String(chunk);
      if (request.url === '/health/ready') return response.end('{}');
      calls.push({ method: request.method, url: request.url, headers: request.headers, body });
      response.setHeader('Content-Type', 'application/json');
      if (request.url?.endsWith('/unlock')) response.statusCode = 409;
      response.end(JSON.stringify({ data: { users: { total: 3 } }, meta: {} }));
    }),
  );
  for (const [key, value] of Object.entries({
    NODE_ENV: 'test',
    GATEWAY_ADMIN_ENABLED: 'true',
    IDENTITY_HTTP_URL: upstream,
    TRIP_HTTP_URL: 'http://127.0.0.1:9',
    TRAVEL_HTTP_URL: '',
    FINANCE_HTTP_URL: '',
    AUTOMATION_HTTP_URL: '',
    GATEWAY_IDENTITY_SECRET: 'x'.repeat(64),
    WEB_ORIGIN: origin,
  }))
    vi.stubEnv(key, value);
});
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  vi.unstubAllEnvs();
});

const roles: Record<string, number> = { admin: 2, user: 1, unset: 0 };
async function gateway() {
  const validate = vi.fn(async (token: string) => {
    if (token === 'down') throw { code: 14 };
    if (token === 'unverified') throw { code: 7 };
    if (!(token in roles)) throw { code: 16 };
    return { user_id: 'someone', system_role: roles[token] };
  });
  const proxy = new AdminProxy(validate);
  const base = await listen(
    createServer((request, response) => {
      if (proxy.matches(request)) void proxy.handle(request, response);
      else response.writeHead(418).end();
    }),
  );
  const call = (method: string, path: string, token?: string, init: RequestInit = {}) =>
    fetch(`${base}/api/v1/${path}`, {
      method,
      ...init,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(method === 'GET' ? {} : { 'content-type': 'application/json', origin }),
        ...init.headers,
      },
    });
  return { call, validate };
}
const endpoints: Array<[string, string]> = [
  ['GET', 'admin/overview'],
  ['GET', 'admin/users'],
  ['GET', `admin/users/${target}`],
  ['POST', `admin/users/${target}/lock`],
  ['POST', `admin/users/${target}/unlock`],
  ['POST', `admin/users/${target}/revoke-sessions`],
  ['POST', `admin/users/${target}/revoke-session`],
  ['GET', 'admin/audit-logs'],
  ['GET', `admin/users/${target}/impact`],
  ['GET', 'admin/trips'],
  ['GET', `admin/trips/${target}`],
  ['POST', `admin/trips/${target}/support-view`],
  ['GET', 'admin/health'],
  ['GET', 'admin/events'],
  ['GET', 'admin/operations'],
  ['GET', 'admin/jobs'],
  ['POST', `admin/jobs/${target}/retry`],
  ['GET', 'admin/payments'],
  ['POST', `admin/events/${target}/replay`],
  ['POST', `admin/operations/${target}/retry`],
  ['GET', 'admin/providers'],
  ['PUT', 'admin/configs/travel/WEATHER'],
];
const body = JSON.stringify({ reason: 'Báo cáo lừa đảo', expected_version: 1 });

describe('AdminProxy', () => {
  it.each(endpoints)('AD-01/02 %s %s needs a live ADMIN session', async (method, path) => {
    const { call } = await gateway();
    const init = method === 'POST' ? { body } : {};
    expect((await call(method, path, undefined, init)).status).toBe(401);
    expect((await call(method, path, 'expired', init)).status).toBe(401);
    expect((await call(method, path, 'unset', init)).status).toBe(403);
    expect((await call(method, path, 'unverified', init)).status).toBe(403);
    expect((await call(method, path, 'down', init)).status).toBe(503);
    const forged = { ...init, headers: { 'x-system-role': 'ADMIN', 'x-user-id': target } };
    expect((await call(method, `${path}?system_role=ADMIN`, 'user', forged)).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it('forwards an allowed call with the service secret and keeps the upstream status', async () => {
    const { call } = await gateway();
    const locked = await call('POST', `admin/users/${target}/lock`, 'admin', { body });
    expect(locked.status).toBe(200);
    expect(locked.headers.get('cache-control')).toBe('no-store');
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: `/internal/identity/admin/users/${target}/lock`,
      body,
      headers: { authorization: 'Bearer admin', 'x-service-secret': 'x'.repeat(64) },
    });
    expect((await call('POST', `admin/users/${target}/unlock`, 'admin', { body })).status).toBe(
      409,
    );
    await call('GET', 'admin/users?q=gia%20bao&status=LOCKED', 'admin');
    expect(calls.at(-1)?.url).toBe('/internal/identity/admin/users?q=gia%20bao&status=LOCKED');
  });

  it('AD-18 rejects a write from another origin, without one, or without a JSON body', async () => {
    const { call } = await gateway();
    const path = `admin/users/${target}/lock`;
    const foreign = { body, headers: { origin: 'https://evil.example' } };
    expect((await call('POST', path, 'admin', foreign)).status).toBe(403);
    expect((await call('POST', path, 'admin', { body, headers: { origin: '' } })).status).toBe(403);
    expect((await call('POST', path, 'admin', { body: '[]' })).status).toBe(400);
    expect((await call('POST', path, 'admin', { body: '{' })).status).toBe(400);
    const text = { body, headers: { 'content-type': 'text/plain' } };
    expect((await call('POST', path, 'admin', text)).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('AD-18 takes writes only from the console site once it has its own', async () => {
    vi.stubEnv('ADMIN_WEB_ORIGIN', 'http://localhost:5174');
    const { call } = await gateway();
    const path = `admin/users/${target}/lock`;
    expect((await call('POST', path, 'admin', { body })).status).toBe(403);
    const console = { body, headers: { origin: 'http://localhost:5174' } };
    expect((await call('POST', path, 'admin', console)).status).toBe(200);
    vi.stubEnv('ADMIN_WEB_ORIGIN', 'http://localhost:5174/');
    expect(() => new AdminProxy(vi.fn())).toThrow('admin configuration');
  });

  it('answers 404 for unknown admin routes and never lets them reach Identity', async () => {
    const { call } = await gateway();
    for (const [method, path] of [
      ['GET', 'admin'],
      ['DELETE', `admin/users/${target}`],
      ['GET', `admin/users/${target}/lock`],
      ['GET', 'admin/users/not-a-uuid'],
      ['GET', 'admin/users/..%2f..%2fme'],
      ['POST', `admin/users/${target}/grant-admin`],
    ] as const)
      expect((await call(method, path, 'admin', method === 'POST' ? { body } : {})).status).toBe(
        404,
      );
    expect(calls).toHaveLength(0);
    expect((await call('GET', 'administrators', 'admin')).status).toBe(418);
  });

  it('AD-16 keeps the overview when a service is down and does not guess the unconfigured ones', async () => {
    const { call } = await gateway();
    const response = await call('GET', 'admin/overview', 'admin');
    expect(await response.json()).toMatchObject({
      data: {
        users: { total: 3 },
        services: {
          identity: 'up',
          trip: 'down',
          travel: 'unknown',
          finance: 'unknown',
          automation: 'unknown',
        },
      },
    });
  });

  it('sends each service its own secret and the confirmed operator, never the caller’s claim', async () => {
    vi.stubEnv('TRIP_HTTP_URL', process.env.IDENTITY_HTTP_URL!);
    vi.stubEnv('GATEWAY_TRIP_SECRET', 't'.repeat(64));
    const { call } = await gateway();
    const reason = 'Người dùng nhờ kiểm tra';
    const response = await call('POST', `admin/trips/${target}/support-view`, 'admin', {
      body: JSON.stringify({ scope: 'PLAN', reason }),
      headers: { 'x-admin-user-id': 'forged' },
    });
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: `/internal/admin/trips/${target}/support-view`,
      body: JSON.stringify({ reason }),
      headers: { 'x-service-secret': 't'.repeat(64), 'x-admin-user-id': 'someone' },
    });
    expect(calls[0]!.headers.authorization).toBeUndefined();
    const wrong = { body: JSON.stringify({ scope: 'ALL', reason }) };
    expect((await call('POST', `admin/trips/${target}/support-view`, 'admin', wrong)).status).toBe(
      400,
    );
    expect((await call('GET', 'admin/audit-logs?service=toString', 'admin')).status).toBe(400);
    expect(calls).toHaveLength(1);
  });

  it('reports what it could not read as null, and 503 when the main service is missing', async () => {
    const { call } = await gateway();
    const impact = await call('GET', `admin/users/${target}/impact`, 'admin');
    expect(await impact.json()).toMatchObject({ data: { owned_trips: null, held_funds: null } });
    const overview = await call('GET', 'admin/overview', 'admin');
    expect(await overview.json()).toMatchObject({ data: { trips: null } });
    expect((await call('GET', 'admin/trips', 'admin')).status).toBe(503);
  });

  it('replays only at a named service, and health marks unread parts as null', async () => {
    const { call } = await gateway();
    const replay = (service?: string) =>
      call('POST', `admin/events/${target}/replay`, 'admin', {
        body: JSON.stringify({ service, reason: 'Đã sửa nguyên nhân' }),
      });
    for (const service of [undefined, 'travel', 'automation', '__proto__'])
      expect((await replay(service)).status).toBe(400);
    expect(calls).toHaveLength(0);
    expect((await replay('identity')).status).toBe(200);
    expect(calls[0]).toMatchObject({
      url: `/internal/identity/admin/events/${target}/replay`,
      body: JSON.stringify({ reason: 'Đã sửa nguyên nhân' }),
    });
    const health = await call('GET', 'admin/health', 'admin');
    expect(await health.json()).toMatchObject({
      data: {
        events: { trip: null, finance: null },
        operations: null,
        payments: null,
        jobs: null,
        dead_letters: null,
      },
    });
  });

  it('merges every audit log in order, pages without gaps and names the one that is down', async () => {
    const row = (at: string, n: number) => {
      const id = `${n}0000000-0000-4000-8000-000000000000`;
      return { id, cursor: Buffer.from(JSON.stringify([at, id])).toString('base64url') };
    };
    // Equal to the millisecond, so only the full time and the id give the order.
    const logs: Record<string, Array<ReturnType<typeof row>>> = {
      identity: [row('2026-12-27 01:00:00.000002', 1), row('2026-12-27 01:00:00', 2)],
      trip: [row('2026-12-27 01:00:00.000001', 3), row('2026-12-26 01:00:00', 4)],
      travel: [row('2026-12-27 01:00:00', 5)],
      automation: [],
    };
    for (const [name, rows] of Object.entries(logs)) {
      const url = await listen(
        createServer((request, response) => {
          const query = new URL(request.url!, 'http://x').searchParams;
          const cursor = query.get('cursor');
          const limit = Number(query.get('limit') ?? 20);
          const place = (value: string) =>
            (JSON.parse(Buffer.from(value, 'base64url').toString()) as string[]).join(' ');
          const left = rows.filter((entry) => !cursor || place(entry.cursor) < place(cursor));
          if (query.get('action') === 'NOPE') response.statusCode = 400;
          response.end(
            JSON.stringify({
              data: {
                items: left.slice(0, limit),
                next_cursor: left.length > limit ? left[limit - 1]!.cursor : null,
              },
            }),
          );
        }),
      );
      vi.stubEnv(`${name.toUpperCase()}_HTTP_URL`, url);
      vi.stubEnv(`GATEWAY_${name.toUpperCase()}_SECRET`, 's'.repeat(64));
    }
    const { call } = await gateway();
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `&cursor=${cursor}` : '';
      const response = await call('GET', `admin/audit-logs?service=all&limit=2${query}`, 'admin');
      const { data } = (await response.json()) as {
        data: {
          items: Array<{ id: string; service: string; cursor?: string }>;
          next_cursor: string | null;
          unavailable: string[];
        };
      };
      expect(data.unavailable).toEqual(['finance']);
      expect(data.items.every((item) => item.cursor === undefined)).toBe(true);
      seen.push(...data.items.map((item) => `${item.service} ${item.id[0]}`));
      cursor = data.next_cursor;
    } while (cursor);
    expect(seen).toEqual(['identity 1', 'trip 3', 'travel 5', 'identity 2', 'trip 4']);
    const bad = await call('GET', 'admin/audit-logs?service=all&action=NOPE', 'admin');
    expect(bad.status).toBe(400);
    expect((await call('GET', 'admin/audit-logs?service=finance', 'admin')).status).toBe(503);
    expect((await call('GET', 'admin/events?service=all', 'admin')).status).toBe(400);
  });

  it('is absent unless switched on, and limits writes per client', async () => {
    const { call } = await gateway();
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++)
      statuses.push((await call('POST', `admin/users/${target}/lock`, 'user', { body })).status);
    expect(statuses.slice(0, 30).every((status) => status === 403)).toBe(true);
    expect(statuses[30]).toBe(429);

    vi.stubEnv('GATEWAY_ADMIN_ENABLED', 'false');
    const off = await gateway();
    expect((await off.call('GET', 'admin/users', 'admin')).status).toBe(404);
    expect(off.validate).not.toHaveBeenCalled();
    vi.stubEnv('GATEWAY_ADMIN_ENABLED', 'yes');
    expect(() => new AdminProxy(vi.fn())).toThrow('GATEWAY_ADMIN_ENABLED');
  });
});
