import { describe, expect, it, vi } from 'vitest';
import { InvitationDeliveryService } from './invitation-delivery.service';

/** The service without its connections: only what one round of sending uses. */
function round(due: number, stopAfter = Infinity) {
  const delivered: number[] = [];
  const service = Object.assign(Object.create(InvitationDeliveryService.prototype) as object, {
    stopped: false,
    owner: 'worker',
    logger: { warn: vi.fn() },
    broker: async () => {},
    db: {
      query: vi.fn(async () => ({ rows: due > 0 ? [{ id: due-- }] : [] })),
    },
    async deliver(this: { stopped: boolean }, row: { id: number }) {
      delivered.push(row.id);
      if (delivered.length >= stopAfter) this.stopped = true;
    },
  }) as unknown as { tick(): Promise<void>; db: { query: ReturnType<typeof vi.fn> } };
  return { service, delivered };
}

describe('sending invitations', () => {
  it('sends everything that is due in one round, claiming one at a time', async () => {
    const { service, delivered } = round(20);
    await service.tick();
    expect(delivered).toHaveLength(20);
    expect(service.db.query).toHaveBeenCalledTimes(21);
  });
  it('keeps a round short enough to look after the broker again', async () => {
    const { service, delivered } = round(500);
    await service.tick();
    expect(delivered).toHaveLength(50);
  });
  it('stops between two mails when the service shuts down', async () => {
    const { service, delivered } = round(20, 3);
    await service.tick();
    expect(delivered).toHaveLength(3);
  });
});
