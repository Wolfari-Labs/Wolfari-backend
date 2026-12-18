import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error Operator tooling is ESM JavaScript.
import { checkRoute, validateCatalog } from './production-readiness.mjs';

afterEach(() => vi.unstubAllGlobals());

describe('single-host readiness', () => {
  it('rejects loading, incomplete, multiple and non-DSS snapshots as appropriate', () => {
    const catalog = { status: 'complete', provinces: 34, golden: 49 };
    expect(() => validateCatalog([catalog], false)).not.toThrow();
    for (const rows of [[], [catalog, catalog], [{ ...catalog, provinces: 33 }],
      [{ ...catalog, status: 'loading' }], [{ ...catalog, golden: 48 }]])
      expect(() => validateCatalog(rows, false)).toThrow('CATALOG_NOT_READY');
    expect(() => validateCatalog([catalog], true)).toThrow('CATALOG_NOT_READY');
    expect(() => validateCatalog([{ ...catalog, kind: 'dss-composite-v1' }], true)).not.toThrow();
  });
  it('only checks loopback OSRM and requires a real route response', async () => {
    const probe = vi.fn().mockResolvedValueOnce(Response.json({ code: 'NoRoute' }))
      .mockResolvedValueOnce(Response.json({ code: 'Ok', routes: [{ distance: 3200, duration: 560 }] }));
    vi.stubGlobal('fetch', probe);
    await expect(checkRoute('https://example.org')).rejects.toThrow('OSRM_ENDPOINT_INVALID');
    expect(probe).not.toHaveBeenCalled();
    await expect(checkRoute('http://127.0.0.1:5001')).rejects.toThrow('OSRM_NOT_READY');
    await checkRoute('http://127.0.0.1:5001');
    expect(probe).toHaveBeenCalledTimes(2);
  });
});
