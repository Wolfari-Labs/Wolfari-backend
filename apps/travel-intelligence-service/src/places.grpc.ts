import { Controller } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GrpcMethod, RpcException } from '@nestjs/microservices';
import { status, type Metadata, type ServerUnaryCall } from '@grpc/grpc-js';
import { TravelV1 } from '@wolfari/contracts/grpc';
import { assertGatewayCaller } from './gateway-caller';
import { PlacesService } from './places.service';

@Controller()
export class PlacesController {
  constructor(
    private readonly places: PlacesService,
    private readonly config: ConfigService,
  ) {}
  @GrpcMethod('TravelService', 'SearchPlaces')
  async searchPlaces(
    request: TravelV1.SearchPlacesRequest,
    metadata: Metadata,
    call?: Pick<ServerUnaryCall<unknown, unknown>, 'cancelled' | 'once' | 'removeListener'>,
  ) {
    assertGatewayCaller(this.config, metadata);
    const abort = new AbortController();
    const cancel = () => abort.abort();
    call?.once('cancelled', cancel);
    if (call?.cancelled) cancel();
    try {
      return await this.places.search(request, abort.signal);
    } catch (error) {
      if (abort.signal.aborted) throw new RpcException({ code: status.CANCELLED, message: 'Cancelled' });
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
