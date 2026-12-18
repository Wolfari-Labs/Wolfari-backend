import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkDependency, GatewayReadinessController } from './readiness.controller';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Gateway readiness dependency URLs', () => {
  it('requires all five real services for a production release, but keeps core readiness independent', async () => {
    vi.stubEnv('WOLFARI_DEPLOYMENT_PROFILE', 'single-host-production');
    vi.stubEnv('WOLFARI_INTERNAL_NETWORK', 'loopback');
    const services = ['identity-service', 'trip-workspace-service', 'travel-intelligence-service', 'finance-service', 'automation-service'];
    for (const [i, key] of ['IDENTITY', 'TRIP', 'TRAVEL', 'FINANCE', 'AUTOMATION'].entries())
      vi.stubEnv(key + '_HTTP_URL', 'http://127.0.0.1:' + (3101 + i));
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      Response.json({ status: 'ok', service: services[Number(new URL(url).port) - 3101] }),
    ));
    const gateway = new GatewayReadinessController();
    expect((await gateway.dependencies()).checks.travel).toBe('up');
    for (const target of ['http://127.0.0.1:3102', undefined]) {
      vi.stubEnv('TRAVEL_HTTP_URL', target);
      await expect(gateway.dependencies()).rejects.toMatchObject({ status: 503 });
      expect((await gateway.ready()).status).toBe('ok');
    }
  });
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
