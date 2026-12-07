import { Controller } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GrpcMethod, RpcException } from '@nestjs/microservices';
import { status, type Metadata } from '@grpc/grpc-js';
import type { TravelV1 } from '@wolfari/contracts/grpc';
import { assertCaller } from './gateway-caller';
import { DresscodeRankingService } from './dresscode/dresscode-ranking.service';

@Controller()
export class DresscodeRankingController {
  constructor(
    private readonly rankings: DresscodeRankingService,
    private readonly config: ConfigService,
  ) {}
  @GrpcMethod('TravelService', 'RankDresscode')
  async rank(request: TravelV1.RankDresscodeRequest, metadata: Metadata) {
    assertCaller(this.config, metadata, ['Trip']);
    try {
      if (typeof request.context_json !== 'string' || request.context_json.length > 256 * 1024)
        throw new Error('VALIDATION_FAILED');
      const context: unknown = JSON.parse(request.context_json);
      if (!context || typeof context !== 'object' || Array.isArray(context))
        throw new Error('VALIDATION_FAILED');
      return {
        result_json: JSON.stringify(await this.rankings.rank(context as Record<string, unknown>)),
      };
    } catch (error) {
      throw new RpcException({
        code:
          error instanceof SyntaxError ||
          (error instanceof Error && error.message === 'VALIDATION_FAILED')
            ? status.INVALID_ARGUMENT
            : status.UNAVAILABLE,
        message: 'Dresscode ranking request failed',
      });
    }
  }
}
