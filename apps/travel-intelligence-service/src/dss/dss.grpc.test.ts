import { EventEmitter } from 'node:events';
import { Metadata, status, type ServerUnaryCall } from '@grpc/grpc-js';
import { ConfigService } from '@nestjs/config';
import { StructuredLogger } from '@wolfari/common';
import { afterEach, expect, it, vi } from 'vitest';
import { DssController } from './dss.grpc';
import type { DssService } from './dss.service';

afterEach(() => { vi.restoreAllMocks(); });
it('disabled DSS rejects both RPCs before reading the Plan; telemetry retains correlation and reason',async()=>{
  const service = { preview:vi.fn(), validate:vi.fn() };
  const secret='test-fixture-only-'.repeat(3);
  const config=new ConfigService({TRIP_TRAVEL_SECRET:secret,DSS_CAPABILITIES_ENABLED:'false'});
  const controller=new DssController(service as unknown as DssService,config);
  const metadata=new Metadata();
  const correlation='05108be5-06e9-4bc2-ac12-d2dd1c79ddb8';
  metadata.set('x-caller-service','Trip');
  metadata.set('x-service-secret',secret);
  metadata.set('x-correlation-id',correlation);
  const call=Object.assign(new EventEmitter(),{cancelled:false,getDeadline:()=>Date.now()+1000});
  const log=vi.spyOn(StructuredLogger.prototype,'warn').mockImplementation(()=>{});
  for(const rpc of ['validate','preview'] as const){
    await expect(controller[rpc]({snapshot_json:'private fixture',request_json:'{}'},metadata,
      call as unknown as ServerUnaryCall<unknown, unknown>)).rejects.toMatchObject({error:{code:status.UNAVAILABLE}});
    expect(service[rpc]).not.toHaveBeenCalled();
  }
  expect(log).toHaveBeenCalledTimes(2);
  expect(log.mock.calls[0][0]).toMatchObject({correlation_id:correlation,reason:'DSS_DISABLED'});
  expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
  expect(JSON.stringify(log.mock.calls)).not.toContain('private fixture');
});
