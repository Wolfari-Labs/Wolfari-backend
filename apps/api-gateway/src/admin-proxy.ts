import { healthMetrics } from './health-metrics';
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
  [
    'GET',
    /^\/api\/v1\/admin\/(overview|users|trips|audit-logs|health|events|operations|jobs|payments|providers)$/,
  ],
  ['GET', new RegExp(`^/api/v1/admin/(users|trips)/${id}$`, 'i')],
  ['GET', new RegExp(`^/api/v1/admin/users/${id}/impact$`, 'i')],
  ['POST', new RegExp(`^/api/v1/admin/trips/${id}/support-view$`, 'i')],
  ['POST', new RegExp(`^/api/v1/admin/events/${id}/replay$`, 'i')],
  ['POST', new RegExp(`^/api/v1/admin/(operations|jobs)/${id}/retry$`, 'i')],
  ['PUT', /^\/api\/v1\/admin\/configs\/(travel|automation)\/[A-Z]{1,30}$/],
  ['POST', new RegExp(`^/api/v1/admin/users/${id}/(lock|unlock|revoke-sessions?)$`, 'i')],
];
const services = {
  identity: 'IDENTITY_HTTP_URL',
  trip: 'TRIP_HTTP_URL',
  travel: 'TRAVEL_HTTP_URL',
  finance: 'FINANCE_HTTP_URL',
  automation: 'AUTOMATION_HTTP_URL',
} as const;

type Request = IncomingMessage & { originalUrl?: string };
type Service = keyof typeof services;
/** The services that publish events. */
const hasEvents = (value: unknown): value is Service =>
  value === 'identity' || value === 'trip' || value === 'finance';
/** Every service keeps its own admin log. */
const isService = (value: unknown): value is Service =>
  typeof value === 'string' && Object.hasOwn(services, value);
type Data = Record<string, unknown>;
interface Answer {
  status: number;
  body: { data?: Data };
}
interface Operator {
  id: string;
  bearer: string;
  correlationId: string;
}
/** Trip and Finance return ids only; Identity owns the names. */
const NAMED: Record<string, string> = {
  owner_user_id: 'owner_name',
  user_id: 'name',
  holder_user_id: 'holder_name',
  actor_user_id: 'actor_name',
};

/**
 * Operator console (FR-AD01). Off (404) unless GATEWAY_ADMIN_ENABLED=true. The role comes from
 * Identity's database on every request; Identity checks it again before it reads or writes.
 */
export class AdminProxy {
  private readonly limiter = new Limit();
  private readonly enabled = process.env.GATEWAY_ADMIN_ENABLED === 'true';
  private readonly upstreams = {
    identity: {
      url: process.env.IDENTITY_HTTP_URL ?? '',
      secret: process.env.GATEWAY_IDENTITY_SECRET ?? '',
      path: '/internal/identity/admin',
    },
    trip: {
      url: process.env.TRIP_HTTP_URL ?? '',
      secret: process.env.GATEWAY_TRIP_SECRET ?? '',
      path: '/internal/admin',
    },
    finance: {
      url: process.env.FINANCE_HTTP_URL ?? '',
      secret: process.env.GATEWAY_FINANCE_SECRET ?? '',
      path: '/internal/admin',
    },
    travel: {
      url: process.env.TRAVEL_HTTP_URL ?? '',
      secret: process.env.GATEWAY_TRAVEL_SECRET ?? '',
      path: '/internal/admin',
    },
    automation: {
      url: process.env.AUTOMATION_HTTP_URL ?? '',
      secret: process.env.GATEWAY_AUTOMATION_SECRET ?? '',
      path: '/internal/admin',
    },
  };
  /** The console's own site; without one it is served by the user web. */
  private readonly origin = process.env.ADMIN_WEB_ORIGIN || process.env.WEB_ORIGIN || '';
  /** Above 1 only in local tests: production configuration must be 1, IdentityProxy validates it. */
  private readonly multiplier = Number(process.env.GATEWAY_LOCAL_RATE_LIMIT_MULTIPLIER || 1);

  constructor(private readonly validateSession: SessionValidator) {
    if (!['true', 'false', '', undefined].includes(process.env.GATEWAY_ADMIN_ENABLED))
      throw new Error('GATEWAY_ADMIN_ENABLED must be true or false');
    if (
      this.enabled &&
      (!isInternalHttpUrl(this.upstreams.identity.url) ||
        this.upstreams.identity.secret.length < 32 ||
        !URL.canParse(this.origin) ||
        new URL(this.origin).origin !== this.origin)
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
        (method === 'GET' ? 240 : 30) * this.multiplier,
        60_000,
      )
    )
      return fail(response, 429, 'RESOURCE_EXHAUSTED');

    // Authenticate before revealing which admin routes exist.
    const bearer = /^Bearer ([^\s]+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (!bearer) return fail(response, 401, 'UNAUTHENTICATED');
    const correlationId = currentCorrelationId() ?? '';
    let operator: Operator;
    try {
      const session = await this.validateSession(bearer, correlationId);
      if (session.system_role !== 2) return fail(response, 403, 'PERMISSION_DENIED');
      if (!session.user_id) throw new Error('SESSION_WITHOUT_USER');
      operator = { id: session.user_id, bearer, correlationId };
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

    let body: Data | undefined;
    try {
      if (method !== 'GET') body = await requestBody(request);
    } catch (cause) {
      if (cause instanceof RequestError) return fail(response, 400, 'VALIDATION_FAILED');
      throw cause;
    }
    try {
      const { status, body: result } = await this.route(
        method,
        url.pathname.slice(PREFIX.length),
        url.search,
        body,
        operator,
      );
      return json(response, status, result);
    } catch {
      return fail(response, 503, 'SERVICE_UNAVAILABLE', { retryable: true });
    }
  }

  private async route(
    method: string,
    path: string,
    search: string,
    body: Data | undefined,
    operator: Operator,
  ): Promise<Answer> {
    const call = (service: Service, to = path) => this.call(service, method, to, body, operator);

    if (path === '/overview') {
      const [identity, trips, states] = await Promise.all([
        call('identity', path + search),
        this.optional(call('trip')),
        this.serviceStates(),
      ]);
      if (identity.status === 200)
        identity.body.data = { ...identity.body.data, trips, services: states };
      return identity;
    }
    if (path.endsWith('/impact')) {
      // A count that could not be read is null, never zero.
      const [trips, funds] = await Promise.all([
        this.optional(call('trip')),
        this.optional(call('finance')),
      ]);
      return {
        status: 200,
        body: {
          data: { owned_trips: trips?.count ?? null, held_funds: funds?.count ?? null },
          meta: { correlation_id: operator.correlationId },
        } as Answer['body'],
      };
    }
    if (path === '/health') return this.health(operator);
    if (path === '/audit-logs' || path === '/events') {
      const query = new URLSearchParams(search);
      const chosen = query.getAll('service');
      query.delete('service');
      const service = chosen[0] ?? 'identity';
      const known = path === '/events' ? hasEvents(service) : isService(service);
      if (path === '/audit-logs' && chosen.length < 2 && (known || service === 'all'))
        return this.audit(
          service === 'all' ? (Object.keys(services) as Service[]) : [service as Service],
          query,
          operator,
        );
      if (chosen.length > 1 || !known) return this.invalid(operator);
      const answer = await call(service as Service, path + (query.size ? `?${query}` : ''));
      return service === 'identity' ? answer : this.withNames(answer, operator);
    }
    if (path.endsWith('/support-view')) {
      const { scope, ...rest } = body ?? {};
      if (scope !== 'PLAN' && scope !== 'FINANCE') return this.invalid(operator);
      const answer = await this.call(
        scope === 'PLAN' ? 'trip' : 'finance',
        method,
        path,
        rest,
        operator,
      );
      if (answer.status === 200) answer.body.data = { scope, ...answer.body.data };
      return this.withNames(answer, operator);
    }
    if (path.endsWith('/replay')) {
      const { service, ...rest } = body ?? {};
      if (!hasEvents(service)) return this.invalid(operator);
      return this.call(service, method, path, rest, operator);
    }
    if (path === '/providers') {
      const [travel, automation] = await Promise.all([
        this.optional(call('travel')),
        this.optional(call('automation')),
      ]);
      return {
        status: 200,
        body: {
          data: { travel: travel?.items ?? null, automation: automation?.items ?? null },
          meta: { correlation_id: operator.correlationId },
        } as Answer['body'],
      };
    }
    if (path.startsWith('/configs/')) {
      const [, , service, module] = path.split('/');
      return call(service as Service, `/configs/${module}`);
    }
    if (path === '/jobs') return call('automation', path + search);
    if (path.startsWith('/jobs/')) return call('automation');
    if (path === '/payments') return this.withNames(await call('finance', path + search), operator);
    if (path === '/operations') return this.withNames(await call('trip', path + search), operator);
    if (path.startsWith('/operations/')) return call('trip');
    if (path === '/trips') return this.withNames(await call('trip', path + search), operator);
    if (path.startsWith('/trips/')) {
      const [trip, fund] = await Promise.all([
        call('trip', path + search),
        this.optional(call('finance')),
      ]);
      if (trip.status === 200)
        trip.body.data = {
          ...trip.body.data,
          fund_status: fund ? (fund.status ?? 'NONE') : 'UNAVAILABLE',
        };
      return this.withNames(trip, operator);
    }
    return call('identity', path + search);
  }

  /**
   * The logs of one or all services, newest first. A cursor is a time and an id, so the same one
   * holds for every log: each service continues from the last row shown, whoever wrote it. With
   * several logs, one that does not answer is named in `unavailable` and the rest is still shown.
   */
  private async audit(
    from: Service[],
    query: URLSearchParams,
    operator: Operator,
  ): Promise<Answer> {
    const path = `/audit-logs${query.size ? `?${query}` : ''}`;
    const answers = await Promise.all(
      from.map(async (service) => {
        const answer = this.call(service, 'GET', path, undefined, operator);
        return { service, answer: await (from.length > 1 ? answer.catch(() => null) : answer) };
      }),
    );
    // A bad filter is bad everywhere, and so is a lost role; neither is a service that is down.
    const refused = answers.find(({ answer }) => answer && [400, 401, 403].includes(answer.status));
    if (refused?.answer) return refused.answer;
    if (from.length === 1 && answers[0]!.answer!.status !== 200) return answers[0]!.answer!;
    type Row = Data & { cursor: string };
    const pages = await Promise.all(
      answers.map(async ({ service, answer }) => {
        if (answer?.status !== 200) return null;
        const named = service === 'identity' ? answer : await this.withNames(answer, operator);
        const { items, next_cursor } = named.body.data as { items: Row[]; next_cursor: unknown };
        return { more: next_cursor !== null, items: items.map((row) => ({ ...row, service })) };
      }),
    );
    if (pages.every((page) => !page)) throw new Error('ADMIN_AUDIT_UNAVAILABLE');
    const place = (row: Row) => {
      const [at, id] = JSON.parse(
        Buffer.from(row.cursor, 'base64url').toString('utf8'),
      ) as string[];
      return `${at} ${id}`;
    };
    const rows = pages
      .flatMap((page) => page?.items ?? [])
      .map((row) => ({ row, place: place(row) }))
      .sort((a, b) => (a.place < b.place ? 1 : a.place > b.place ? -1 : 0));
    const limit = Number(query.get('limit') ?? 20);
    const shown = rows.slice(0, limit);
    const more = rows.length > limit || pages.some((page) => page?.more);
    return {
      status: 200,
      body: {
        data: {
          items: shown.map(({ row }) => ({ ...row, cursor: undefined })),
          next_cursor: more ? (shown.at(-1)?.row.cursor ?? null) : null,
          unavailable: from.filter((_, index) => !pages[index]),
        },
        meta: { correlation_id: operator.correlationId },
      } as Answer['body'],
    };
  }

  /** Each part answers for itself: null is "could not be read", never "nothing waiting". */
  private async health(operator: Operator): Promise<Answer> {
    const queue = (service: Service) =>
      this.optional(this.call(service, 'GET', '/queue', undefined, operator));
    const [states, identity, trip, finance, automation] = await Promise.all([
      this.serviceStates(),
      queue('identity'),
      queue('trip'),
      queue('finance'),
      queue('automation'),
    ]);
    return {
      status: 200,
      body: {
        data: {
          checked_at: new Date().toISOString(),
          services: states,
          metrics: {
            ...(await healthMetrics()),
            database: automation?.database ?? null,
            queued: automation?.queued ?? null,
            minio: automation?.minio ?? null,
          },
          events: {
            identity: identity?.events ?? null,
            trip: trip?.events ?? null,
            finance: finance?.events ?? null,
          },
          operations: trip?.operations ?? null,
          payments: finance?.payments ?? null,
          jobs: automation?.jobs ?? null,
          dead_letters: automation?.dead_letters ?? null,
        },
        meta: { correlation_id: operator.correlationId },
      } as Answer['body'],
    };
  }

  private async call(
    service: Service,
    method: string,
    path: string,
    body: Data | undefined,
    operator: Operator,
  ): Promise<Answer> {
    const upstream = this.upstreams[service];
    if (!isInternalHttpUrl(upstream.url) || upstream.secret.length < 32)
      throw new Error('ADMIN_UPSTREAM_NOT_CONFIGURED');
    const response = await fetch(upstream.url + upstream.path + path, {
      method,
      headers: {
        'x-service-secret': upstream.secret,
        'x-correlation-id': operator.correlationId,
        // Identity checks the session itself; the others trust the id confirmed for this request.
        ...(service === 'identity'
          ? { authorization: `Bearer ${operator.bearer}` }
          : { 'x-admin-user-id': operator.id }),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    return { status: response.status, body: (await response.json()) as Answer['body'] };
  }

  /** Data from a service the answer can do without. */
  private async optional(answer: Promise<Answer>): Promise<Data | null> {
    try {
      const { status, body } = await answer;
      return status === 200 ? (body.data ?? null) : null;
    } catch {
      return null;
    }
  }

  private invalid(operator: Operator): Answer {
    return {
      status: 400,
      body: {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Không thể hoàn tất yêu cầu',
          details: null,
          retryable: false,
        },
        meta: { correlation_id: operator.correlationId },
      } as Answer['body'],
    };
  }

  /** Adds names next to user ids. Without Identity's answer the names are null, not the page. */
  private async withNames(answer: Answer, operator: Operator): Promise<Answer> {
    if (answer.status !== 200) return answer;
    const found: Array<{ row: Data; key: string; id: string }> = [];
    const visit = (value: unknown) => {
      if (Array.isArray(value)) return value.forEach(visit);
      if (!value || typeof value !== 'object') return;
      const row = value as Data;
      for (const [key, name] of Object.entries(NAMED))
        if (key in row) {
          row[name] = null;
          if (typeof row[key] === 'string') found.push({ row, key: name, id: row[key] });
        }
      if (row.type === 'USER' && 'name' in row && typeof row.id === 'string')
        found.push({ row, key: 'name', id: row.id });
      Object.values(row).forEach(visit);
    };
    visit(answer.body.data);
    const ids = [...new Set(found.map((entry) => entry.id))].slice(0, 300);
    if (!ids.length) return answer;
    const names = await this.optional(
      this.call('identity', 'GET', `/names?ids=${ids.join()}`, undefined, operator),
    );
    for (const { row, key, id } of found) row[key] = names?.[id] ?? null;
    return answer;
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
