import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Client, credentials, Metadata } from '@grpc/grpc-js';
import { loadSync, type MethodDefinition, type ServiceDefinition } from '@grpc/proto-loader';
import { internalNetworkModeFor, isInternalGrpcTarget, PRODUCTION_PROFILE } from '@wolfari/common';
import {
  GRPC_CLIENT_OPTIONS,
  GRPC_LOADER_OPTIONS,
  PROTO_PATHS,
  type TripV1,
  type IdentityV1,
} from '@wolfari/contracts/grpc';
import { IdentityClient } from '@wolfari/contracts/identity-client';
import {
  notificationEnabled,
  type DresscodeNotificationEvent,
} from './dresscode-notification.event';

const definition = loadSync(PROTO_PATHS.trip, GRPC_LOADER_OPTIONS)[
  'wolfari.trip.v1.TripService'
] as ServiceDefinition;

@Injectable()
export class DresscodeNotificationClient implements OnApplicationShutdown {
  private readonly trip?: Client;
  private readonly identity?: IdentityClient;
  private readonly secret: string;
  constructor(config: ConfigService) {
    this.secret = config.get<string>('AUTOMATION_TRIP_SECRET') ?? '';
    if (!notificationEnabled(config)) return;
    const target = config.get<string>('TRIP_GRPC_TARGET') ?? '127.0.0.1:3202';
    const identityTarget = config.get<string>('IDENTITY_GRPC_TARGET') ?? '127.0.0.1:3201';
    const identitySecret = config.get<string>('AUTOMATION_IDENTITY_SECRET') ?? '';
    const mode = internalNetworkModeFor(config);
    if (
      ![target, identityTarget].every((v) => isInternalGrpcTarget(v, mode)) ||
      this.secret.length < 32 ||
      identitySecret.length < 32
    )
      throw new Error('Dresscode notification RPC configuration invalid');
    if ((config.get<string>('NODE_ENV') ?? process.env.NODE_ENV) === 'production' &&
        config.get<string>('WOLFARI_DEPLOYMENT_PROFILE') !== PRODUCTION_PROFILE)
      throw new Error('Dresscode notification transport requires TLS in production');
    this.trip = new Client(target, credentials.createInsecure(), GRPC_CLIENT_OPTIONS);
    this.identity = new IdentityClient(identityTarget, 'Automation', identitySecret);
  }
  async getContext(event: DresscodeNotificationEvent, deadline: number): Promise<unknown> {
    if (!this.trip || Date.now() >= deadline)
      throw new Error('DRESSCODE_NOTIFICATION_RPC_UNAVAILABLE');
    const method = definition.GetDresscodeNotificationContext as MethodDefinition<
      TripV1.GetDresscodeNotificationContextRequest,
      TripV1.GetDresscodeNotificationContextResponse
    >;
    const metadata = new Metadata();
    metadata.set('x-caller-service', 'Automation');
    metadata.set('x-service-secret', this.secret);
    metadata.set('x-correlation-id', event.correlationId);
    const response = await new Promise<TripV1.GetDresscodeNotificationContextResponse>(
      (resolve, reject) =>
        this.trip!.makeUnaryRequest(
          method.path,
          method.requestSerialize,
          method.responseDeserialize,
          { trip_id: event.tripId, source_version: event.version, changed_ids: event.changedIds },
          metadata,
          { deadline: Math.min(deadline, Date.now() + 2000) },
          (error, value?: TripV1.GetDresscodeNotificationContextResponse) =>
            error ? reject(error) : resolve(value!),
        ),
    );
    return JSON.parse(response.result_json ?? 'null');
  }
  async sourceAllowed(tripId: string, sourceId: string, userId: string): Promise<boolean> {
    if (!this.trip) return false;
    const method = definition.GetDresscodeNotificationContext as MethodDefinition<
      TripV1.GetDresscodeNotificationContextRequest,
      TripV1.GetDresscodeNotificationContextResponse
    >;
    const metadata = new Metadata();
    metadata.set('x-caller-service', 'Automation');
    metadata.set('x-service-secret', this.secret);
    metadata.set('x-correlation-id', randomUUID());
    const request: TripV1.GetDresscodeNotificationContextRequest = {
      trip_id: tripId,
      notification_source_id: sourceId,
      recipient_user_id: userId,
    };
    const response = await new Promise<TripV1.GetDresscodeNotificationContextResponse>(
      (resolve, reject) =>
        this.trip!.makeUnaryRequest(
          method.path,
          method.requestSerialize,
          method.responseDeserialize,
          request,
          metadata,
          { deadline: Date.now() + 2000 },
          (error, value?: TripV1.GetDresscodeNotificationContextResponse) =>
            error ? reject(error) : resolve(value!),
        ),
    );
    const result = JSON.parse(response.result_json ?? 'null') as {
      trip_id?: unknown;
      allowed?: unknown;
    } | null;
    if (!result || result.trip_id !== tripId || typeof result.allowed !== 'boolean')
      throw new Error('DRESSCODE_NOTIFICATION_CONTEXT_UNAVAILABLE');
    return result.allowed;
  }
  getEligibility(
    ids: string[],
    correlation: string,
    deadline: number,
  ): Promise<IdentityV1.GetNotificationEligibilityResponse> {
    if (!this.identity) throw new Error('DRESSCODE_NOTIFICATION_RPC_UNAVAILABLE');
    return this.identity.getNotificationEligibility(
      { user_ids: ids },
      correlation,
      Math.min(deadline, Date.now() + 2000),
    );
  }
  onApplicationShutdown() {
    this.trip?.close();
    this.identity?.close();
  }
}
