import { describe, expect, it } from 'vitest';
import { parseCursor } from './trip.service';

const trip = '10000000-0000-4000-8000-000000000001';

describe('trip list overlap window', () => {
  const actor = '30000000-0000-4000-8000-000000000001';
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const base = {
    version: 1,
    actor_user_id: actor,
    lifecycle: null,
    created_at: '2026-11-01T00:00:00.000Z',
    id: trip,
  };
  const window = { from: '2027-07-12T00:00:00.000Z', to: '2027-07-16T00:00:00.000Z' };

  it('binds the cursor to the window it was issued for', () => {
    expect(parseCursor(encode({ ...base, window }), actor, null, window).id).toBe(trip);
    expect(() =>
      parseCursor(encode({ ...base, window }), actor, null, { ...window, to: window.from }),
    ).toThrow();
    // A cursor without a window cannot page a windowed list, and the reverse.
    expect(() => parseCursor(encode(base), actor, null, window)).toThrow();
    expect(() => parseCursor(encode({ ...base, window }), actor, null)).toThrow();
    expect(parseCursor(encode(base), actor, null).id).toBe(trip);
  });
});
