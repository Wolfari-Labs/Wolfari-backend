import { Controller } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GrpcMethod, RpcException } from '@nestjs/microservices';
import { status, type Metadata, type ServerUnaryCall } from '@grpc/grpc-js';
import { TravelV1 } from '@wolfari/contracts/grpc';
import { assertGatewayCaller } from './gateway-caller';
import { PlacesService } from './places.service';
import { StaleCursorError } from './poi-catalog';

type Call = Pick<ServerUnaryCall<unknown, unknown>, 'cancelled' | 'once' | 'removeListener'>;

@Controller()
export class PlacesController {
  constructor(
    private readonly places: PlacesService,
    private readonly config: ConfigService,
  ) {}
  @GrpcMethod('TravelService', 'SearchPlaces')
  async searchPlaces(request: TravelV1.SearchPlacesRequest, metadata: Metadata, call?: Call) {
    return this.read(metadata, call, (signal) => this.places.search(request, signal));
  }
  @GrpcMethod('TravelService', 'GetPlace')
  async getPlace(request: TravelV1.GetPlaceRequest, metadata: Metadata, call?: Call) {
    const place = await this.read(metadata, call, (signal) => this.places.place(request, signal));
    if (!place) throw new RpcException({ code: status.NOT_FOUND, message: 'Place not found' });
    return place;
  }
  @GrpcMethod('TravelService', 'GetPlaceHighlights')
  async getPlaceHighlights(request: TravelV1.GetPlaceHighlightsRequest, metadata: Metadata, call?: Call) {
    return this.read(metadata, call, (signal) => this.places.highlights(request, signal));
  }
  private async read<T>(metadata: Metadata, call: Call | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    assertGatewayCaller(this.config, metadata);
    const abort = new AbortController();
    const cancel = () => abort.abort();
    call?.once('cancelled', cancel);
    if (call?.cancelled) cancel();
    try {
      return await work(abort.signal);
    } catch (error) {
      if (abort.signal.aborted) throw new RpcException({ code: status.CANCELLED, message: 'Cancelled' });
      if (error instanceof StaleCursorError)
        throw new RpcException({
          code: status.INVALID_ARGUMENT,
          message: JSON.stringify({ code: 'VALIDATION_FAILED', details: { reason: error.message } }),
        });
      throw new RpcException({
        code:
          error instanceof Error && error.message === 'VALIDATION_FAILED'
            ? status.INVALID_ARGUMENT
            : status.UNAVAILABLE,
        message: 'Places request failed',
      });
    } finally {
      call?.removeListener('cancelled', cancel);
    }
  }
}
