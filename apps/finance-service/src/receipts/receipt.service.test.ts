import 'reflect-metadata';
import { describe, it, expect, vi } from 'vitest';
import sharp from 'sharp';
import type { ConfigService } from '@nestjs/config';
import { ReceiptService, receiptConcurrency, DEFAULT_RECEIPT_CONCURRENCY } from './receipt.service';
import { ReceiptRepository } from './receipt.repository';
import { FinanceReadError } from '../finance.errors';
import type { ReceiptStorage } from './receipt-storage';
import type { FundQueryService } from '../application/fund-query.service';

const id = '10000000-0000-4000-8000-000000000001';
async function setup(concurrency?: string) {
  const content = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } })
    .png()
    .toBuffer();
  const input = { fund_id: id, actor_user_id: id, mime_type: 'image/png', content };
  const auth = {
    authorizeReceiptUpload: vi.fn().mockResolvedValue(undefined),
    authorizeFundRead: vi.fn(),
  };
  const files = {
    pendingAttachment: vi.fn().mockResolvedValue({}),
    create: vi.fn().mockResolvedValue(undefined),
    ready: vi.fn().mockResolvedValue(undefined),
    readable: vi.fn(),
    expenseFund: vi.fn().mockResolvedValue(id),
    readableExpense: vi.fn(),
    contributionFund: vi.fn(),
    readableEvidence: vi.fn(),
    claimExpired: vi.fn(),
  };
  const storage = {
    verify: vi.fn().mockResolvedValue(undefined),
    put: vi.fn().mockResolvedValue(undefined),
    read: vi.fn(),
    remove: vi.fn(),
    withSignal: vi.fn((_signal: AbortSignal, work: () => Promise<unknown>) => work()),
  };
  const service = new ReceiptService(
    auth as unknown as FundQueryService,
    files as unknown as ReceiptRepository,
    storage as unknown as ReceiptStorage,
    { get: () => concurrency } as unknown as ConfigService,
  );
  return {
    input,
    auth,
    files,
    storage,
    service,
    upload: () => service.upload(input, id, Date.now() + 10000),
  };
}
describe('Receipt failure lifecycle', () => {
  it('resolves the current expense attachment without returning an object key', async () => {
    const s = await setup();
    // Distinct identifiers so swapped or skipped expense/Fund/actor arguments cannot pass.
    const expenseId = '20000000-0000-4000-8000-000000000001',
      fundId = '20000000-0000-4000-8000-000000000002',
      actorId = '20000000-0000-4000-8000-000000000003',
      correlation = '20000000-0000-4000-8000-000000000004';
    s.files.expenseFund.mockResolvedValue(fundId);
    const file = { object_key: 'private/key', mime_type: 'image/png', size_bytes: 3 };
    s.files.readableExpense.mockResolvedValue(file);
    s.storage.read.mockResolvedValue(Buffer.from('png'));
    const result = await s.service.downloadExpense(
      { expense_id: expenseId, actor_user_id: actorId },
      correlation,
      Date.now() + 10000,
    );
    expect(s.files.expenseFund).toHaveBeenCalledWith(expenseId);
    expect(s.auth.authorizeFundRead).toHaveBeenCalledTimes(2);
    expect(s.auth.authorizeFundRead).toHaveBeenCalledWith(
      fundId,
      actorId,
      correlation,
      expect.any(Number),
    );
    expect(s.files.readableExpense).toHaveBeenCalledWith(fundId, expenseId);
    expect(result).toEqual({
      expense_id: expenseId,
      fund_id: fundId,
      mime_type: 'image/png',
      size_bytes: 3,
      content: Buffer.from('png'),
    });
    expect(result).not.toHaveProperty('object_key');
  });
  it('serves transfer evidence without its key and rechecks the reader after storage IO', async () => {
    const s = await setup();
    const contributionId = '20000000-0000-4000-8000-000000000001',
      fundId = '20000000-0000-4000-8000-000000000002',
      actorId = '20000000-0000-4000-8000-000000000003';
    const file = { object_key: 'private/key', mime_type: 'image/png', size_bytes: 3 };
    s.files.contributionFund.mockResolvedValue(fundId);
    s.files.readableEvidence.mockResolvedValue(file);
    s.storage.read.mockResolvedValue(Buffer.from('png'));
    const read = () =>
      s.service.downloadEvidence(
        { contribution_id: contributionId, actor_user_id: actorId },
        id,
        Date.now() + 10000,
      );
    expect(await read()).toEqual({
      contribution_id: contributionId,
      fund_id: fundId,
      mime_type: 'image/png',
      size_bytes: 3,
      content: Buffer.from('png'),
    });
    expect(s.files.readableEvidence.mock.calls).toEqual([
      [fundId, contributionId, actorId],
      [fundId, contributionId, actorId],
    ]);
    expect(s.auth.authorizeFundRead).toHaveBeenCalledTimes(2);
    // The Fund changed hands while the file was being read.
    s.files.readableEvidence
      .mockResolvedValueOnce(file)
      .mockRejectedValueOnce(new FinanceReadError('RESOURCE_NOT_FOUND'));
    await expect(read()).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
  });
  it('limits transfer evidence to the member and the current Holder in SQL', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    await expect(
      new ReceiptRepository({ query } as never).readableEvidence('fund', 'contribution', 'actor'),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    const [sql, values] = query.mock.calls[0]!;
    expect(sql).toContain('($3=c.member_user_id OR $3=f.holder_user_id)');
    expect(values).toEqual(['contribution', 'fund', 'actor']);
  });
  it('keeps storage outages retryable instead of masking them as a missing receipt', async () => {
    const s = await setup();
    s.files.readableExpense.mockResolvedValue({ object_key: 'private/key' });
    s.storage.read.mockRejectedValueOnce({ code: 'NoSuchBucket' });
    await expect(
      s.service.downloadExpense({ expense_id: id, actor_user_id: id }, id, Date.now() + 10000),
    ).rejects.not.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    s.storage.read.mockRejectedValueOnce(new Error('ECONNRESET'));
    await expect(
      s.service.downloadExpense({ expense_id: id, actor_user_id: id }, id, Date.now() + 10000),
    ).rejects.toThrow('ECONNRESET');
  });
  it('does not fetch expense storage for an unauthorized or missing attachment', async () => {
    const s = await setup();
    s.auth.authorizeFundRead.mockRejectedValueOnce(new Error('denied'));
    await expect(
      s.service.downloadExpense({ expense_id: id, actor_user_id: id }, id, Date.now() + 10000),
    ).rejects.toThrow('denied');
    expect(s.files.readableExpense).not.toHaveBeenCalled();
    s.files.readableExpense.mockRejectedValueOnce(new Error('missing'));
    await expect(
      s.service.downloadExpense({ expense_id: id, actor_user_id: id }, id, Date.now() + 10000),
    ).rejects.toThrow('missing');
    expect(s.storage.read).not.toHaveBeenCalled();
  });
  it('hides missing storage objects and a replaced attachment during download', async () => {
    const s = await setup();
    s.files.readableExpense.mockResolvedValue({ object_key: 'old' });
    s.storage.read.mockRejectedValueOnce({ code: 'NoSuchKey' });
    await expect(
      s.service.downloadExpense({ expense_id: id, actor_user_id: id }, id, Date.now() + 10000),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    s.storage.read.mockResolvedValue(Buffer.from('png'));
    s.files.readableExpense
      .mockResolvedValueOnce({ object_key: 'old' })
      .mockResolvedValueOnce({ object_key: 'new' });
    await expect(
      s.service.downloadExpense({ expense_id: id, actor_user_id: id }, id, Date.now() + 10000),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
  });
  it('rechecks membership after storage IO and does not deliver a revoked read', async () => {
    const s = await setup();
    s.files.readableExpense.mockResolvedValue({ object_key: 'current' });
    s.storage.read.mockResolvedValue(Buffer.from('png'));
    s.auth.authorizeFundRead
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('membership revoked'));
    await expect(
      s.service.downloadExpense({ expense_id: id, actor_user_id: id }, id, Date.now() + 10000),
    ).rejects.toThrow('membership revoked');
    expect(s.auth.authorizeFundRead).toHaveBeenCalledTimes(2);
  });
  it('bounds report evidence verification and treats cancelled preparation as unavailable', async () => {
    const s = await setup('2');
    const key = `funds/${id}/receipts/${id}-${'a'.repeat(64)}.png`;
    const releases: (() => void)[] = [];
    s.storage.verify.mockImplementation(
      () => new Promise<void>((resolve) => releases.push(resolve)),
    );
    const first = s.service.prepareAttachment(id, key, id, new AbortController().signal, id);
    const second = s.service.prepareAttachment(id, key, id, new AbortController().signal);
    await expect(
      s.service.prepareAttachment(id, key, id, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases.forEach((release) => release());
    await Promise.all([first, second]);
    expect(s.files.pendingAttachment).toHaveBeenCalledWith(id, key, id, id);
    await expect(
      s.service.prepareAttachment(id, key, id, AbortSignal.abort()),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(s.storage.verify).toHaveBeenCalledTimes(2);
  });
  it('does not put an object if metadata creation fails', async () => {
    const s = await setup();
    s.files.create.mockRejectedValue(new Error('Database unavailable'));
    await expect(s.upload()).rejects.toThrow();
    expect(s.storage.put).not.toHaveBeenCalled();
  });
  it('retains staging on storage/finalization failures for crash cleanup', async () => {
    const s = await setup();
    s.storage.put.mockRejectedValueOnce(new Error('Storage unavailable'));
    await expect(s.upload()).rejects.toThrow();
    expect(s.files.ready).not.toHaveBeenCalled();
    s.files.ready.mockRejectedValueOnce(new Error('Lost database connection'));
    await expect(s.upload()).rejects.toThrow();
    expect(s.storage.remove).not.toHaveBeenCalled();
  });
  it('does not finalize a cancelled upload after its PUT finishes', async () => {
    const s = await setup(),
      abort = new AbortController();
    s.storage.put.mockImplementation(async () => abort.abort());
    await expect(
      s.service.upload(s.input, id, Date.now() + 10000, abort.signal),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(s.files.ready).not.toHaveBeenCalled();
  });
  it('bounds concurrency and frees capacity after failures', async () => {
    const s = await setup('2');
    let release!: () => void;
    s.auth.authorizeReceiptUpload.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const first = s.upload();
    const releaseFirst = release;
    const second = s.upload();
    const releaseSecond = release;
    await expect(s.upload()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    releaseFirst();
    releaseSecond();
    await Promise.all([first, second]);
    s.auth.authorizeReceiptUpload.mockResolvedValue(undefined);
    await expect(s.upload()).resolves.toMatchObject({ mime_type: 'image/png' });
  });
  it('uses only claimed deletion keys; a storage failure remains retryable', async () => {
    const s = await setup();
    s.files.claimExpired.mockResolvedValueOnce('claimed').mockResolvedValue(undefined);
    s.storage.remove.mockRejectedValueOnce(new Error('Storage unavailable'));
    await expect(s.service.cleanup()).rejects.toThrow();
    expect(s.storage.remove).toHaveBeenCalledWith('claimed');
    await expect(s.service.cleanup()).resolves.toBeUndefined();
  });
});

describe('receipt concurrency configuration', () => {
  it('defaults to ${DEFAULT_RECEIPT_CONCURRENCY} and accepts only 1–64', () => {
    expect(DEFAULT_RECEIPT_CONCURRENCY).toBe(8);
    expect(receiptConcurrency(undefined)).toBe(8);
    expect(receiptConcurrency(' 12 ')).toBe(12);
    for (const value of ['0', '65', '-1', '2.5', 'abc', '', 8])
      expect(receiptConcurrency(value)).toBe(8);
  });
  it('keeps attachment checks available while uploads fill their pool', async () => {
    const s = await setup('1');
    let release!: () => void;
    s.auth.authorizeReceiptUpload.mockImplementation(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const upload = s.upload();
    await expect(s.upload()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    const attach = s.service
      .prepareAttachment(id, 'not-a-receipt-key', id, new AbortController().signal)
      .catch((error: { code?: string }) => error.code);
    // Reaches key validation (400), not the full-pool 503.
    await expect(attach).resolves.toBe('VALIDATION_FAILED');
    release();
    await upload;
  });
});
