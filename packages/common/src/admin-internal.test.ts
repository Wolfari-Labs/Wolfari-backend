import { describe, expect, it } from 'vitest';
import {
  AdminError,
  adminFields,
  adminId,
  adminInstant,
  adminOperator,
  adminPage,
  adminPageOf,
  adminReason,
  foldedPattern,
} from './admin-internal';

const id = '20000000-0000-4000-8000-000000000002';
const secret = 's'.repeat(64);
const code = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return error instanceof AdminError ? `${error.status} ${error.code}` : error;
  }
  return 'accepted';
};

describe('internal admin helpers', () => {
  it('accepts an operator only with the full secret and a user id', () => {
    const headers = { 'x-service-secret': secret, 'x-admin-user-id': id.toUpperCase() };
    expect(adminOperator(headers, secret)).toBe(id);
    for (const [given, expected] of [
      [headers, undefined],
      [headers, ''],
      [{ ...headers, 'x-service-secret': '' }, ''],
      [{ ...headers, 'x-service-secret': 'short' }, 'short'],
      [{ ...headers, 'x-service-secret': 't'.repeat(64) }, secret],
      [{ ...headers, 'x-admin-user-id': 'someone' }, secret],
      [{ 'x-service-secret': secret }, secret],
    ] as const)
      expect(code(() => adminOperator(given, expected))).toBe('403 PERMISSION_DENIED');
  });

  it('rejects unknown, repeated and nested fields', () => {
    expect(adminFields({ q: 'a' }, ['q'])).toEqual({ q: 'a' });
    for (const input of [null, [], { x: 'a' }, { q: ['a', 'b'] }, { q: { a: '1' } }, { q: 1 }])
      expect(code(() => adminFields(input, ['q']))).toBe('400 VALIDATION_FAILED');
  });

  it('checks reasons, ids and instants', () => {
    expect(adminReason('  Báo cáo lừa đảo  ')).toBe('Báo cáo lừa đảo');
    for (const reason of [undefined, 'ngắn', ' '.repeat(20), 'x'.repeat(501), 'abcdefghij\u0000'])
      expect(code(() => adminReason(reason))).toBe('400 VALIDATION_FAILED');
    expect(code(() => adminId('1'))).toBe('404 RESOURCE_NOT_FOUND');
    expect(code(() => adminId('1', 'filter'))).toBe('400 VALIDATION_FAILED');
    expect(adminInstant('2026-12-23T00:00:00+07:00')).toBe('2026-12-22T17:00:00.000Z');
    expect(code(() => adminInstant('yesterday'))).toBe('400 VALIDATION_FAILED');
  });

  it('folds accents and keeps wildcards literal', () => {
    expect(foldedPattern(' Đà LẠT 100%_\\ ')).toBe('%da lat 100\\%\\_\\\\%');
    expect(foldedPattern('  ')).toBeNull();
    expect(code(() => foldedPattern('a'.repeat(101)))).toBe('400 VALIDATION_FAILED');
  });

  it('round-trips a cursor with microseconds and ends on the last page', () => {
    const rows = [1, 2].map((n) => ({ id, cursor_at: `2026-12-23 01:02:03.12345${n}` }));
    const page = adminPageOf(rows, 1, (row) => row.id);
    expect(page.items).toEqual([id]);
    expect(adminPage('1', page.next_cursor!)).toEqual({ limit: 1, at: rows[0]!.cursor_at, id });
    expect(adminPageOf(rows, 2, (row) => row.id).next_cursor).toBeNull();
    for (const [limit, cursor] of [['0'], ['101'], ['1e1'], ['1', 'abc'], ['1', 'W10']])
      expect(code(() => adminPage(limit, cursor))).toBe('400 VALIDATION_FAILED');
  });
});
