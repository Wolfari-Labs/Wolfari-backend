import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { CorrelationMiddleware } from '@wolfari/common';
import { TripCoverHttp, tripCoverRoute } from './trip-cover-http';

const trip = '20000000-0000-4000-8000-000000000001';
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0))
    await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('trip cover pictures', () => {
  it('answers a page of covers asked for at once, a few at a time', async () => {
    let running = 0;
    let most = 0;
    const call = vi.fn(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 15));
      running--;
      return { content: Buffer.from('jpeg'), mime_type: 'image/jpeg', size_bytes: 4 };
    });
    const covers = new TripCoverHttp(
      vi.fn().mockResolvedValue({ user_id: trip }),
      { call } as never,
      (value) => value,
    );
    const server = createServer((request, response) => {
      new CorrelationMiddleware().use(request, response, () => {
        const url = new URL(request.url!, 'http://localhost');
        void covers.handle(request, response, url, tripCoverRoute(url.pathname)!);
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const url = `http://127.0.0.1:${port}/api/v1/trips/${trip}/cover`;
    const statuses = await Promise.all(
      Array.from({ length: 24 }, async () => {
        const response = await fetch(url, { headers: { Authorization: 'Bearer fixture' } });
        await response.arrayBuffer();
        return response.status;
      }),
    );
    expect(statuses).toEqual(Array(24).fill(200));
    expect(most).toBeLessThanOrEqual(8);
  });
});
