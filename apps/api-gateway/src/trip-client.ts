import { Client, credentials, Metadata, type ServiceError } from '@grpc/grpc-js';
import { loadSync, type MethodDefinition, type ServiceDefinition } from '@grpc/proto-loader';
import {
  GRPC_CLIENT_OPTIONS,
  GRPC_LOADER_OPTIONS,
  PROTO_PATHS,
  RPC_CATALOG,
} from '@wolfari/contracts/grpc';

type RpcMessage = Record<string, unknown>;

const packageDefinition = loadSync(PROTO_PATHS.trip, GRPC_LOADER_OPTIONS);
const tripService = packageDefinition['wolfari.trip.v1.TripService'] as ServiceDefinition;

export class TripClient {
  private readonly client: Client;

  constructor(
    target: string,
    private readonly secret: string,
  ) {
    this.client = new Client(target, credentials.createInsecure(), {
      ...GRPC_CLIENT_OPTIONS,
      'grpc.max_receive_message_length': 12 * 1024 * 1024,
    });
  }

  call<Request extends RpcMessage, Response extends RpcMessage>(
    methodName: string,
    request: Request,
    correlationId: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    const method = tripService[methodName] as unknown as
      MethodDefinition<Request, Response> | undefined;
    if (!method) return Promise.reject(new Error(`Trip RPC ${methodName} is unavailable`));
    const metadata = new Metadata();
    metadata.set('x-caller-service', 'ApiGateway');
    metadata.set('x-service-secret', this.secret);
    metadata.set('x-correlation-id', correlationId);
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const abort = () => call.cancel();
      const call = this.client.makeUnaryRequest(
        method.path,
        method.requestSerialize,
        method.responseDeserialize,
        request,
        metadata,
        {
          deadline:
            Date.now() +
            (RPC_CATALOG.find(
              (entry) => entry.service === 'TripService' && entry.method === methodName,
            )?.deadline_ms ?? 2000),
        },
        (error: ServiceError | null, response?: Response) => {
          signal?.removeEventListener('abort', abort);
          if (error) reject(error);
          else resolve(response as Response);
        },
      );
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
  }

  createTrip(request: RpcMessage, correlationId: string) {
    return this.call('CreateTrip', request, correlationId);
  }

  listTrips(request: RpcMessage, correlationId: string) {
    return this.call('ListTrips', request, correlationId);
  }

  getTrip(request: RpcMessage, correlationId: string) {
    return this.call('GetTrip', request, correlationId);
  }

  updateTrip(request: RpcMessage, correlationId: string) {
    return this.call('UpdateTrip', request, correlationId);
  }

  getPlan(request: RpcMessage, correlationId: string) {
    return this.call('GetPlan', request, correlationId);
  }

  createActivity(request: RpcMessage, correlationId: string) {
    return this.call('CreateActivity', request, correlationId);
  }

  updateActivity(request: RpcMessage, correlationId: string) {
    return this.call('UpdateActivity', request, correlationId);
  }

  deleteActivity(request: RpcMessage, correlationId: string) {
    return this.call('DeleteActivity', request, correlationId);
  }

  reorderActivities(request: RpcMessage, correlationId: string) {
    return this.call('ReorderActivities', request, correlationId);
  }

  setActivityCompletion(request: RpcMessage, correlationId: string) {
    return this.call('SetActivityCompletion', request, correlationId);
  }

  createDressCode(request: RpcMessage, correlationId: string) {
    return this.call('CreateDressCode', request, correlationId);
  }

  updateDressCode(request: RpcMessage, correlationId: string) {
    return this.call('UpdateDressCode', request, correlationId);
  }

  deleteDressCode(request: RpcMessage, correlationId: string) {
    return this.call('DeleteDressCode', request, correlationId);
  }

  updatePlanPolicy(request: RpcMessage, correlationId: string) {
    return this.call('UpdatePlanPolicy', request, correlationId);
  }

  close() {
    this.client.close();
  }
}
