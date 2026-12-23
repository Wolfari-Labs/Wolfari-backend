import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client, credentials, Metadata, status } from '@grpc/grpc-js';
import { loadSync, type MethodDefinition, type ServiceDefinition } from '@grpc/proto-loader';
import { internalNetworkModeFor, isInternalGrpcTarget } from '@wolfari/common';
import {
  GRPC_CLIENT_OPTIONS,
  GRPC_LOADER_OPTIONS,
  PROTO_PATHS,
  TravelV1,
} from '@wolfari/contracts/grpc';

import { fail, TripError } from '../trip-common';
import { DSS_POLICY } from '@wolfari/dss-core';

const service = loadSync(PROTO_PATHS.travel, GRPC_LOADER_OPTIONS)[
  'wolfari.travel.v1.TravelService'
] as ServiceDefinition;

/** The profiles Travel can route; each needs its own OSRM server. */
export const TRANSFER_MODES = Object.freeze({
  DRIVING: TravelV1.RouteMode.ROUTE_MODE_DRIVING,
  WALKING: TravelV1.RouteMode.ROUTE_MODE_WALKING,
  CYCLING: TravelV1.RouteMode.ROUTE_MODE_CYCLING,
});
export type TransferMode = keyof typeof TRANSFER_MODES;

/**
 * Trip → Travel for FR-DS01. Optional: without TRAVEL_GRPC_TARGET and TRIP_TRAVEL_SECRET the
 * rest of Trip runs and a recommendation request answers SERVICE_UNAVAILABLE.
 */
@Injectable()
export class TravelClient implements OnApplicationShutdown {
  private readonly client?: Client;
  private readonly secret: string;
  constructor(config: ConfigService) {
    const target = config.get<string>('TRAVEL_GRPC_TARGET') ?? '';
    this.secret = config.get<string>('TRIP_TRAVEL_SECRET') ?? '';
    if (target || this.secret) {
      if (!isInternalGrpcTarget(target, internalNetworkModeFor(config)) || this.secret.length < 32)
        throw new Error('Invalid Trip Travel configuration');
      this.client = new Client(target, credentials.createInsecure(), GRPC_CLIENT_OPTIONS);
    }
  }
  get configured() {
    return !!this.client;
  }
  transferDurations(
    legs: TravelV1.TransferLeg[],
    correlation: string,
    parentDeadline: number,
    signal: AbortSignal,
    mode: TransferMode,
  ): Promise<TravelV1.TransferDuration[]> {
    const client = this.client;
    // Keep enough of the incoming budget to return the local warnings on a slow route.
    const deadline = Math.min(parentDeadline - 100, Date.now() + 1200);
    if (!client || signal.aborted || deadline <= Date.now()) return Promise.resolve([]);
    const method = service.GetTransferDurations as unknown as MethodDefinition<
      TravelV1.GetTransferDurationsRequest,
      TravelV1.GetTransferDurationsResponse
    >;
    const metadata = new Metadata();
    metadata.set('x-caller-service', 'Trip');
    metadata.set('x-service-secret', this.secret);
    metadata.set('x-correlation-id', correlation);
    return new Promise((resolve, reject) => {
      const cancel = () => call.cancel();
      const call = client.makeUnaryRequest(
        method.path,
        method.requestSerialize,
        method.responseDeserialize,
        { legs, mode: TRANSFER_MODES[mode] },
        metadata,
        { deadline },
        (error, response) => {
          signal.removeEventListener('abort', cancel);
          if (error) return reject(error);
          // A Travel version without modes answers every request with the car profile.
          if (mode !== 'DRIVING' && response?.mode !== TRANSFER_MODES[mode]) return resolve([]);
          resolve(response?.durations ?? []);
        },
      );
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
    });
  }
  recommend(
    request: TravelV1.GetRecommendationRequest,
    correlation: string,
  ): Promise<TravelV1.GetRecommendationResponse> {
    if (!this.client) return Promise.reject(new Error('Travel unavailable'));
    const method = service.GetRecommendation as unknown as MethodDefinition<
      TravelV1.GetRecommendationRequest,
      TravelV1.GetRecommendationResponse
    >;
    const metadata = new Metadata();
    metadata.set('x-caller-service', 'Trip');
    metadata.set('x-service-secret', this.secret);
    metadata.set('x-correlation-id', correlation);
    return new Promise((resolve, reject) =>
      this.client!.makeUnaryRequest(
        method.path,
        method.requestSerialize,
        method.responseDeserialize,
        request,
        metadata,
        { deadline: Date.now() + 8000 },
        (error, response) =>
          error ? reject(error) : resolve(response as TravelV1.GetRecommendationResponse),
      ),
    );
  }
  async dss(
    methodName: 'RecommendRouteOrder' | 'ValidateSchedule',
    snapshot: unknown,
    request: unknown,
    correlation: string,
    parentDeadline: number,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const client = this.client;
    const deadline = Math.min(parentDeadline, Date.now() + DSS_POLICY.travelDeadlineMs);
    if (!client || signal?.aborted || deadline <= Date.now())
      return fail('SERVICE_UNAVAILABLE', 503);
    const method = service[methodName] as unknown as MethodDefinition<
      { snapshot_json: string; request_json: string },
      { result_json?: string }
    >;
    const metadata = new Metadata();
    metadata.set('x-caller-service', 'Trip');
    metadata.set('x-service-secret', this.secret);
    metadata.set('x-correlation-id', correlation);
    const result = await new Promise<{ result_json?: string }>((resolve, reject) => {
      const call = client.makeUnaryRequest(
        method.path,
        method.requestSerialize,
        method.responseDeserialize,
        { snapshot_json: JSON.stringify(snapshot), request_json: JSON.stringify(request) },
        metadata,
        { deadline },
        (error, response) => {
          signal?.removeEventListener('abort', cancel);
          if (!error && response) return resolve(response);
          let domain: Record<string, unknown> = {};
          try {
            domain = JSON.parse(error?.details ?? '{}');
          } catch {
            /* Transport failure. */
          }
          if (domain?.code === 'DSS_SCOPE_TOO_LARGE' || domain?.code === 'UNSUPPORTED_DSS_SCOPE')
            return reject(
              new TripError(
                domain.code,
                422,
                domain.details && typeof domain.details === 'object' ? domain.details : null,
              ),
            );
          if (error?.code === status.RESOURCE_EXHAUSTED)
            return reject(new TripError('RESOURCE_EXHAUSTED', 429, { reason: 'DSS_QUEUE_FULL' }));
          reject(new TripError('SERVICE_UNAVAILABLE', 503));
        },
      );
      const cancel = () => call.cancel();
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
    });
    try {
      return JSON.parse(result.result_json!);
    } catch {
      return fail('SERVICE_UNAVAILABLE', 503);
    }
  }
  rankDresscode(
    request: { context_json: string },
    correlation: string,
  ): Promise<{ result_json: string }> {
    if (!this.client) return Promise.reject(new Error('Travel unavailable'));
    const method = service.RankDresscode as unknown as MethodDefinition<
      { context_json: string },
      { result_json: string }
    >;
    if (!method) return Promise.reject(new Error('Travel dresscode contract unavailable'));
    const metadata = new Metadata();
    metadata.set('x-caller-service', 'Trip');
    metadata.set('x-service-secret', this.secret);
    metadata.set('x-correlation-id', correlation);
    return new Promise((resolve, reject) =>
      this.client!.makeUnaryRequest(
        method.path,
        method.requestSerialize,
        method.responseDeserialize,
        request,
        metadata,
        { deadline: Date.now() + 20000 },
        (error, response) => (error ? reject(error) : resolve(response as { result_json: string })),
      ),
    );
  }
  evaluateClothingNotices(
    request: { context_json: string },
    correlation: string,
  ): Promise<{ result_json: string }> {
    if (!this.client) return Promise.reject(new Error('Travel unavailable'));
    const method = service.EvaluateClothingNotices as unknown as MethodDefinition<
      { context_json: string },
      { result_json: string }
    >;
    if (!method) return Promise.reject(new Error('Travel clothing notices contract unavailable'));
    const metadata = new Metadata();
    metadata.set('x-caller-service', 'Trip');
    metadata.set('x-service-secret', this.secret);
    metadata.set('x-correlation-id', correlation);
    return new Promise((resolve, reject) =>
      this.client!.makeUnaryRequest(
        method.path,
        method.requestSerialize,
        method.responseDeserialize,
        request,
        metadata,
        { deadline: Date.now() + 20000 },
        (error, response) => (error ? reject(error) : resolve(response as { result_json: string })),
      ),
    );
  }
  onApplicationShutdown() {
    this.client?.close();
  }
}
