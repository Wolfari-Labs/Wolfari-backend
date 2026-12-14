import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { overlapWindow, parseCursor, TripError } from './trip.service';

const at = (nanos: number, seconds = 0) => ({ seconds: String(seconds), nanos });
const actor = randomUUID();

describe('Trip overlap filter and keyset cursor', () => {
  it('preserves nanoseconds for the cursor and applies a precision-safe PostgreSQL boundary', () => {
    expect(overlapWindow({})).toBeNull();
    expect(overlapWindow({ overlapsFrom: at(999), overlapsTo: at(1000) })).toEqual({
      from: '1970-01-01T00:00:00.000000999Z',
      to: '1970-01-01T00:00:00.000001000Z',
      lower: '1970-01-01T00:00:00.000000Z',
      upper: '1970-01-01T00:00:00.000001Z',
      includeUpper: false,
    });
    expect(overlapWindow({ overlapsFrom: at(0), overlapsTo: at(1) })).toMatchObject({
      includeUpper: true,
    });
    expect(overlapWindow({ overlapsFrom: at(0), overlapsTo: at(0, 400 * 86400) })).not.toBeNull();
    for (const input of [
      { overlapsFrom: at(0) },
      { overlapsTo: at(0) },
      { overlapsFrom: at(0), overlapsTo: at(0) },
      { overlapsFrom: at(0), overlapsTo: at(1, 400 * 86400) },
      { overlapsFrom: at(-1), overlapsTo: at(1) },
    ])
      expect(() => overlapWindow(input)).toThrow(TripError);
  });
  it('binds the exact window to the actor and lifecycle without dropping cursor microseconds', () => {
    const range = overlapWindow({ overlapsFrom: at(0), overlapsTo: at(1) })!;
    const entry = {
      version: 2,
      from: range.from,
      to: range.to,
      actor_user_id: actor,
      lifecycle: null,
      created_at: '2031-12-31T23:59:59.000001Z',
      id: randomUUID(),
    };
    const cursor = Buffer.from(JSON.stringify(entry)).toString('base64url');
    expect(parseCursor(cursor, actor, null, range)).toEqual({
      id: entry.id,
      createdAt: entry.created_at,
    });
    expect(() => parseCursor(cursor, actor, null)).toThrow(TripError);
    expect(() => parseCursor(cursor, randomUUID(), null, range)).toThrow(TripError);
    expect(() => parseCursor(cursor, actor, 'ARCHIVED', range)).toThrow(TripError);
    const shifted = overlapWindow({ overlapsFrom: at(0), overlapsTo: at(2) });
    expect(() => parseCursor(cursor, actor, null, shifted)).toThrow(TripError);
  });
});
