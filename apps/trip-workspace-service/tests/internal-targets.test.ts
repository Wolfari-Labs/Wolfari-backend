import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import { MemberProfilesService } from '../src/membership/member-profiles.service';
import { LifecycleFinanceClient } from '../src/operations/lifecycle-finance.client';
import type { LifecycleService } from '../src/operations/lifecycle.service';
import { TravelClient } from '../src/planning/travel.client';
import { TripInvitationsService } from '../src/trip-invitations.service';

type Values = Record<string, string>;

// The shell running the tests must not pick the mode: each test sets it in config or env.
beforeEach(() => {
  vi.stubEnv('WOLFARI_INTERNAL_NETWORK', undefined);
});
afterEach(() => vi.unstubAllEnvs());

const config = (values: Values) =>
  ({
    get: (key: string) => values[key],
    getOrThrow: (key: string) => {
      if (values[key] === undefined) throw new Error(`${key} missing`);
      return values[key];
    },
  }) as unknown as ConfigService;

// Each Trip client of another backend process, with the rest of its configuration valid.
const clients = [
  {
    name: 'MemberProfilesService',
    target: 'IDENTITY_GRPC_TARGET',
    secret: 'TRIP_IDENTITY_SECRET',
    service: 'identity-service',
    port: 3201,
    error: 'Invalid Trip Identity configuration',
    create: (values: Values) =>
      new MemberProfilesService({} as LifecycleService, {} as DatabaseProvider, config(values)),
  },
  {
    name: 'TripInvitationsService',
    target: 'IDENTITY_GRPC_TARGET',
    secret: 'TRIP_IDENTITY_SECRET',
    service: 'identity-service',
    port: 3201,
    error: 'Invalid Trip Identity configuration',
    create: (values: Values) =>
      new TripInvitationsService(
        {} as DatabaseProvider,
        config({
          TRIP_INVITATION_TOKEN_KEY: 'a'.repeat(64),
          TRIP_INVITATION_LINK_BASE_URL: 'https://app.example/invitations',
          ...values,
        }),
      ),
  },
  {
    name: 'LifecycleFinanceClient',
    target: 'FINANCE_GRPC_TARGET',
    secret: 'TRIP_FINANCE_SECRET',
    service: 'finance-service',
    port: 3204,
    error: 'Invalid Trip Finance configuration',
    create: (values: Values) => new LifecycleFinanceClient(config(values)),
  },
  {
    name: 'TravelClient',
    target: 'TRAVEL_GRPC_TARGET',
    secret: 'TRIP_TRAVEL_SECRET',
    service: 'travel-intelligence-service',
    port: 3203,
    error: 'Invalid Trip Travel configuration',
    create: (values: Values) => new TravelClient(config(values)),
  },
];

describe.each(clients)('$name gRPC target', ({ target, secret, service, port, error, create }) => {
  const named = `${service}:${port}`;
  const container = { WOLFARI_INTERNAL_NETWORK: 'container' };
  const values = (address: string, extra: Values = {}) => ({
    [target]: address,
    [secret]: 's'.repeat(32),
    ...extra,
  });
  // Building a client does not connect; shutting it down closes the channel again.
  const accepts = async (input: Values) => {
    await create(input).onApplicationShutdown();
  };

  it('accepts the loopback target in both modes', async () => {
    await accepts(values(`127.0.0.1:${port}`));
    await accepts(values(`127.0.0.1:${port}`, container));
  });

  it('accepts the Docker service name only in container mode', async () => {
    expect(() => create(values(named))).toThrow(error);
    expect(() => create(values(named, { WOLFARI_INTERNAL_NETWORK: 'loopback' }))).toThrow(error);
    await accepts(values(named, container));
    // compose.stack.yml sets the mode in the container environment.
    vi.stubEnv('WOLFARI_INTERNAL_NETWORK', 'container');
    await accepts(values(named));
  });

  it('keeps rejecting other hosts, a short secret and production in container mode', () => {
    for (const address of [`localhost:${port}`, `trip.example.com:${port}`, `${service}:80`])
      expect(() => create(values(address, container))).toThrow(error);
    expect(() => create(values(named, { ...container, [secret]: 'short' }))).toThrow(error);
    expect(() => create(values(named, { ...container, NODE_ENV: 'production' }))).toThrow(
      'not allowed in production',
    );
  });
});
