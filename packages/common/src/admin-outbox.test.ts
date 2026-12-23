import { describe, expect, it, vi } from 'vitest';
import { AdminError } from './admin-internal';
import { adminErrorCode, AdminOutbox } from './admin-outbox';

const id = '20000000-0000-4000-8000-000000000002';
const outbox = (rows: object[]) => {
  const query = vi.fn(async (sql: string) => ({ rows: sql.startsWith('SELECT') ? rows : [] }));
  const client = { query } as never;
  const db = { query, withTransaction: (work: (c: never) => unknown) => work(client) } as never;
  return { query, admin: new AdminOutbox(db) };
};

describe('admin outbox', () => {
  it('shows error codes but no free text', () => {
    expect(adminErrorCode(null)).toBeNull();
    expect(adminErrorCode('PUBLISH_FAILED')).toBe('PUBLISH_FAILED');
    for (const text of ['', 'to a@example.test', 'A b', 'OPERATOR_REPLAY:x', 'X'.repeat(81)])
      expect(adminErrorCode(text)).toBe('OTHER');
  });

  it('replays failed events only, and checks the input before the database', async () => {
    const record = vi.fn(async () => undefined);
    const reason = 'Đã sửa nguyên nhân';
    const failed = outbox([{ event_id: id, status: 'FAILED' }]);
    expect(await failed.admin.replay(id, reason, record)).toEqual({
      event_id: id,
      status: 'PENDING',
    });
    expect(record).toHaveBeenCalledTimes(1);
    for (const [rows, raw, why, status] of [
      [[{ status: 'PENDING' }], id, reason, 409],
      [[{ status: 'PUBLISHED' }], id, reason, 409],
      [[], id, reason, 404],
      [[], 'x', reason, 404],
      [[], id, 'ngắn', 400],
    ] as const) {
      const { admin, query } = outbox([...rows]);
      const refused = admin.replay(raw, why, record);
      await expect(refused).rejects.toBeInstanceOf(AdminError);
      await expect(refused).rejects.toMatchObject({ status });
      expect(query.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false);
    }
    expect(record).toHaveBeenCalledTimes(1);
  });
});
