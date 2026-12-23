import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  currentCorrelationId,
  gatewayClientIp,
  isInternalHttpUrl,
  productionTransportBlocked,
} from '@wolfari/common';
import { Limit } from './identity-proxy';
import { checkDependency } from './readiness.controller';
import { fail, json, requestBody, RequestError, type SessionValidator } from './trip-http';

const PREFIX = '/api/v1/admin';
const id = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const routes: Array<[string, RegExp]> = [
  ['GET', /^\/api\/v1\/admin\/(overview|users|audit-logs)$/],
  ['GET', new RegExp(`^/api/v1/admin/users/${id}$`, 'i')],
  ['POST', new RegExp(`^/api/v1/admin/users/${id}/(lock|unlock|revoke-sessions)$`, 'i')],
];
const services = {
  identity: 'IDENTITY_HTTP_URL',
  trip: 'TRIP_HTTP_URL',
  travel: 'TRAVEL_HTTP_URL',
  finance: 'FINANCE_HTTP_URL',
  automation: 'AUTOMATION_HTTP_URL',
} as const;

type Request = IncomingMessage & { originalUrl?: string };

/**
 * Operator console (FR-AD01). Off (404) unless GATEWAY_ADMIN_ENABLED=true. The role comes from
 * Identity's database on every request; Identity checks it again before it reads or writes.
 */
export class AdminProxy {
  private readonly limiter = new Limit();
  private readonly enabled = process.env.GATEWAY_ADMIN_ENABLED === 'true';
  private readonly target = process.env.IDENTITY_HTTP_URL ?? '';
  private readonly secret = process.env.GATEWAY_IDENTITY_SECRET ?? '';
  private readonly origin = process.env.WEB_ORIGIN ?? '';

  constructor(private readonly validateSession: SessionValidator) {
    if (!['true', 'false', '', undefined].includes(process.env.GATEWAY_ADMIN_ENABLED))
      throw new Error('GATEWAY_ADMIN_ENABLED must be true or false');
    if (
      this.enabled &&
      (!isInternalHttpUrl(this.target) || this.secret.length < 32 || !this.origin)
    )
      throw new Error('Gateway admin configuration invalid');
    if (this.enabled && productionTransportBlocked())
      throw new Error('Gateway Identity transport requires TLS in production');
  }

  private url(request: Request) {
    return new URL(request.originalUrl ?? request.url ?? '/', 'http://localhost');
  }

  matches(request: Request): boolean {
    const { pathname } = this.url(request);
    return pathname === PREFIX || pathname.startsWith(`${PREFIX}/`);
  }

  async handle(request: Request, response: ServerResponse) {
    const method = request.method ?? '';
    const url = this.url(request);
    response.setHeader('Referrer-Policy', 'no-referrer');
    if (!this.enabled) return fail(response, 404, 'RESOURCE_NOT_FOUND');
    let ip: string;
    try {
      ip = gatewayClientIp(request);
    } catch {
      return fail(response, 403, 'PERMISSION_DENIED');
    }
    if (
      !this.limiter.check(
        `${ip}:${method === 'GET' ? 'read' : 'write'}`,
        method === 'GET' ? 240 : 30,
        60_000,
      )
    )
      return fail(response, 429, 'RESOURCE_EXHAUSTED');

    // Authenticate before revealing which admin routes exist.
    const bearer = /^Bearer ([^\s]+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (!bearer) return fail(response, 401, 'UNAUTHENTICATED');
    const correlationId = currentCorrelationId() ?? '';
    try {
      const session = await this.validateSession(bearer, correlationId);
      if (session.system_role !== 2) return fail(response, 403, 'PERMISSION_DENIED');
    } catch (cause) {
      const code = (cause as { code?: number }).code;
      if (code === 16) return fail(response, 401, 'UNAUTHENTICATED');
      if (code === 7) return fail(response, 403, 'PERMISSION_DENIED');
      return fail(response, 503, 'SERVICE_UNAVAILABLE', { retryable: true });
    }
    if (!routes.some(([verb, pattern]) => verb === method && pattern.test(url.pathname)))
      return fail(response, 404, 'RESOURCE_NOT_FOUND');
    // The console is web only; the bearer already defeats CSRF, this also stops foreign pages.
    if (method !== 'GET' && request.headers.origin !== this.origin)
      return fail(response, 403, 'PERMISSION_DENIED');

    let body: string | undefined;
    try {
      if (method !== 'GET') body = JSON.stringify(await requestBody(request));
    } catch (cause) {
      if (cause instanceof RequestError) return fail(response, 400, 'VALIDATION_FAILED');
      throw cause;
    }
    try {
      const upstream = await fetch(
        this.target + url.pathname.replace('/api/v1', '/internal/identity') + url.search,
        {
          method,
          headers: {
            'x-service-secret': this.secret,
            'x-correlation-id': correlationId,
            authorization: `Bearer ${bearer}`,
            ...(body ? { 'content-type': 'application/json' } : {}),
          },
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        },
      );
      const result = (await upstream.json()) as { data?: Record<string, unknown> };
      if (upstream.ok && url.pathname === `${PREFIX}/overview`)
        result.data = { ...result.data, services: await this.serviceStates() };
      return json(response, upstream.status, result);
    } catch {
      return fail(response, 503, 'SERVICE_UNAVAILABLE', { retryable: true });
    }
  }

  /** `unknown`: no address is configured for the service, so nothing was checked. */
  private async serviceStates() {
    return Object.fromEntries(
      await Promise.all(
        Object.entries(services).map(async ([name, key]) => [
          name,
          process.env[key] ? await checkDependency(process.env[key]) : 'unknown',
        ]),
      ),
    ) as Record<keyof typeof services, 'up' | 'down' | 'unknown'>;
  }
}
