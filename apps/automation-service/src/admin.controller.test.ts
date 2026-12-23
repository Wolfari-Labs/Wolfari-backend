import { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import { connect } from 'amqplib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AutomationAdminService, DEAD_LETTERS } from './admin.controller';

vi.mock('amqplib', () => ({ connect: vi.fn() }));

const service = new AutomationAdminService(
  {} as DatabaseProvider,
  new ConfigService({ RABBITMQ_URL: 'amqp://127.0.0.1' }),
);
beforeEach(() => {
  vi.mocked(connect).mockReset();
});

describe('dead letter counts', () => {
  it('counts each queue on its own channel; a queue that does not exist is null, not zero', async () => {
    const close = vi.fn(async () => undefined);
    const checkQueue = vi.fn(async (queue: string) => {
      if (queue === DEAD_LETTERS.FINANCE) throw new Error('NOT_FOUND');
      return { messageCount: queue === DEAD_LETTERS.INVITATION ? 3 : 0 };
    });
    const createChannel = vi.fn(async () => ({ on: vi.fn(), checkQueue }));
    vi.mocked(connect).mockResolvedValue({ on: vi.fn(), createChannel, close } as never);
    expect(await service.deadLetters()).toEqual({
      ACCOUNT_EMAIL: 0,
      INVITATION: 3,
      PRICE_WATCH: 0,
      DRESSCODE: 0,
      FINANCE: null,
    });
    expect(createChannel).toHaveBeenCalledTimes(5);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('is null when the broker does not answer', async () => {
    vi.mocked(connect).mockRejectedValue(new Error('ECONNREFUSED'));
    expect(await service.deadLetters()).toBeNull();
  });
});
