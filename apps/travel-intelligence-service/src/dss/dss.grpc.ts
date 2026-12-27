import { Controller } from '@nestjs/common';
import { normalizeCorrelationId, StructuredLogger } from '@wolfari/common';
import { ConfigService } from '@nestjs/config';
import { GrpcMethod, RpcException } from '@nestjs/microservices';
import { status, type Metadata, type ServerUnaryCall } from '@grpc/grpc-js';
import {
  DSS_POLICY,
  DssInputError,
  parseAssignDaysRequest,
  validateRouteOrderRequest,
} from '@wolfari/dss-core';
import type { TravelV1 } from '@wolfari/contracts/grpc';
import { assertCaller } from '../gateway-caller';
import { DssService } from './dss.service';
import { ScopeLimit, type Snapshot } from './preview-input';

type Call = ServerUnaryCall<unknown, unknown>;
type Input = TravelV1.RecommendRouteOrderRequest | TravelV1.ValidateScheduleRequest;

@Controller()
export class DssController {
  private readonly logger = new StructuredLogger('travel-intelligence-service');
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
    const started = performance.now();
    const event = {
      operation: preview ? 'DSS_PREVIEW' : 'DSS_VALIDATE',
      correlation_id: normalizeCorrelationId(metadata.get('x-correlation-id')[0]),
    };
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
      if (this.config.get<string>('DSS_CAPABILITIES_ENABLED') === 'false') {
        throw Error('DSS_DISABLED');
      }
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
      if (preview && request?.kind === 'ASSIGN_DAYS') {
        const trip = parseAssignDaysRequest(request);
        const result = await this.service.assignDays(snapshot, trip, deadline, signal);
        this.logger.log({ ...event, operation: 'DSS_ASSIGN_DAYS', mode: trip.travel_mode, status: 'OK',
          days: trip.days.length, pool: trip.pool.length, unassigned: result.unassigned.length,
          latency_ms: Math.round(performance.now() - started) });
        return { result_json: JSON.stringify(result) };
      }
      if (preview) {
        validateRouteOrderRequest(request);
        const result = await this.service.preview(snapshot, request, deadline, signal);
        this.logger.log({ ...event, mode: request.travel_mode, status: result.proposal_assessment,
          counts: result.counts, versions: result.versions, stop_reason: result.search_stop_reason,
          evaluations: result.evaluations, latency_ms: Math.round(performance.now() - started) });
        return { result_json: JSON.stringify(result) };
      }
      if (request.travel_mode && !['DRIVING', 'WALKING', 'CYCLING'].includes(request.travel_mode))
        throw new SyntaxError('Mode');
      const result = await this.service.validate(snapshot, request, deadline, signal);
      this.logger.log({ ...event, mode: request.travel_mode ?? null, status: 'OK',
        legs: result.legs.length, missing_legs: result.legs.filter(l => l.durationMs === null).length,
        latency_ms: Math.round(performance.now() - started) });
      return { result_json: JSON.stringify(result) };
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
      this.logger.warn({ ...event, status: code,
        reason: e instanceof Error && e.message === 'DSS_DISABLED' ? 'DSS_DISABLED' : details,
        latency_ms: Math.round(performance.now() - started) });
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
