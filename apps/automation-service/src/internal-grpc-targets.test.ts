import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import { DeliveryContextClient } from './delivery/delivery-context.client';
import { FinanceNotificationClient } from './finance-notification/finance-notification.client';
import { InvitationDeliveryService } from './invitation-delivery.service';
import { PriceWatchAccessService } from './price-watch/price-watch-access.service';

afterEach(() => vi.unstubAllEnvs());

const settings = {
  NODE_ENV: 'development',
  AUTOMATION_TRIP_SECRET: 'a'.repeat(32),
  AUTOMATION_IDENTITY_SECRET: 'b'.repeat(32),
  AUTOMATION_FINANCE_SECRET: 'c'.repeat(32),
  AUTOMATION_FINANCE_NOTIFICATION_ENABLED: 'true',
  RABBITMQ_URL: 'amqp://127.0.0.1',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1025',
};
const loopback = {
  TRIP_GRPC_TARGET: '127.0.0.1:3202',
  IDENTITY_GRPC_TARGET: '127.0.0.1:3201',
  FINANCE_GRPC_TARGET: '127.0.0.1:3204',
};
const services = {
  TRIP_GRPC_TARGET: 'trip-workspace-service:3202',
  IDENTITY_GRPC_TARGET: 'identity-service:3201',
  FINANCE_GRPC_TARGET: 'finance-service:3204',
};
type Create = (config: ConfigService) => { onApplicationShutdown(): unknown };
const clients: [string, Create, string][] = [
  [
    'Delivery context',
    (config) => new DeliveryContextClient(config, {} as PriceWatchAccessService),
    'Notification context configuration invalid',
  ],
  [
    'Finance notification',
    (config) => new FinanceNotificationClient(config),
    'Finance notification RPC configuration invalid',
  ],
  [
    'Invitation delivery',
    (config) => new InvitationDeliveryService({} as DatabaseProvider, config),
    'Invalid Automation Trip configuration',
  ],
  [
    'Price Watch access',
    (config) => new PriceWatchAccessService(config),
    'Automation Trip configuration invalid',
  ],
];

describe.each(clients)('%s gRPC targets', (_name, create, invalid) => {
  it('accepts Docker service names only in container network mode', async () => {
    vi.stubEnv('WOLFARI_INTERNAL_NETWORK', undefined);
    const container = { ...settings, WOLFARI_INTERNAL_NETWORK: 'container' };
    expect(() => create(new ConfigService({ ...settings, ...services }))).toThrow(invalid);
    // Each accepted configuration constructs without throwing; close its clients again.
    for (const values of [
      { ...settings, ...loopback },
      { ...container, ...loopback },
      { ...container, ...services },
    ])
      await create(new ConfigService(values)).onApplicationShutdown();
  });
});
