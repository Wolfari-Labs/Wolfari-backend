import { describe, expect, it } from 'vitest';
import { tripOverlapFilter } from './trip-proxy';
import { ensureQuery, RequestError } from './trip-http';

const from = '2031-01-01T07:00:00+07:00';
const to = '2032-02-05T00:00:00Z';
function windowUrl(params: Record<string, string>) {
  return new URL('http://localhost/api/v1/trips?' + new URLSearchParams(params));
}

describe('Gateway trip overlap filter', () => {
  it('keeps unfiltered requests compatible and accepts an exact 400-day interval', () => {
    expect(tripOverlapFilter(windowUrl({}))).toEqual({});
    const range = tripOverlapFilter(windowUrl({ overlaps_from: from, overlaps_to: to }));
    expect(range).toEqual({
      overlaps_from: { seconds: String(Date.parse(from) / 1000), nanos: 0 },
      overlaps_to: { seconds: String(Date.parse(to) / 1000), nanos: 0 },
    });
  });
  it('rejects missing, duplicated, invalid, non-positive or overlong boundaries', () => {
    const invalid: Record<string, string>[] = [
      { overlaps_from: from },
      { overlaps_to: to },
      { overlaps_from: from, overlaps_to: from },
      { overlaps_from: to, overlaps_to: from },
      { overlaps_from: '2031-02-29T00:00:00Z', overlaps_to: to },
      { overlaps_from: from, overlaps_to: '2032-02-05T00:00:00.000000001Z' },
    ];
    for (const params of invalid)
      expect(() => tripOverlapFilter(windowUrl(params))).toThrow(RequestError);
    const url = windowUrl({ overlaps_from: from, overlaps_to: to });
    url.searchParams.append('overlaps_to', to);
    expect(() => ensureQuery(url, ['overlaps_from', 'overlaps_to'])).toThrow(RequestError);
  });
});
