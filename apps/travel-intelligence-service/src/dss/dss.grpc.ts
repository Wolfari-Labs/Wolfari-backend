import { Controller } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GrpcMethod, RpcException } from '@nestjs/microservices';
import { status, type Metadata, type ServerUnaryCall } from '@grpc/grpc-js';
import { DSS_POLICY, validateRouteOrderRequest, DssInputError } from '@wolfari/dss-core';
import type { TravelV1 } from '@wolfari/contracts/grpc';
import { assertCaller } from '../gateway-caller';
import { DssService } from './dss.service';
import { ScopeLimit, type Snapshot } from './preview-input';

type Call = ServerUnaryCall<unknown, unknown>;
type Input = TravelV1.RecommendRouteOrderRequest | TravelV1.ValidateScheduleRequest;

@Controller()
export class DssController {
  constructor(
    private readonly service: DssService,
    private readonly config: ConfigService,
  ) {}
  @GrpcMethod('TravelService', 'RecommendRouteOrder')
  preview(input: TravelV1.RecommendRouteOrderRequest, metadata: Metadata, call: Call) {
    return this.handle(true, input, metadata, call);
  }
  @GrpcMethod('TravelService', 'ValidateSchedule')
  validate(input: TravelV1.ValidateScheduleRequest, metadata: Metadata, call: Call) {
    return this.handle(false, input, metadata, call);
  }
  private async handle(preview: boolean, input: Input, metadata: Metadata, call: Call) {
    assertCaller(this.config, metadata, ['Trip']);
    const abort = new AbortController();
    const cancel = () => abort.abort();
    call.once('cancelled', cancel);
    if (call.cancelled) cancel();
    const deadline = Math.min(Number(call.getDeadline()), Date.now() + DSS_POLICY.travelDeadlineMs);
    const signal = AbortSignal.any([
      abort.signal,
      AbortSignal.timeout(Math.max(0, deadline - Date.now())),
    ]);
    try {
      const snapshot: Snapshot = JSON.parse(input.snapshot_json ?? '');
      const request = JSON.parse(input.request_json ?? '');
      if (
        !snapshot ||
        !Array.isArray(snapshot.activities) ||
        !Array.isArray(snapshot.selected_locations) ||
        !Array.isArray(snapshot.candidates) ||
        typeof snapshot.timezone !== 'string'
      )
        throw new SyntaxError('Snapshot');
      if (preview) {
        validateRouteOrderRequest(request);
        return {
          result_json: JSON.stringify(
            await this.service.preview(snapshot, request, deadline, signal),
          ),
        };
      }
      if (request.travel_mode && !['DRIVING', 'WALKING', 'CYCLING'].includes(request.travel_mode))
        throw new SyntaxError('Mode');
      return {
        result_json: JSON.stringify(
          await this.service.validate(snapshot, request, deadline, signal),
        ),
      };
    } catch (e) {
      const queued = e instanceof Error && e.message === 'DSS_QUEUE_FULL';
      const inputError = e instanceof DssInputError;
      const code = queued
        ? 'RESOURCE_EXHAUSTED'
        : e instanceof ScopeLimit
          ? 'DSS_SCOPE_TOO_LARGE'
          : inputError
            ? e.code
            : e instanceof SyntaxError
              ? 'VALIDATION_FAILED'
              : 'SERVICE_UNAVAILABLE';
      const details = queued
        ? { reason: 'DSS_QUEUE_FULL' }
        : e instanceof ScopeLimit || (inputError && e.code === 'DSS_SCOPE_TOO_LARGE')
          ? { actual: e.actual, limit: e.limit, split_by: 'day' }
          : inputError
            ? { reason: e.reason }
            : null;
      throw new RpcException({
        code: queued
          ? status.RESOURCE_EXHAUSTED
          : code === 'SERVICE_UNAVAILABLE'
            ? status.UNAVAILABLE
            : status.INVALID_ARGUMENT,
        message: JSON.stringify({ code, details }),
      });
    } finally {
      call.off('cancelled', cancel);
    }
  }
}
