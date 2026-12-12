import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkDependency } from './readiness.controller';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Gateway readiness dependency URLs', () => {
  it('probes Docker service names only in container mode and keeps loopback', async () => {
    const probe = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', probe);
    vi.stubEnv('WOLFARI_INTERNAL_NETWORK', '');
    expect(await checkDependency('http://identity-service:3101')).toBe('down');
    expect(await checkDependency('http://127.0.0.1:3101')).toBe('up');
    vi.stubEnv('WOLFARI_INTERNAL_NETWORK', 'container');
    expect(await checkDependency('http://identity-service:3101')).toBe('up');
    expect(await checkDependency('http://127.0.0.1:3101')).toBe('up');
    for (const target of [
      undefined,
      'http://identity.example.com:3101',
      'http://identity-service:3101/',
    ])
      expect(await checkDependency(target)).toBe('down');
    // Rejected URLs answer 'down' without a request.
    expect(probe.mock.calls.map(([url]) => url)).toEqual([
      'http://127.0.0.1:3101/health/ready',
      'http://identity-service:3101/health/ready',
      'http://127.0.0.1:3101/health/ready',
    ]);
  });
});
