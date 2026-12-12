import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateDeploymentEnvironment } from './deployment';
import {
  internalBindHost,
  internalNetworkMode,
  internalNetworkModeFor,
  isInternalGrpcTarget,
  isInternalHttpUrl,
} from './internal-network';

afterEach(() => vi.unstubAllEnvs());

const config = (values: Record<string, unknown>) => ({ get: (key: string) => values[key] });

// Accepted in both modes.
const loopbackTargets = ['127.0.0.1:1024', '127.0.0.1:3201', '127.0.0.1:65535'];
// Accepted only in container mode: the Docker service names of the business services.
const serviceTargets = [
  'identity-service:3201',
  'trip-workspace-service:3202',
  'travel-intelligence-service:3203',
  'finance-service:3204',
  'automation-service:3205',
];
// Rejected in both modes.
const rejectedTargets = [
  '127.0.0.1:1023',
  '127.0.0.1:65536',
  '127.0.0.1:3.2',
  '127.0.0.1:',
  'localhost:3201',
  '[::1]:3201',
  '0.0.0.0:3201',
  '192.168.1.1:3201',
  'http://127.0.0.1:3201',
  '127.0.0.1:3201/path',
  ' 127.0.0.1:3201',
  'trip-workspace-service:80',
  'trip-workspace-service:65536',
  'trip-workspace-service',
  'trip.example.com:3202',
  'trip_workspace:3202',
  'Trip-Workspace-Service:3202',
  '-trip:3202',
  'trip-:3202',
  '1trip:3202',
  `${'a'.repeat(64)}:3202`,
  'trip-workspace-service:3202 ',
  // Well-formed names that are not business services: other containers of the stack, or names
  // Docker does not know.
  'trip-workspace:3202',
  'identity:3201',
  'ai:3201',
  'postgres:5432',
  'api-gateway:3000',
  'export-worker:3106',
  'dns:3201',
  'unix:3201',
  // Close to a service name, so a '-service' suffix rule or a prefix match would accept them.
  'trip-service:3202',
  'payment-service:3204',
  'identity-services:3201',
  'xidentity-service:3201',
  'identity-service.example.com:3201',
  'identity-service.:3201',
  '127.0.0.1.:3201',
];

describe('internal network mode', () => {
  it('defaults to loopback and accepts only loopback or container', () => {
    expect(internalNetworkMode({})).toBe('loopback');
    expect(internalNetworkMode({ WOLFARI_INTERNAL_NETWORK: '' })).toBe('loopback');
    expect(internalNetworkMode({ WOLFARI_INTERNAL_NETWORK: 'loopback' })).toBe('loopback');
    expect(internalNetworkMode({ WOLFARI_INTERNAL_NETWORK: 'container' })).toBe('container');
    for (const bad of ['Container', 'docker', 'host', ' container'])
      expect(() => internalNetworkMode({ WOLFARI_INTERNAL_NETWORK: bad })).toThrow(
        'WOLFARI_INTERNAL_NETWORK',
      );
  });

  it('refuses container mode in production, trial profile included', () => {
    for (const values of [
      { NODE_ENV: 'production' },
      { NODE_ENV: 'production', WOLFARI_DEPLOYMENT_PROFILE: 'single-host-trial' },
    ])
      expect(() =>
        internalNetworkMode({ ...values, WOLFARI_INTERNAL_NETWORK: 'container' }),
      ).toThrow('not allowed in production');
    expect(
      internalNetworkMode({ NODE_ENV: 'production', WOLFARI_INTERNAL_NETWORK: 'loopback' }),
    ).toBe('loopback');
  });

  it('reads process.env by default', () => {
    vi.stubEnv('WOLFARI_INTERNAL_NETWORK', 'container');
    vi.stubEnv('NODE_ENV', 'development');
    expect(internalNetworkMode()).toBe('container');
    expect(internalBindHost()).toBe('0.0.0.0');
    expect(isInternalGrpcTarget('trip-workspace-service:3202')).toBe(true);
  });

  it('reads Nest config, falling back to process.env, and refuses production from either', () => {
    expect(internalNetworkModeFor(config({ WOLFARI_INTERNAL_NETWORK: 'container' }))).toBe(
      'container',
    );
    vi.stubEnv('WOLFARI_INTERNAL_NETWORK', 'container');
    expect(internalNetworkModeFor(config({}))).toBe('container');
    expect(internalNetworkModeFor(config({ WOLFARI_INTERNAL_NETWORK: 'loopback' }))).toBe(
      'loopback',
    );
    expect(() =>
      internalNetworkModeFor(
        config({ WOLFARI_INTERNAL_NETWORK: 'container', NODE_ENV: 'production' }),
      ),
    ).toThrow('not allowed in production');
    vi.stubEnv('NODE_ENV', 'production');
    expect(() =>
      internalNetworkModeFor(
        config({ WOLFARI_INTERNAL_NETWORK: 'container', NODE_ENV: 'development' }),
      ),
    ).toThrow('not allowed in production');
  });

  it('binds loopback unless the process runs in container mode', () => {
    expect(internalBindHost('loopback')).toBe('127.0.0.1');
    expect(internalBindHost('container')).toBe('0.0.0.0');
    vi.stubEnv('WOLFARI_INTERNAL_NETWORK', '');
    expect(internalBindHost()).toBe('127.0.0.1');
  });
});

describe('internal gRPC targets', () => {
  it.each(loopbackTargets)('accepts %s in both modes', (target) => {
    expect(isInternalGrpcTarget(target, 'loopback')).toBe(true);
    expect(isInternalGrpcTarget(target, 'container')).toBe(true);
  });

  it.each(serviceTargets)('accepts the service name %s only in container mode', (target) => {
    expect(isInternalGrpcTarget(target, 'loopback')).toBe(false);
    expect(isInternalGrpcTarget(target, 'container')).toBe(true);
  });

  it.each(rejectedTargets)('rejects %s in both modes', (target) => {
    expect(isInternalGrpcTarget(target, 'loopback')).toBe(false);
    expect(isInternalGrpcTarget(target, 'container')).toBe(false);
  });
});

describe('internal HTTP base URLs', () => {
  it.each([
    ['http://127.0.0.1:3101', true, true],
    ['http://identity-service:3101', false, true],
    ['http://trip-workspace-service:3102', false, true],
    ['http://automation-service:3105', false, true],
    ['http://identity:3101', false, false],
    ['http://api-gateway:3000', false, false],
    ['http://trip-service:3102', false, false],
    ['http://identity-service.example.com:3101', false, false],
    ['http://identity-service.:3101', false, false],
    ['http://127.0.0.1.:3101', false, false],
    ['http://127.0.0.1:3101/', false, false],
    ['http://identity-service:3101/health', false, false],
    ['https://identity-service:3101', false, false],
    ['http://localhost:3101', false, false],
    ['http://identity-service', false, false],
    ['http://identity-service:80', false, false],
    ['http://identity.example.com:3101', false, false],
    ['http://user:pass@identity-service:3101', false, false],
    ['http://0.0.0.0:3101', false, false],
    ['127.0.0.1:3101', false, false],
  ] as const)('validates %s (loopback %s, container %s)', (url, loopback, container) => {
    expect(isInternalHttpUrl(url, 'loopback')).toBe(loopback);
    expect(isInternalHttpUrl(url, 'container')).toBe(container);
  });
});

describe('startup boundary', () => {
  const production = {
    NODE_ENV: 'production',
    WOLFARI_DEPLOYMENT_PROFILE: 'single-host-trial',
    WOLFARI_ISOLATED_ENV: '1',
    EXPORT_WORKER_PORT: '3106',
  };

  it('rejects an unknown network mode in every environment', () => {
    for (const NODE_ENV of ['development', 'test'])
      expect(() =>
        validateDeploymentEnvironment(
          { NODE_ENV, WOLFARI_INTERNAL_NETWORK: 'bridge' },
          'export-worker',
        ),
      ).toThrow('WOLFARI_INTERNAL_NETWORK');
  });

  it('starts a development app in container mode but never a production one', () => {
    expect(() =>
      validateDeploymentEnvironment(
        { NODE_ENV: 'development', WOLFARI_INTERNAL_NETWORK: 'container' },
        'export-worker',
      ),
    ).not.toThrow();
    expect(() => validateDeploymentEnvironment(production, 'export-worker')).not.toThrow();
    expect(() =>
      validateDeploymentEnvironment(
        { ...production, WOLFARI_INTERNAL_NETWORK: 'container' },
        'export-worker',
      ),
    ).toThrow('not allowed in production');
  });
});
