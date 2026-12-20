import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, type ClientUnaryCall } from '@grpc/grpc-js';
import { isInternalGrpcTarget } from '@wolfari/common';
import { FinanceClient } from './finance-client';
import { GatewayRouter } from './gateway-router';
import { IdentityProxy } from './identity-proxy';
import { PlacesProxy } from './places-proxy';
import { PoiImageHttp } from './poi-image-http';
import { TravelPlacesProxy } from './travel-places-proxy';
import { TravelProxy } from './travel-proxy';
import type { SessionValidator } from './trip-http';
import { TripToolsProxy } from './trip-tools-proxy';

// Loopback unless a test sets the mode, even if the shell exports WOLFARI_INTERNAL_NETWORK.
beforeEach(() => vi.stubEnv('WOLFARI_INTERNAL_NETWORK', ''));
afterEach(() => vi.unstubAllEnvs());

const targets = [
  ['127.0.0.1:1024', true],
  ['127.0.0.1:3201', true],
  ['127.0.0.1:65535', true],
  ['127.0.0.1:1023', false],
  ['127.0.0.1:65536', false],
  ['127.0.0.1:3.2', false],
  ['127.0.0.1:', false],
  ['localhost:3201', false],
  ['[::1]:3201', false],
  ['0.0.0.0:3201', false],
  ['192.168.1.1:3201', false],
  ['http://127.0.0.1:3201', false],
  ['127.0.0.1:3201/path', false],
  [' 127.0.0.1:3201', false],
] as const;

describe('shared Gateway gRPC target validation', () => {
  it.each(targets)('validates %s as %s', (target, accepted) => {
    expect(isInternalGrpcTarget(target)).toBe(accepted);
  });

  it.each(targets)('keeps Identity constructor validation for %s', (target, accepted) => {
    for (const [key, value] of Object.entries({
      NODE_ENV: 'test',
      IDENTITY_HTTP_URL: 'http://127.0.0.1:3101',
      IDENTITY_GRPC_TARGET: target,
      GATEWAY_IDENTITY_SECRET: 's'.repeat(64),
      GATEWAY_CSRF_KEY: 'c'.repeat(64),
      WEB_ORIGIN: 'http://localhost:5173',
      GATEWAY_LOCAL_RATE_LIMIT_MULTIPLIER: '1',
    }))
      vi.stubEnv(key, value);

    if (accepted) {
      const proxy = new IdentityProxy();
      proxy.close();
    } else {
      expect(() => new IdentityProxy()).toThrow('Gateway Identity configuration invalid');
    }
  });
});

// compose.stack.yml: each app runs in its own container, reached by its Docker service name.
const serviceTargets = [
  ['identity-service:3201', true],
  ['trip-workspace-service:3202', true],
  ['identity-service:1023', false],
  ['identity.example.com:3201', false],
  ['Identity-Service:3201', false],
] as const;

function stubGatewayEnv(values: Record<string, string>) {
  for (const [key, value] of Object.entries({
    NODE_ENV: 'test',
    GATEWAY_IDENTITY_SECRET: 's'.repeat(64),
    GATEWAY_CSRF_KEY: 'c'.repeat(64),
    WEB_ORIGIN: 'http://localhost:5173',
    GATEWAY_LOCAL_RATE_LIMIT_MULTIPLIER: '1',
    ...values,
  }))
    vi.stubEnv(key, value);
}

describe('Gateway targets in container network mode', () => {
  it.each(serviceTargets)('validates %s as %s only in container mode', (target, accepted) => {
    vi.stubEnv('WOLFARI_INTERNAL_NETWORK', '');
    expect(isInternalGrpcTarget(target)).toBe(false);
    vi.stubEnv('WOLFARI_INTERNAL_NETWORK', 'container');
    expect(isInternalGrpcTarget(target)).toBe(accepted);
  });

  it.each(targets)('keeps %s as %s in container mode', (target, accepted) => {
    vi.stubEnv('WOLFARI_INTERNAL_NETWORK', 'container');
    expect(isInternalGrpcTarget(target)).toBe(accepted);
  });

  it.each([
    ['http://identity-service:3101', 'identity-service:3201', false, true],
    ['http://identity-service:3101', '127.0.0.1:3201', false, true],
    ['http://127.0.0.1:3101', 'identity-service:3201', false, true],
    ['http://127.0.0.1:3101', '127.0.0.1:3201', true, true],
    ['http://identity.example.com:3101', 'identity-service:3201', false, false],
    ['http://identity-service:3101/', 'identity-service:3201', false, false],
    ['http://identity-service:3101', 'identity.example.com:3201', false, false],
  ] as const)(
    'validates Identity %s and %s (loopback %s, container %s)',
    (url, target, loopback, container) => {
      for (const [mode, accepted] of [
        ['', loopback],
        ['container', container],
      ] as const) {
        stubGatewayEnv({
          WOLFARI_INTERNAL_NETWORK: mode,
          IDENTITY_HTTP_URL: url,
          IDENTITY_GRPC_TARGET: target,
        });
        if (accepted) new IdentityProxy().close();
        else expect(() => new IdentityProxy()).toThrow('Gateway Identity configuration invalid');
      }
    },
  );

  it('builds every Gateway proxy from Docker service names only in container mode', () => {
    stubGatewayEnv({
      WOLFARI_INTERNAL_NETWORK: 'container',
      IDENTITY_HTTP_URL: 'http://identity-service:3101',
      IDENTITY_GRPC_TARGET: 'identity-service:3201',
      TRIP_GRPC_TARGET: 'trip-workspace-service:3202',
      TRAVEL_GRPC_TARGET: 'travel-intelligence-service:3203',
      FINANCE_GRPC_TARGET: 'finance-service:3204',
      AUTOMATION_GRPC_TARGET: 'automation-service:3205',
      GATEWAY_TRIP_SECRET: 't'.repeat(64),
      GATEWAY_TRAVEL_SECRET: 'v'.repeat(64),
      GATEWAY_FINANCE_SECRET: 'f'.repeat(64),
      GATEWAY_AUTOMATION_SECRET: 'a'.repeat(64),
    });
    new GatewayRouter().onApplicationShutdown();
    vi.stubEnv('WOLFARI_INTERNAL_NETWORK', '');
    expect(() => new GatewayRouter()).toThrow('Gateway Identity configuration invalid');
  });
});

// These sites check their target per call, or skip an optional client, so building the router
// above does not exercise them.
describe('Gateway clients that check their target late, in container network mode', () => {
  // Answers in-process, so a target that passes validation never reaches the network.
  const answer = () =>
    vi.spyOn(Client.prototype, 'makeUnaryRequest').mockImplementation((...args: unknown[]) => {
      (args.at(-1) as (error: null, response: object) => void)(null, {});
      return {} as ClientUnaryCall;
    });
  const validate = vi.fn() as unknown as SessionValidator;
  afterEach(() => vi.restoreAllMocks());

  it('calls Finance, receipt files included, by its service name only in container mode', async () => {
    answer();
    const finance = new FinanceClient('finance-service:3204', 'f'.repeat(64));
    const { signal } = new AbortController();
    const receipt = () => finance.callFile('DownloadFinanceReceipt', {}, 'c', signal);
    try {
      await expect(finance.call('GetFund', {}, 'c')).rejects.toThrow(
        'Finance transport unavailable',
      );
      await expect(receipt()).rejects.toThrow('Finance transport unavailable');
      vi.stubEnv('WOLFARI_INTERNAL_NETWORK', 'container');
      await expect(finance.call('GetFund', {}, 'c')).resolves.toEqual({});
      await expect(receipt()).resolves.toEqual({});
    } finally {
      finance.close();
    }
  });

  it('calls Travel for place search, routes and weather by its service name only in container mode', async () => {
    answer();
    stubGatewayEnv({
      // PlacesProxy needs a valid Trip target when it is built, in loopback mode here.
      TRIP_GRPC_TARGET: '127.0.0.1:3202',
      GATEWAY_TRIP_SECRET: 't'.repeat(64),
      TRAVEL_GRPC_TARGET: 'travel-intelligence-service:3203',
      GATEWAY_TRAVEL_SECRET: 'v'.repeat(64),
    });
    const places = new PlacesProxy(validate);
    const travel = new TravelProxy(validate);
    type Rpc = (input: object, correlation: string, name?: string) => Promise<unknown>;
    // Started one at a time, so no rejection is left unhandled while another is awaited.
    const calls = [
      () =>
        (
          places as unknown as {
            search: (input: object, correlation: string, signal: AbortSignal) => Promise<unknown>;
          }
        ).search({}, 'c', new AbortController().signal),
      () => (travel as unknown as { getRoute: Rpc }).getRoute({}, 'c', 'GetRoute'),
      () => (travel as unknown as { getRoute: Rpc }).getRoute({}, 'c', 'GetWeather'),
    ];
    try {
      for (const call of calls) await expect(call()).rejects.toThrow('Travel unavailable');
      vi.stubEnv('WOLFARI_INTERNAL_NETWORK', 'container');
      for (const call of calls) await expect(call()).resolves.toEqual({});
    } finally {
      places.close();
      travel.close();
    }
  });

  it('calls Travel for POI images by its service name only in container mode', async () => {
    answer();
    stubGatewayEnv({
      TRAVEL_GRPC_TARGET: 'travel-intelligence-service:3203',
      GATEWAY_TRAVEL_SECRET: 'v'.repeat(64),
    });
    const images = new PoiImageHttp();
    const grpc = (input: { sha256: string; width: number }) =>
      (images as unknown as { grpc(value: typeof input): Promise<unknown> }).grpc(input);
    try {
      await expect(grpc({ sha256: 'a'.repeat(64), width: 320 })).rejects.toThrow(
        'Travel unavailable',
      );
      vi.stubEnv('WOLFARI_INTERNAL_NETWORK', 'container');
      await expect(grpc({ sha256: 'a'.repeat(64), width: 320 })).resolves.toEqual({});
    } finally {
      images.close();
    }
  });

  it.each([
    ['', false],
    ['container', true],
  ] as const)(
    "creates the optional Travel, Trip and Automation clients from service names (mode '%s')",
    (mode, created) => {
      stubGatewayEnv({
        WOLFARI_INTERNAL_NETWORK: mode,
        TRIP_GRPC_TARGET: 'trip-workspace-service:3202',
        TRAVEL_GRPC_TARGET: 'travel-intelligence-service:3203',
        AUTOMATION_GRPC_TARGET: 'automation-service:3205',
        GATEWAY_TRIP_SECRET: 't'.repeat(64),
        GATEWAY_TRAVEL_SECRET: 'v'.repeat(64),
        GATEWAY_AUTOMATION_SECRET: 'a'.repeat(64),
      });
      const places = new TravelPlacesProxy(validate);
      try {
        expect(Boolean((places as unknown as { client?: unknown }).client)).toBe(created);
        expect(Boolean((places as unknown as { trip?: unknown }).trip)).toBe(created);
      } finally {
        places.close();
      }
      // TripToolsProxy requires its Trip client, so give it a target every mode accepts.
      vi.stubEnv('TRIP_GRPC_TARGET', '127.0.0.1:3202');
      const tools = new TripToolsProxy(validate);
      try {
        expect(Boolean((tools as unknown as { automation?: unknown }).automation)).toBe(created);
      } finally {
        tools.close();
      }
    },
  );
});
