import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { Inject } from '@nestjs/common';
import { FLIGHT_PRICE_PROVIDER, type FlightPriceProvider } from './travelpayouts.provider';
import { workerSettings } from './price-watch-settings';
import {
  PriceProviderFailure,
  safeProviderFailure,
  validateProviderResult,
  type ClaimedPriceAttempt,
  type PriceProviderResult,
} from './price-watch-worker.domain';
import { PriceWatchWorkerRepository } from './price-watch-worker.repository';

@Injectable()
export class PriceWatchWorkerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(PriceWatchWorkerService.name);
  private readonly owner = `price-watch:${randomUUID()}`;
  private readonly workerEnabled: boolean;
  private readonly pollMs: number;
  private readonly leaseMs: number;
  private readonly providerTimeoutMs: number;
  private readonly batchSize: number;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;

  constructor(
    config: ConfigService,
    private readonly repository: PriceWatchWorkerRepository,
    @Inject(FLIGHT_PRICE_PROVIDER) private readonly provider: FlightPriceProvider,
  ) {
    const settings = workerSettings(config);
    this.workerEnabled = settings.workerEnabled;
    this.pollMs = settings.pollMs;
    this.leaseMs = settings.leaseMs;
    this.providerTimeoutMs = settings.providerTimeoutMs;
    this.batchSize = settings.batchSize;
  }

  onApplicationBootstrap(): void {
    if (!this.workerEnabled) return;
    const kick = () => {
      if (this.stopped || this.running) return;
      this.running = this.runCycle()
        .catch(() => this.logger.warn('PRICE_WATCH_WORKER_UNAVAILABLE'))
        .finally(() => {
          this.running = undefined;
        });
    };
    this.timer = setInterval(kick, this.pollMs);
    this.timer.unref();
    kick();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    await this.running;
  }

  async runCycle(now = new Date()): Promise<void> {
    // Nothing is scheduled while switched off, so switching on again starts with the current slot.
    if ((await this.provider.enabled?.()) === false) return;
    await this.repository.scheduleDue(now, this.batchSize);
    await this.repository.failExhaustedLeases(this.batchSize);
    for (let count = 0; count < this.batchSize; count++) {
      const attempt = await this.repository.claimNext(this.owner, this.leaseMs);
      if (!attempt) return;
      await this.execute(attempt);
    }
  }

  private async execute(attempt: ClaimedPriceAttempt): Promise<void> {
    let result: ReturnType<typeof validateProviderResult>;
    try {
      result = validateProviderResult(await this.providerCall(attempt));
    } catch (error) {
      const failure = safeProviderFailure(error);
      const completed = await this.repository.completeFailure(
        this.owner,
        attempt,
        failure.errorCode,
        failure.transient,
      );
      if (completed === 'STALE') this.logger.warn('PRICE_WATCH_STALE_COMPLETION');
      return;
    }
    const completed = result
      ? await this.repository.completeSuccess(this.owner, attempt, result)
      : await this.repository.completeNoResult(this.owner, attempt);
    if (!completed) this.logger.warn('PRICE_WATCH_STALE_COMPLETION');
  }

  private async providerCall(attempt: ClaimedPriceAttempt): Promise<PriceProviderResult> {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new PriceProviderFailure('PROVIDER_TIMEOUT', true));
      }, this.providerTimeoutMs);
      timer.unref();
    });
    try {
      return await Promise.race([
        this.provider.fetch({
          canonicalKey: attempt.canonical_key,
          scheduledSlot: attempt.scheduled_slot,
          query: attempt.query,
          signal: controller.signal,
        }),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
