import {
  Catch,
  HttpException,
  type ArgumentsHost,
  type CanActivate,
  type ExceptionFilter,
  type ExecutionContext,
  createParamDecorator,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { currentCorrelationId } from './correlation';

/** Shared by the internal admin endpoints of Trip and Finance (docs/architecture/admin-console.md). */
export class AdminError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    readonly details: Record<string, unknown> | null = null,
  ) {
    super(code);
  }
}
const invalid = (): never => {
  throw new AdminError('VALIDATION_FAILED', 400);
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** The actions these services record for the console. */
export const ADMIN_SUPPORT_VIEWED = 'ADMIN_SUPPORT_VIEWED';
export const ADMIN_EVENT_REPLAYED = 'ADMIN_EVENT_REPLAYED';
export const ADMIN_OPERATION_RETRIED = 'ADMIN_OPERATION_RETRIED';
export const ADMIN_JOB_RETRIED = 'ADMIN_JOB_RETRIED';
/** Everything an audit log can hold. A service that never records an action has no rows for it. */
export const ADMIN_AUDIT_ACTIONS: readonly string[] = [
  'USER_LOCKED',
  'USER_UNLOCKED',
  'USER_SESSIONS_REVOKED',
  'ADMIN_GRANTED',
  'ADMIN_REVOKED',
  ADMIN_SUPPORT_VIEWED,
  ADMIN_EVENT_REPLAYED,
  ADMIN_OPERATION_RETRIED,
  ADMIN_JOB_RETRIED,
  'ADMIN_PROVIDER_UPDATED',
];

/**
 * Only the Gateway holds the secret, and it sends the operator id after Identity confirmed the
 * session and the ADMIN role for this very request.
 */
export function adminOperator(headers: IncomingHttpHeaders, expectedSecret: string | undefined) {
  const given = Buffer.from(String(headers['x-service-secret'] ?? ''));
  const expected = Buffer.from(expectedSecret ?? '');
  const actor = String(headers['x-admin-user-id'] ?? '');
  if (
    expected.length < 32 ||
    given.length !== expected.length ||
    !timingSafeEqual(given, expected) ||
    !uuid.test(actor)
  )
    throw new AdminError('PERMISSION_DENIED', 403);
  return actor.toLowerCase();
}

type AdminRequest = IncomingMessage & { adminOperatorId?: string };
/** For the whole controller, so that a new route cannot forget it. */
export const adminGuard = (secretName: string): CanActivate => ({
  canActivate(context) {
    const request = context.switchToHttp().getRequest<AdminRequest>();
    request.adminOperatorId = adminOperator(request.headers, process.env[secretName]);
    return true;
  },
});
/** The operator that `adminGuard` accepted. */
export const AdminOperator = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const operator = context.switchToHttp().getRequest<AdminRequest>().adminOperatorId;
  if (!operator) throw new AdminError('PERMISSION_DENIED', 403);
  return operator;
});

export const adminData = (value: unknown) => ({
  data: value,
  meta: { correlation_id: currentCorrelationId() },
});

/** Known fields only; repeated or nested query parameters are rejected, not merged. */
export function adminFields<K extends string>(input: unknown, allowed: K[]) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.entries(input).some(
      ([key, value]) => !allowed.includes(key as K) || typeof value !== 'string',
    )
  )
    return invalid();
  return input as Partial<Record<K, string>>;
}

/** A malformed id in a path is a missing resource; in a filter it is bad input. */
export function adminId(value: unknown, where: 'path' | 'filter' = 'path'): string {
  if (typeof value === 'string' && uuid.test(value)) return value.toLowerCase();
  throw where === 'path'
    ? new AdminError('RESOURCE_NOT_FOUND', 404)
    : new AdminError('VALIDATION_FAILED', 400);
}

export function adminReason(value: unknown): string {
  const reason = typeof value === 'string' ? value.trim() : '';
  const length = [...reason].length;
  return length < 10 || length > 500 || /[^\P{Cc}\n\r\t]/u.test(reason) ? invalid() : reason;
}

export function adminInstant(value: string | undefined): string | null {
  if (value === undefined) return null;
  const parsed = /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
  return Number.isNaN(parsed) ? invalid() : new Date(parsed).toISOString();
}

export function adminAction(value: string | undefined): string | null {
  return value === undefined ? null : ADMIN_AUDIT_ACTIONS.includes(value) ? value : invalid();
}

/** Lower case, no accents, đ as d. The column name is code, never input. */
export const foldedSql = (column: string) =>
  `replace(regexp_replace(normalize(lower(${column}),NFD),'[\\u0300-\\u036f]','','g'),'đ','d')`;
export function foldedPattern(value: string | undefined): string | null {
  const text = value?.trim() ?? '';
  if (text.length > 100) return invalid();
  if (!text) return null;
  const folded = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replaceAll('đ', 'd');
  return `%${folded.replace(/[\\%_]/g, '\\$&')}%`;
}

export interface AdminPage {
  limit: number;
  at: string | null;
  id: string | null;
}
/** Keyset page. `at` is PostgreSQL text in UTC, so microseconds survive the round trip. */
export function adminPage(rawLimit?: string, cursor?: string): AdminPage {
  const limit = rawLimit === undefined ? 20 : /^\d{1,3}$/.test(rawLimit) ? Number(rawLimit) : 0;
  if (limit < 1 || limit > 100) return invalid();
  if (cursor === undefined) return { limit, at: null, id: null };
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === 'string' &&
      /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?$/.test(value[0]) &&
      !Number.isNaN(Date.parse(value[0].replace(' ', 'T') + 'Z')) &&
      typeof value[1] === 'string' &&
      uuid.test(value[1])
    )
      return { limit, at: value[0], id: value[1] };
  } catch {
    // Reported below like any other malformed cursor.
  }
  return invalid();
}
/** The place of one row. The Gateway needs it per row to merge the logs of several services. */
export const adminCursor = (row: { id: string; cursor_at: string }) =>
  Buffer.from(JSON.stringify([row.cursor_at, row.id])).toString('base64url');
/** `rows` holds one row more than the page when there is a next page. */
export function adminPageOf<R extends { id: string; cursor_at: string }, T>(
  rows: R[],
  limit: number,
  project: (row: R) => T,
) {
  const shown = rows.slice(0, limit);
  const last = shown.at(-1);
  return {
    items: shown.map(project),
    next_cursor: rows.length > limit && last ? adminCursor(last) : null,
  };
}

/** Same error envelope as Identity; anything unexpected is a 503 without its cause. */
@Catch()
export class AdminErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<ServerResponse>();
    const known = error instanceof AdminError ? error : null;
    const status = known?.status ?? (error instanceof HttpException ? error.getStatus() : 503);
    response.statusCode = status;
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.end(
      JSON.stringify({
        error: {
          code: known?.code ?? (status < 500 ? 'VALIDATION_FAILED' : 'SERVICE_UNAVAILABLE'),
          message: 'Không thể hoàn tất yêu cầu',
          details: known?.details ?? null,
          retryable: status === 503,
        },
        meta: { correlation_id: currentCorrelationId() },
      }),
    );
  }
}
