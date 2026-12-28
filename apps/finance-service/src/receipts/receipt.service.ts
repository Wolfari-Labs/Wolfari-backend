import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { FundQueryService } from '../application/fund-query.service';
import { FinanceReadError, readUuid } from '../finance.errors';
import { ReceiptRepository, type FinanceFile } from './receipt.repository';
import { ReceiptStorage } from './receipt-storage';
import { RECEIPT_KEY, validateReceipt } from './receipt-validation';

/** Concurrent receipt operations per pool; FINANCE_RECEIPT_CONCURRENCY overrides (1–64). */
export const DEFAULT_RECEIPT_CONCURRENCY = 8;
export function receiptConcurrency(value: unknown): number {
  const parsed = typeof value === 'string' && /^\d{1,2}$/.test(value.trim()) ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 64
    ? parsed
    : DEFAULT_RECEIPT_CONCURRENCY;
}

@Injectable()
export class ReceiptService {
  // Separate pools: slow uploads/downloads must not starve attachment checks inside commands.
  private readonly active = { transfer: 0, attach: 0 };
  private readonly limit: number;
  private cleaning = false;
  private timer?: NodeJS.Timeout;
  private readonly logger = new Logger('ReceiptService');
  constructor(
    private readonly auth: FundQueryService,
    private readonly files: ReceiptRepository,
    private readonly storage: ReceiptStorage,
    @Optional() config?: ConfigService,
  ) {
    this.limit = receiptConcurrency(config?.get<string>('FINANCE_RECEIPT_CONCURRENCY'));
  }
  private async bounded<T>(work: () => Promise<T>, pool: 'transfer' | 'attach' = 'transfer') {
    if (this.active[pool] >= this.limit) throw new FinanceReadError('SERVICE_UNAVAILABLE');
    this.active[pool]++;
    try {
      return await work();
    } finally {
      this.active[pool]--;
    }
  }
  upload(
    input: { fund_id?: string; actor_user_id?: string; mime_type?: string; content?: Uint8Array },
    correlation: string,
    deadline: number,
    signal: AbortSignal = new AbortController().signal,
  ) {
    return this.bounded(async () => {
      if (signal.aborted) throw new FinanceReadError('SERVICE_UNAVAILABLE');
      const fund = readUuid(input.fund_id),
        actor = readUuid(input.actor_user_id);
      await this.auth.authorizeReceiptUpload(
        fund,
        actor,
        correlation,
        Math.min(deadline, Date.now() + 1800),
      );
      if (!input.content || !input.mime_type) throw new FinanceReadError('VALIDATION_FAILED');
      await validateReceipt(input.content, input.mime_type, deadline, signal);
      const bytes = Buffer.from(input.content),
        sha256 = createHash('sha256').update(bytes).digest('hex');
      const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' }[
        input.mime_type
      ];
      const file = {
        fund_id: fund,
        uploader_user_id: actor,
        sha256,
        mime_type: input.mime_type,
        size_bytes: bytes.length,
        object_key: `funds/${fund}/receipts/${randomUUID()}-${sha256}.${extension}`,
      };
      if (signal.aborted || Date.now() >= deadline)
        throw new FinanceReadError('SERVICE_UNAVAILABLE');
      await this.files.create(file);
      // Persist the staging row BEFORE the object; crashes remain discoverable by cleanup.
      await this.storage.withSignal(signal, () => this.storage.put(file, bytes));
      if (signal.aborted || Date.now() >= deadline)
        throw new FinanceReadError('SERVICE_UNAVAILABLE');
      await this.files.ready(file.object_key);
      return {
        object_key: file.object_key,
        mime_type: file.mime_type,
        size_bytes: file.size_bytes,
      };
    });
  }
  download(
    input: { fund_id?: string; actor_user_id?: string; object_key?: string },
    correlation: string,
    deadline: number,
    signal: AbortSignal = new AbortController().signal,
  ) {
    return this.bounded(async () => {
      if (signal.aborted) throw new FinanceReadError('SERVICE_UNAVAILABLE');
      const fund = readUuid(input.fund_id),
        actor = readUuid(input.actor_user_id);
      if (typeof input.object_key !== 'string' || !RECEIPT_KEY.test(input.object_key))
        throw new FinanceReadError('VALIDATION_FAILED');
      await this.auth.authorizeFundRead(
        fund,
        actor,
        correlation,
        Math.min(deadline, Date.now() + 1800),
      );
      const file = await this.files.readable(fund, input.object_key, actor);
      const content = await this.storage.withSignal(signal, () => this.storage.read(file));
      if (signal.aborted || Date.now() >= deadline)
        throw new FinanceReadError('SERVICE_UNAVAILABLE');
      return {
        object_key: file.object_key,
        mime_type: file.mime_type,
        size_bytes: file.size_bytes,
        content,
      };
    });
  }
  async cleanup() {
    if (this.cleaning) return;
    this.cleaning = true;
    try {
      for (let count = 0; count < 20; count++) {
        const key = await this.files.claimExpired();
        if (!key) break;
        await this.storage.remove(key);
      }
    } finally {
      this.cleaning = false;
    }
  }

  async downloadExpense(
    input: { expense_id?: string; actor_user_id?: string },
    correlation: string,
    deadline: number,
    signal: AbortSignal = new AbortController().signal,
  ) {
    const { id, ...file } = await this.downloadAttached(
      {
        id: input.expense_id,
        actor: input.actor_user_id,
        missing: 'EXPENSE_RECEIPT_OBJECT_MISSING expense',
        fund: (expenseId) => this.files.expenseFund(expenseId),
        file: (fund, expenseId) => this.files.readableExpense(fund, expenseId),
      },
      correlation,
      deadline,
      signal,
    );
    return { expense_id: id, ...file };
  }
  /** Proof of transfer: the contributing member and the current Holder only. */
  async downloadEvidence(
    input: { contribution_id?: string; actor_user_id?: string },
    correlation: string,
    deadline: number,
    signal: AbortSignal = new AbortController().signal,
  ) {
    const { id, ...file } = await this.downloadAttached(
      {
        id: input.contribution_id,
        actor: input.actor_user_id,
        missing: 'CONTRIBUTION_EVIDENCE_OBJECT_MISSING contribution',
        fund: (contributionId) => this.files.contributionFund(contributionId),
        file: (fund, contributionId, actor) =>
          this.files.readableEvidence(fund, contributionId, actor),
      },
      correlation,
      deadline,
      signal,
    );
    return { contribution_id: id, ...file };
  }
  /** Serves the file attached to one record; the storage key never leaves this service. */
  private downloadAttached(
    source: {
      id?: string;
      actor?: string;
      missing: string;
      fund: (id: string) => Promise<string>;
      file: (fund: string, id: string, actor: string) => Promise<FinanceFile>;
    },
    correlation: string,
    deadline: number,
    signal: AbortSignal,
  ) {
    return this.bounded(async () => {
      if (signal.aborted || Date.now() >= deadline)
        throw new FinanceReadError('SERVICE_UNAVAILABLE');
      const id = readUuid(source.id),
        actor = readUuid(source.actor);
      const fund = await source.fund(id);
      await this.auth.authorizeFundRead(
        fund,
        actor,
        correlation,
        Math.min(deadline, Date.now() + 1800),
      );
      const file = await source.file(fund, id, actor);
      let content: Buffer;
      try {
        content = await this.storage.withSignal(signal, () => this.storage.read(file));
      } catch (error) {
        // A READY, bound attachment whose object is gone is lost data: hide it from the member
        // but record it (without the storage key). Bucket/connectivity failures stay retryable 503.
        if (['NoSuchKey', 'NoSuchObject'].includes(String((error as { code?: unknown })?.code))) {
          this.logger.warn(`${source.missing}=${id} fund=${fund} correlation=${correlation}`);
          throw new FinanceReadError('RESOURCE_NOT_FOUND');
        }
        throw error;
      }
      if (signal.aborted || Date.now() >= deadline)
        throw new FinanceReadError('SERVICE_UNAVAILABLE');
      await this.auth.authorizeFundRead(
        fund,
        actor,
        correlation,
        Math.min(deadline, Date.now() + 1800),
      );
      // Storage IO is outside the database transaction: recheck access and replacement before serving.
      const current = await source.file(fund, id, actor);
      if (current.object_key !== file.object_key) throw new FinanceReadError('RESOURCE_NOT_FOUND');
      return {
        id,
        fund_id: fund,
        mime_type: file.mime_type,
        size_bytes: file.size_bytes,
        content,
      };
    });
  }
  /** Internal preflight for business writers, before their SQL transaction.
   * Does not replace the business Trip guard or bind's locked state/ownership check.
   */
  async prepareAttachment(
    fund: string,
    key: string,
    uploader: string,
    signal: AbortSignal,
    currentContribution?: string,
    currentExpense?: string,
  ) {
    return this.bounded(async () => {
      if (signal.aborted) throw new FinanceReadError('SERVICE_UNAVAILABLE');
      if (!RECEIPT_KEY.test(key)) throw new FinanceReadError('VALIDATION_FAILED');
      const file =
        currentExpense === undefined
          ? await this.files.pendingAttachment(
              readUuid(fund),
              key,
              readUuid(uploader),
              currentContribution,
            )
          : await this.files.pendingAttachment(
              readUuid(fund),
              key,
              readUuid(uploader),
              currentContribution,
              currentExpense,
            );
      await this.storage.withSignal(signal, () => this.storage.verify(file));
      if (signal.aborted) throw new FinanceReadError('SERVICE_UNAVAILABLE');
      return file;
    }, 'attach');
  }
  onModuleInit() {
    this.timer = setInterval(
      () => void this.cleanup().catch(() => this.logger.warn('RECEIPT_CLEANUP_FAILED')),
      60000,
    );
    this.timer.unref();
  }
  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }
}
