import { describe, expect, it } from 'vitest';
import { validateSchedulePage, validationLegs, type ValidationActivity } from './index';
const M = 60000;
const base = Date.parse('2026-12-07T00:00:00Z');
const range = (a: number, b: number) => ({ startMs: base + a * M, endMs: base + b * M });
const row = (id: string, a: number, b: number, date = '2026-12-07'): ValidationActivity => ({
  id,
  date,
  ...range(a, b),
});
describe('DS04 compact temporal scan', () => {
  it('labels mock, stale or both independently, and counts each affected leg once', () => {
    const rows = [row('A', 0, 10), row('B', 15, 20)];
    const mock = validateSchedulePage(rows, [{ durationMs: 0, isMock: true }]);
    expect(mock.warnings.map((w) => w.reason)).toEqual(['MOCK_ROUTE_EVIDENCE']);
    const both = validateSchedulePage(rows, [{ durationMs: 0, isMock: true, stale: true }]);
    expect(both.unchecked_legs).toBe(1);
    expect(both.warnings.map((w) => w.reason)).toEqual([
      'STALE_ROUTE_EVIDENCE',
      'MOCK_ROUTE_EVIDENCE',
    ]);
  });
  it('streams every ordered warning to the result digest regardless of page boundaries', () => {
    const rows = [row('A', 0, 180), row('B', 40, 50), row('C', 70, 80)];
    const seen: unknown[][] = [];
    const page = validateSchedulePage(
      rows,
      [{ durationMs: 25 * M }],
      1,
      1,
      undefined,
      (...warning) => seen.push(warning),
    );
    expect(page.total_warnings).toBe(3);
    expect(seen).toEqual([
      ['OVERLAP', 0, 1, undefined],
      ['OVERLAP', 0, 2, undefined],
      ['INSUFFICIENT_TRAVEL_TIME', 1, 2, 5 * M],
    ]);
    expect(page.warnings).toHaveLength(1);
  });
  it('counts all nested and boundary pairs, distinguishes touching intervals', () => {
    const rows = [
      row('A', 0, 180),
      row('B', 60, 90),
      row('C', 120, 150),
      row('D', 180, 200, '2026-12-08'),
    ];
    const r = validateSchedulePage(rows, [{ durationMs: 0 }], 0, 1);
    expect(r).toMatchObject({
      total_warnings: 2,
      has_more: true,
      warnings: [{ reason: 'OVERLAP', activity_ids: ['A', 'B'] }],
    });
    expect(validateSchedulePage(rows, [{ durationMs: 0 }], 1, 1).warnings[0].activity_ids).toEqual([
      'A',
      'C',
    ]);
    expect(
      validateSchedulePage([row('A', 0, 20), row('B', 10, 25, '2026-12-08')], []).total_warnings,
    ).toBe(1);
  });
  it('reports exact travel deficit in ms and preserves position-time mismatch', () => {
    const rows = [row('A', 0, 60), row('B', 70, 120)];
    expect(validateSchedulePage(rows, [{ durationMs: 45 * M }]).warnings[0]).toMatchObject({
      missing_ms: 35 * M,
    });
    expect(validationLegs(rows.reverse())).toEqual([]);
    const r = validateSchedulePage(rows, []);
    expect(r.warnings.map((w) => w.reason)).toContain('ORDER_TIME_MISMATCH');
    expect(r.unchecked_legs).toBe(1);
  });
  it('retains all temporal results during outage and returns bounded pages at the policy limit', () => {
    const rows = Array.from({ length: 500 }, (_, i) => row(String(i), 10, 20));
    const r = validateSchedulePage(rows, [], 124740, 12, 'TRAVEL_UNAVAILABLE');
    expect(r).toMatchObject({ total_warnings: 124750, has_more: false });
    expect(r.warnings).toHaveLength(10);
    expect(() => validateSchedulePage([...rows, row('extra', 10, 20)], [])).toThrow(
      'DSS_SCOPE_TOO_LARGE',
    );
    expect(
      validateSchedulePage([row('a', 1, 2), row('b', 3, 4)], [], 0, 1, 'TRAVEL_MODE_NOT_PROVIDED'),
    ).toMatchObject({
      unchecked_legs: 1,
      travel_check: 'UNCHECKED',
      warnings: [{ reason: 'TRAVEL_MODE_NOT_PROVIDED' }],
    });
  });
});
