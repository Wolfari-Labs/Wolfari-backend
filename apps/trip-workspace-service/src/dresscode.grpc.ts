import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Metadata } from '@grpc/grpc-js';
import type { TripV1 } from '@wolfari/contracts/grpc';
import { authorizeTripCall, executeTripCall } from './grpc-common';
import { fail } from './trip-common';
import { DresscodeService } from './dresscode/dresscode.service';
import { DresscodeNotificationContextService } from './dresscode-notification-context';

@Injectable()
export class DresscodeGrpcHandlers {
  constructor(
    private readonly dresscodes: DresscodeService,
    private readonly notifications: DresscodeNotificationContextService,
    private readonly config: ConfigService,
  ) {}

  async execute(request: TripV1.ExecuteDresscodeRequest, metadata?: Metadata) {
    const correlationId = authorizeTripCall(this.config, 'ExecuteDresscode', metadata);
    return executeTripCall(async () => {
      let payload: unknown;
      try {
        if (typeof request.payload_json !== 'string' || request.payload_json.length > 128 * 1024)
          return fail('VALIDATION_FAILED', 400);
        payload = JSON.parse(request.payload_json);
      } catch {
        return fail('VALIDATION_FAILED', 400);
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload))
        return fail('VALIDATION_FAILED', 400);
      const result = await this.dresscodes.execute({
        action: request.action ?? '',
        actorUserId: request.actor_user_id ?? '',
        tripId: request.trip_id ?? '',
        operationId: request.operation_id,
        payload: payload as Record<string, unknown>,
        correlationId,
      });
      return { result_json: JSON.stringify(result) };
    });
  }

  async notificationContext(
    request: TripV1.GetDresscodeNotificationContextRequest,
    metadata?: Metadata,
  ) {
    authorizeTripCall(this.config, 'GetDresscodeNotificationContext', metadata);
    return executeTripCall(async () => ({
      result_json: JSON.stringify(
        await this.notifications.get({
          tripId: request.trip_id ?? '',
          sourceVersion: request.source_version ?? 0,
          changedIds: request.changed_ids,
          sourceId: request.notification_source_id,
          recipientUserId: request.recipient_user_id,
        }),
      ),
    }));
  }
}
