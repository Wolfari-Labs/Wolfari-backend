import { expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { Metadata, status } from '@grpc/grpc-js';
import { ConfigService } from '@nestjs/config';
import { StaleCursorError } from './poi-catalog';
import { PlacesController } from './places.grpc';
import type { PlacesService } from './places.service';
it('Travel rejects missing/wrong service authentication before any provider call', async () => {
  const search = vi.fn(async () => ({ data: [] }));
  const controller = new PlacesController(
    { search } as unknown as PlacesService,
    new ConfigService({ GATEWAY_TRAVEL_SECRET: 's'.repeat(64) }),
  );
  const request = { query: '' };
  for (const [caller, secret] of [
    ['ApiGateway', 'wrong'],
    ['Other', 's'.repeat(64)],
    ['', ''],
  ]) {
    const metadata = new Metadata();
    metadata.set('x-caller-service', caller!);
    metadata.set('x-service-secret', secret!);
    await expect(controller.searchPlaces(request, metadata)).rejects.toThrow();
  }
  expect(search).not.toHaveBeenCalled();
  const metadata = new Metadata();
  metadata.set('x-caller-service', 'ApiGateway');
  metadata.set('x-service-secret', 's'.repeat(64));
  await expect(controller.searchPlaces(request, metadata)).resolves.toEqual({ data: [] });
  expect(search).toHaveBeenCalledTimes(1);
});

it('forwards cancellation to Travel work and removes the listener', async () => {
  const call = Object.assign(new EventEmitter(), { cancelled: false });
  const metadata = new Metadata();
  metadata.set('x-caller-service', 'ApiGateway');
  metadata.set('x-service-secret', 's'.repeat(64));
  const search = vi.fn(async (_request: unknown, signal: AbortSignal) => {
    call.emit('cancelled');
    signal.throwIfAborted();
  });
  const controller = new PlacesController(
    { search } as unknown as PlacesService,
    new ConfigService({ GATEWAY_TRAVEL_SECRET: 's'.repeat(64) }),
  );
  await expect(controller.searchPlaces({}, metadata,
    call as unknown as Parameters<typeof controller.searchPlaces>[2])).rejects.toThrow('Cancelled');
  expect(call.listenerCount('cancelled')).toBe(0);
});

it('guards highlights and maps a bad province to a client error', async () => {
  const highlights = vi.fn(async (): Promise<unknown> => { throw new Error('VALIDATION_FAILED'); });
  const controller = new PlacesController({ highlights } as unknown as PlacesService,
    new ConfigService({ GATEWAY_TRAVEL_SECRET: 's'.repeat(64) }));
  await expect(controller.getPlaceHighlights({ province_code: '48' }, new Metadata())).rejects.toThrow();
  expect(highlights).not.toHaveBeenCalled();
  const metadata = new Metadata();
  metadata.set('x-caller-service', 'ApiGateway');
  metadata.set('x-service-secret', 's'.repeat(64));
  await expect(controller.getPlaceHighlights({ province_code: 'xx' }, metadata)).rejects.toMatchObject({ error: { code: status.INVALID_ARGUMENT } });
});

it('guards GetPlace, and maps an unknown place and a stale cursor to client errors', async () => {
  const place = vi.fn(async (): Promise<unknown> => null);
  const search = vi.fn(async () => { throw new StaleCursorError(); });
  const controller = new PlacesController({ place, search } as unknown as PlacesService,
    new ConfigService({ GATEWAY_TRAVEL_SECRET: 's'.repeat(64) }));
  await expect(controller.getPlace({ place_id: 'ov-1' }, new Metadata())).rejects.toThrow();
  expect(place).not.toHaveBeenCalled();
  const metadata = new Metadata();
  metadata.set('x-caller-service', 'ApiGateway');
  metadata.set('x-service-secret', 's'.repeat(64));
  await expect(controller.getPlace({ place_id: 'ov-1' }, metadata)).rejects.toMatchObject({ error: { code: status.NOT_FOUND } });
  place.mockResolvedValueOnce({ data: { id: 'ov-1' } });
  await expect(controller.getPlace({ place_id: 'ov-1' }, metadata)).resolves.toEqual({ data: { id: 'ov-1' } });
  await expect(controller.searchPlaces({ query: 'x' }, metadata)).rejects.toMatchObject({ error: {
    code: status.INVALID_ARGUMENT, message: expect.stringContaining('PLACES_CURSOR_STALE'),
  } });
});
