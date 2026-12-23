import { createServer, type IncomingMessage, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IdentityProxy } from './identity-proxy';

const servers: Server[] = [];
let proxy: IdentityProxy | undefined;
const origin = 'https://wolfari.thepiece.io.vn';

async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

async function setup(
  status = 200,
  message: unknown = {
    data: { access_token: 'test-access', refresh_token: 'test-refresh' },
  },
) {
  const requests: Array<{ url: string; headers: IncomingMessage['headers']; body: unknown }> = [];
  const upstream = await listen(
    createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const body = Buffer.concat(chunks).toString();
        requests.push({
          url: request.url!,
          headers: request.headers,
          body: body ? JSON.parse(body) : null,
        });
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(message));
      });
    }),
  );
  for (const [key, value] of Object.entries({
    NODE_ENV: 'production',
    WOLFARI_DEPLOYMENT_PROFILE: 'single-host-production',
    WOLFARI_INTERNAL_NETWORK: 'loopback',
    IDENTITY_HTTP_URL: upstream,
    IDENTITY_GRPC_TARGET: '127.0.0.1:3201',
    GATEWAY_IDENTITY_SECRET: 'x'.repeat(64),
    GATEWAY_CSRF_KEY: 'y'.repeat(64),
    WEB_ORIGIN: origin,
    GATEWAY_LOCAL_RATE_LIMIT_MULTIPLIER: '1',
  }))
    vi.stubEnv(key, value);
  proxy = new IdentityProxy();
  const validator = vi.spyOn(proxy, 'validateSession').mockResolvedValue({} as never);
  const gateway = await listen(
    createServer((request, response) => void proxy!.handle(request, response)),
  );
  const post = (path: string, headers: Record<string, string> = {}, body: unknown = {}) =>
    fetch(gateway + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': '192.0.2.1', origin, ...headers },
      body: JSON.stringify(body),
    });
  return { post, requests, validator };
}

afterEach(async () => {
  proxy?.close();
  proxy = undefined;
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('Google Identity Gateway with socket HTTP upstream (not real Identity/DB)', () => {
  it('exchanges Google login through the internal route and preserves web/mobile session handling', async () => {
    const f = await setup();
    const input = {
      code: 'test-code',
      code_verifier: 'v'.repeat(43),
      redirect_uri: origin + '/auth/google/callback',
    };
    const web = await f.post('/api/v1/auth/google', {}, input);
    expect(web.status).toBe(200);
    expect(web.headers.get('set-cookie')).toContain(
      'wolfari_refresh=test-refresh; HttpOnly; SameSite=Lax; Path=/api/v1/auth',
    );
    expect(web.headers.get('set-cookie')).toContain('; Secure');
    expect(web.headers.get('cache-control')).toBe('no-store');
    expect(((await web.json()) as { data: Record<string, unknown> }).data).toEqual({
      access_token: 'test-access',
    });
    const mobile = await f.post('/api/v1/auth/google', { 'x-client-type': 'mobile' }, input);
    expect(mobile.status).toBe(200);
    expect(mobile.headers.get('set-cookie')).toBeNull();
    expect(((await mobile.json()) as { data: Record<string, unknown> }).data.refresh_token).toBe(
      'test-refresh',
    );
    expect(f.requests).toHaveLength(2);
    expect(f.requests[0]!.url).toBe('/internal/identity/auth/google');
    expect(f.requests[0]!.body).toEqual(input);
    expect(f.validator).not.toHaveBeenCalled();
  });

  it.each(['/api/v1/auth/reauthenticate', '/api/v1/me/oauth/google', '/api/v1/me/password'])(
    'requires a live bearer session before proxying %s',
    async (path) => {
      const f = await setup();
      const missing = await f.post(path);
      expect(missing.status).toBe(401);
      await missing.body?.cancel();
      for (const [rpcCode, expected] of [
        [16, 401],
        [7, 403],
        [14, 503],
      ] as const) {
        f.validator.mockRejectedValueOnce({ code: rpcCode });
        const denied = await f.post(path, { authorization: 'Bearer test' });
        expect(denied.status).toBe(expected);
        await denied.body?.cancel();
      }
      expect(f.requests).toHaveLength(0);
      const accepted = await f.post(
        path,
        { authorization: 'Bearer test' },
        { password: 'test-password' },
      );
      expect(accepted.status).toBe(200);
      await accepted.body?.cancel();
      expect(f.requests[0]!.url).toBe(path.replace('/api/v1', '/internal/identity'));
      expect(f.requests[0]!.headers.authorization).toBe('Bearer test');
      expect(f.validator).toHaveBeenCalledTimes(4);
    },
  );

  it.each([
    ['/api/v1/auth/google', 10, 60_000],
    ['/api/v1/auth/reauthenticate', 5, 900_000],
    ['/api/v1/me/password', 5, 900_000],
    ['/api/v1/me/oauth/google', 10, 900_000],
  ] as const)('limits %s to %i requests per configured window', async (path, count, windowMs) => {
    const now = 1_700_000_000_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const f = await setup();
    for (let i = 0; i < count; i++) {
      const response = await f.post(path, { authorization: 'Bearer test' });
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
    const blocked = await f.post(path, { authorization: 'Bearer test' });
    expect(blocked.status).toBe(429);
    await blocked.body?.cancel();
    clock.mockReturnValue(now + windowMs - 1);
    const stillBlocked = await f.post(path, { authorization: 'Bearer test' });
    expect(stillBlocked.status).toBe(429);
    await stillBlocked.body?.cancel();
    clock.mockReturnValue(now + windowMs);
    const nextWindow = await f.post(path, { authorization: 'Bearer test' });
    expect(nextWindow.status).toBe(200);
    await nextWindow.body?.cancel();
    expect(f.requests).toHaveLength(count + 1);
  });

  it('passes through the link-required conflict without setting a refresh cookie', async () => {
    const message = {
      error: {
        code: 'STATE_CONFLICT',
        details: { reason: 'GOOGLE_LINK_REQUIRED' },
        retryable: false,
      },
    };
    const f = await setup(409, message);
    const response = await f.post('/api/v1/auth/google');
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(message);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('rejects foreign web origins and mobile refresh cookies before forwarding Google login', async () => {
    const f = await setup();
    for (const [headers, status] of [
      [{ origin: 'https://other.example' }, 403],
      [{ 'x-client-type': 'mobile', cookie: 'wolfari_refresh=test-refresh' }, 400],
    ] as const) {
      const response = await f.post('/api/v1/auth/google', headers);
      expect(response.status).toBe(status);
      await response.body?.cancel();
    }
    expect(f.requests).toHaveLength(0);
  });
});
