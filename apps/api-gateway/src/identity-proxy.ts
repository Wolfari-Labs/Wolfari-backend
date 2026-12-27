import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { IdentityClient } from '@wolfari/contracts/identity-client';
import type { IdentityV1 } from '@wolfari/contracts/grpc';
import {
  currentCorrelationId,
  gatewayClientIp,
  isInternalGrpcTarget,
  isInternalHttpUrl,
  productionTransportBlocked,
} from '@wolfari/common';

const cookieName = 'wolfari_refresh';
const allowed: Array<[string, RegExp]> = [
  [
    'POST',
    /^\/api\/v1\/auth\/(register|login|google|reauthenticate|refresh|logout|email-verifications|email-verifications\/confirm|password-reset-requests|password-resets)$/,
  ],
  ['GET', /^\/api\/v1\/auth\/local\/(verify|reset)$/],
  ['GET', /^\/api\/v1\/me(?:\/sessions|\/avatar)?$/],
  ['PATCH', /^\/api\/v1\/me$/],
  ['POST', /^\/api\/v1\/me\/(password|password-change|avatar|oauth\/google)$/],
  ['DELETE', /^\/api\/v1\/me\/sessions\/[0-9a-f-]{36}$/i],
];

function cookie(request: IncomingMessage): string | undefined {
  return request.headers.cookie
    ?.split(';')
    .map((value) => value.trim())
    .find((value) => value.startsWith(`${cookieName}=`))
    ?.slice(cookieName.length + 1);
}

function error(response: ServerResponse, status: number, code: string) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(
    JSON.stringify({
      error: {
        code,
        message: 'Không thể hoàn tất yêu cầu',
        details: null,
        retryable: status === 503,
      },
      meta: { correlation_id: currentCorrelationId() },
    }),
  );
}

export class Limit {
  private readonly entries = new Map<string, { count: number; until: number }>();
  private nextSweep = 0;
  check(key: string, count: number, windowMs: number): boolean {
    const now = Date.now();
    const current = this.entries.get(key);
    if (!current || current.until <= now) {
      if (!current && this.entries.size >= 10_000) {
        if (now < this.nextSweep) return false;
        this.nextSweep = now + 1000;
        for (const [name, value] of this.entries) if (value.until <= now) this.entries.delete(name);
        if (this.entries.size >= 10_000) return false;
      }
      this.entries.set(key, { count: 1, until: now + windowMs });
      return true;
    }
    if (current.count >= count) return false;
    current.count++;
    return true;
  }
}

export class IdentityProxy {
  private readonly client: IdentityClient;
  private readonly limiter = new Limit();
  private readonly target: string;
  private readonly secret: string;
  private readonly csrfKey: string;
  private readonly origin: string;
  /** The user web and the operator console sign in on their own sites, with their own cookies. */
  private readonly origins: string[];
  private readonly limitMultiplier: number;

  constructor() {
    this.target = process.env.IDENTITY_HTTP_URL ?? '';
    this.secret = process.env.GATEWAY_IDENTITY_SECRET ?? '';
    this.csrfKey = process.env.GATEWAY_CSRF_KEY ?? '';
    this.origin = process.env.WEB_ORIGIN ?? '';
    this.origins = [this.origin, process.env.ADMIN_WEB_ORIGIN].filter(Boolean) as string[];
    const multiplier = process.env.GATEWAY_LOCAL_RATE_LIMIT_MULTIPLIER ?? '1';
    if (
      !/^(?:[1-9]|1[0-9]|20)$/.test(multiplier) ||
      (process.env.NODE_ENV === 'production' && multiplier !== '1')
    )
      throw new Error('Invalid local rate limit multiplier');
    this.limitMultiplier = Number(multiplier);
    const grpcTarget = process.env.IDENTITY_GRPC_TARGET ?? '127.0.0.1:3201';
    if (
      !isInternalHttpUrl(this.target) ||
      !isInternalGrpcTarget(grpcTarget) ||
      this.secret.length < 32 ||
      !this.csrfKey ||
      !this.origin
    )
      throw new Error('Gateway Identity configuration invalid');
    if (productionTransportBlocked())
      throw new Error('Gateway Identity transport requires TLS in production');
    this.client = new IdentityClient(grpcTarget, 'ApiGateway', this.secret);
  }

  validateSession(
    accessToken: string,
    correlationId?: string,
  ): Promise<IdentityV1.ValidateSessionResponse> {
    return this.client.validateSession({ access_token: accessToken }, correlationId);
  }

  private csrf(refresh: string, nonce: string): string {
    const digest = createHash('sha256').update(refresh).digest('hex');
    return createHmac('sha256', this.csrfKey).update(`${digest}:${nonce}`).digest('base64url');
  }

  private csrfValid(refresh: string, value: string): boolean {
    const [nonce, mac] = value.split('.');
    if (!nonce || !mac || nonce.length > 100 || mac.length > 100) return false;
    const expected = Buffer.from(this.csrf(refresh, nonce));
    const actual = Buffer.from(mac);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  private setCookie(response: ServerResponse, value: string) {
    const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    response.setHeader(
      'Set-Cookie',
      `${cookieName}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/api/v1/auth; Max-Age=${value ? 30 * 24 * 3600 : 0}${secure}`,
    );
  }

  private async collect(request: IncomingMessage): Promise<Buffer> {
    const parsed = (request as IncomingMessage & { body?: unknown }).body;
    if (parsed !== undefined) return Buffer.from(JSON.stringify(parsed));
    const pieces: Buffer[] = [];
    let total = 0;
    for await (const chunk of request) {
      const part = Buffer.from(chunk as Buffer);
      total += part.length;
      if (total > 11 * 1024 * 1024) throw new Error('PAYLOAD_TOO_LARGE');
      pieces.push(part);
    }
    return Buffer.concat(pieces);
  }

  async handle(request: IncomingMessage & { originalUrl?: string }, response: ServerResponse) {
    const method = request.method ?? '';
    const path = new URL(request.originalUrl ?? request.url ?? '/', 'http://localhost').pathname;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    if (method === 'GET' && path === '/api/v1/auth/csrf') {
      const refresh = cookie(request);
      if (!refresh) return error(response, 401, 'UNAUTHENTICATED');
      const nonce = randomBytes(16).toString('base64url');
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.end(
        JSON.stringify({
          data: { csrf_token: `${nonce}.${this.csrf(refresh, nonce)}` },
          meta: { correlation_id: currentCorrelationId() },
        }),
      );
      return;
    }
    if (!allowed.some(([verb, pattern]) => verb === method && pattern.test(path)))
      return error(response, 404, 'RESOURCE_NOT_FOUND');
    const clientType = request.headers['x-client-type'] ?? 'web';
    if (clientType !== 'web' && clientType !== 'mobile')
      return error(response, 400, 'VALIDATION_FAILED');
    const refresh = cookie(request);
    if (clientType === 'mobile' && refresh) return error(response, 400, 'VALIDATION_FAILED');
    if (
      method !== 'GET' &&
      clientType === 'web' &&
      request.headers.origin &&
      !this.origins.includes(request.headers.origin)
    )
      return error(response, 403, 'PERMISSION_DENIED');
    if (
      method !== 'GET' &&
      clientType === 'web' &&
      refresh &&
      ['/api/v1/auth/refresh', '/api/v1/auth/logout'].includes(path)
    ) {
      if (
        !this.origins.includes(request.headers.origin ?? '') ||
        typeof request.headers['x-csrf-token'] !== 'string' ||
        !this.csrfValid(refresh, request.headers['x-csrf-token'])
      )
        return error(response, 403, 'PERMISSION_DENIED');
    }
    let ip: string;
    try {
      ip = gatewayClientIp(request);
    } catch {
      return error(response, 403, 'PERMISSION_DENIED');
    }
    // Typed codes get a few retries per window; the service also burns a code after 5 misses.
    const limit =
      path === '/api/v1/auth/email-verifications/confirm' || path === '/api/v1/auth/password-resets'
        ? [10, 900_000]
        : path.includes('password-reset-requests') ||
            path.includes('email-verifications') ||
            path.includes('register')
          ? [5, 3600_000]
          : path === '/api/v1/auth/reauthenticate' || path === '/api/v1/me/password'
            ? [5, 900_000]
            : path === '/api/v1/me/oauth/google'
              ? [10, 900_000]
              : path.includes('login') || path === '/api/v1/auth/google'
                ? [10, 60_000]
                : path.includes('refresh')
                  ? [60, 60_000]
                  : [120, 60_000];
    const ratePath = path.startsWith('/api/v1/me/sessions/') ? '/api/v1/me/sessions' : path;
    if (!this.limiter.check(`${ip}:${ratePath}`, limit[0]! * this.limitMultiplier, limit[1]!))
      return error(response, 429, 'RESOURCE_EXHAUSTED');
    const bearer = request.headers.authorization;
    // A resend without a bearer is the signed-out form ({ email }) used right after
    // registration; Identity answers it uniformly. With a bearer it stays account-bound.
    const protectedPath =
      path.startsWith('/api/v1/me') ||
      path === '/api/v1/auth/logout' ||
      path === '/api/v1/auth/reauthenticate' ||
      (path === '/api/v1/auth/email-verifications' && bearer !== undefined);
    if (protectedPath) {
      if (!bearer?.startsWith('Bearer ')) return error(response, 401, 'UNAUTHENTICATED');
      // Identity HTTP validates the bearer itself. These three operations must remain
      // available before the production business-session RPC allows an account.
      const accountAccess =
        process.env.WOLFARI_DEPLOYMENT_PROFILE === 'single-host-production' &&
        ((method === 'GET' && path === '/api/v1/me') ||
          path === '/api/v1/auth/logout' ||
          path === '/api/v1/auth/email-verifications');
      if (!accountAccess) {
        try {
          await this.validateSession(bearer.slice(7), currentCorrelationId());
        } catch (cause) {
          const code = (cause as { code?: number }).code;
          if (code === 7) return error(response, 403, 'PERMISSION_DENIED');
          return code === 16
            ? error(response, 401, 'UNAUTHENTICATED')
            : error(response, 503, 'SERVICE_UNAVAILABLE');
        }
      }
    }
    let body: Buffer | undefined;
    if (method !== 'GET') {
      try {
        body = await this.collect(request);
      } catch {
        return error(response, 413, 'VALIDATION_FAILED');
      }
    }
    if (path === '/api/v1/auth/refresh') {
      if (clientType === 'web') {
        if (!refresh || (body?.length && body.toString().trim() !== '{}'))
          return error(response, 400, 'VALIDATION_FAILED');
        try {
          body = Buffer.from(JSON.stringify({ refresh_token: decodeURIComponent(refresh) }));
        } catch {
          return error(response, 400, 'VALIDATION_FAILED');
        }
      } else {
        if (!body?.length) return error(response, 400, 'VALIDATION_FAILED');
      }
    }
    if (
      body?.length &&
      !path.endsWith('/avatar') &&
      !(request.headers['content-type'] ?? '').startsWith('application/json') &&
      path !== '/api/v1/auth/refresh'
    )
      return error(response, 400, 'VALIDATION_FAILED');
    const headers: Record<string, string> = {
      'x-service-secret': this.secret,
      'x-correlation-id': currentCorrelationId() ?? '',
      'x-client-type': String(clientType),
      'x-device-label': deviceLabel(request.headers['user-agent'] ?? '', String(clientType)),
    };
    if (bearer) headers.authorization = bearer;
    headers['content-type'] =
      path === '/api/v1/auth/refresh' && clientType === 'web'
        ? 'application/json'
        : String(request.headers['content-type'] ?? 'application/json');
    try {
      const upstream = await fetch(
        `${this.target}${(request.originalUrl ?? request.url ?? '').replace('/api/v1', '/internal/identity')}`,
        { method, headers, body, signal: AbortSignal.timeout(20_000) },
      );
      response.statusCode = upstream.status;
      const type = upstream.headers.get('content-type');
      if (type) response.setHeader('Content-Type', type);
      if (
        ['/api/v1/auth/login', '/api/v1/auth/google', '/api/v1/auth/refresh'].includes(path) &&
        upstream.ok
      ) {
        const message = (await upstream.json()) as { data?: Record<string, unknown> };
        if (clientType === 'web' && typeof message.data?.refresh_token === 'string') {
          this.setCookie(response, message.data.refresh_token);
          delete message.data.refresh_token;
        }
        response.end(JSON.stringify(message));
        return;
      }
      if (path === '/api/v1/auth/logout' && upstream.ok && clientType === 'web')
        this.setCookie(response, '');
      if (upstream.body) for await (const chunk of upstream.body) response.write(chunk);
      response.end();
    } catch {
      if (response.headersSent) response.destroy();
      else error(response, 503, 'SERVICE_UNAVAILABLE');
    }
  }

  close() {
    this.client.close();
  }
}

function deviceLabel(agent: string, client: string) {
  const os = /Android/i.test(agent)
    ? 'Android'
    : /iPhone|iPad/i.test(agent)
      ? 'iOS'
      : /Windows/i.test(agent)
        ? 'Windows'
        : /Macintosh/i.test(agent)
          ? 'macOS'
          : /Linux/i.test(agent)
            ? 'Linux'
            : '';
  const app =
    client === 'mobile'
      ? 'Mobile'
      : /Edg\//.test(agent)
        ? 'Edge'
        : /Chrome|CriOS/.test(agent)
          ? 'Chrome'
          : /Firefox|FxiOS/.test(agent)
            ? 'Firefox'
            : /Safari/.test(agent)
              ? 'Safari'
              : 'Web';
  return [app, os].filter(Boolean).join(' / ');
}
