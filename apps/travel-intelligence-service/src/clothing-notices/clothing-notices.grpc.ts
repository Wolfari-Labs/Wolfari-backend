import { Controller } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GrpcMethod, RpcException } from '@nestjs/microservices';
import { status, type Metadata } from '@grpc/grpc-js';
import { assertCaller } from '../gateway-caller';
import { ClothingNoticesService } from './clothing-notices.service';

@Controller()
export class ClothingNoticesController {
  constructor(
    private readonly notices: ClothingNoticesService,
    private readonly config: ConfigService,
  ) {}

  @GrpcMethod('TravelService', 'EvaluateClothingNotices')
  async evaluate(request: { context_json?: string }, metadata?: Metadata) {
    assertCaller(this.config, metadata, ['Trip']);
    try {
      if (
        typeof request.context_json !== 'string' ||
        Buffer.byteLength(request.context_json, 'utf8') > 256 * 1024
      )
        throw new Error('VALIDATION_FAILED');
      return {
        result_json: JSON.stringify(await this.notices.evaluate(JSON.parse(request.context_json))),
      };
    } catch (error) {
      throw new RpcException({
        code:
          error instanceof SyntaxError ||
          (error instanceof Error && error.message === 'VALIDATION_FAILED')
            ? status.INVALID_ARGUMENT
            : status.UNAVAILABLE,
        message: 'Clothing notices preview failed',
      });
    }
  }
}
