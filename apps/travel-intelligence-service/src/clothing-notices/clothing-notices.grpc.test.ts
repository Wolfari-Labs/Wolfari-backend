import { ConfigService } from '@nestjs/config';
import { Metadata, status } from '@grpc/grpc-js';
import { RpcException } from '@nestjs/microservices';
import { describe, expect, it, vi } from 'vitest';
import { ClothingNoticesController } from './clothing-notices.grpc';
import type { ClothingNoticesService } from './clothing-notices.service';

const secret = 's'.repeat(64);
function metadata(caller = 'Trip', value = secret) {
  const result = new Metadata();
  result.set('x-caller-service', caller);
  result.set('x-service-secret', value);
  return result;
}
function setup() {
  const evaluate = vi.fn(async () => ({ rule_version: '2.1' }));
  const controller = new ClothingNoticesController(
    { evaluate } as unknown as ClothingNoticesService,
    new ConfigService({ TRIP_TRAVEL_SECRET: secret, GATEWAY_TRAVEL_SECRET: secret }),
  );
  return { evaluate, controller };
}
async function code(result: Promise<unknown>) {
  try {
    await result;
    throw new Error('Expected RPC failure');
  } catch (error) {
    expect(error).toBeInstanceOf(RpcException);
    return (error as RpcException).getError() as { code: number };
  }
}

describe('EvaluateClothingNotices RPC', () => {
  it('accepts only an authenticated Trip caller before invoking the service', async () => {
    const f = setup();
    for (const auth of [
      undefined,
      metadata('ApiGateway'),
      metadata('Travel'),
      metadata('Trip', 'bad'),
    ])
      expect((await code(f.controller.evaluate({ context_json: '{}' }, auth))).code).toBe(
        status.PERMISSION_DENIED,
      );
    expect(f.evaluate).not.toHaveBeenCalled();
    await expect(
      f.controller.evaluate({ context_json: '{"activities":[]}' }, metadata()),
    ).resolves.toEqual({ result_json: '{"rule_version":"2.1"}' });
    expect(f.evaluate).toHaveBeenCalledExactlyOnceWith({ activities: [] });
  });

  it('rejects missing, malformed or oversized JSON', async () => {
    const f = setup();
    for (const request of [{}, { context_json: '{' }, { context_json: 'é'.repeat(140_000) }])
      expect((await code(f.controller.evaluate(request, metadata()))).code).toBe(
        status.INVALID_ARGUMENT,
      );
    expect(f.evaluate).not.toHaveBeenCalled();
  });

  it('maps validation separately from service outages without exposing internals', async () => {
    const f = setup();
    f.evaluate.mockRejectedValueOnce(new Error('VALIDATION_FAILED'));
    expect((await code(f.controller.evaluate({ context_json: '{}' }, metadata()))).code).toBe(
      status.INVALID_ARGUMENT,
    );
    f.evaluate.mockRejectedValueOnce(new Error('private database detail'));
    const error = await code(f.controller.evaluate({ context_json: '{}' }, metadata()));
    expect(error.code).toBe(status.UNAVAILABLE);
    expect(JSON.stringify(error)).not.toContain('private');
  });
});
