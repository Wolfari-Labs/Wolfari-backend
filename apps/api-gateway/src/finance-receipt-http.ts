import { readMultipartFile } from './multipart-upload';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Turns } from '@wolfari/common';
import { FinanceClient } from './finance-client';
import {
  authenticate,
  ensureQuery,
  fail,
  grpcFailure,
  json,
  RequestError,
  uuid,
  type SessionValidator,
} from './trip-http';

const LIMIT = 10 * 1024 * 1024;
const MIMES = ['image/jpeg', 'image/png', 'application/pdf'];
const KEY = /^funds\/[0-9a-f-]{36}\/receipts\/[0-9a-f-]{36}-[0-9a-f]{64}\.(jpg|png|pdf)$/;
export type ReceiptRoute =
  | { kind: 'upload' | 'download'; fundId: string }
  | { kind: 'expense'; expenseId: string }
  | { kind: 'evidence'; contributionId: string };
/** Files read through the record they belong to, so the storage key is never exposed. */
const attached = {
  expense: { method: 'DownloadExpenseReceipt', key: 'expense_id' },
  evidence: { method: 'DownloadContributionEvidence', key: 'contribution_id' },
} as const;
export function receiptRoute(path: string): ReceiptRoute | undefined {
  const expense = /^\/api\/v1\/expenses\/([^/]+)\/receipt$/.exec(path);
  if (expense) return { kind: 'expense', expenseId: expense[1]! };
  const evidence = /^\/api\/v1\/contributions\/([^/]+)\/evidence$/.exec(path);
  if (evidence) return { kind: 'evidence', contributionId: evidence[1]! };
  const fund = /^\/api\/v1\/funds\/([^/]+)\/receipts(\/download)?$/.exec(path);
  if (fund) return { kind: fund[2] ? 'download' : 'upload', fundId: fund[1]! };
}

export function receiptMultipart(request: IncomingMessage, signal: AbortSignal): Promise<{ content: Buffer; mime_type: string }> {
  return readMultipartFile(request, signal, { maxBytes: LIMIT, mimeTypes: MIMES });
}

export class FinanceReceiptHttp {
  // Uploads are parsed in memory, so few at once; receipts are up to 10 MB each.
  private readonly uploads = new Turns({ size: 2, waiting: 16, waitMs: 10_000 });
  private readonly reads = new Turns({ size: 4, waiting: 128, waitMs: 10_000 });
  constructor(
    private readonly validateSession: SessionValidator,
    private readonly client: Pick<FinanceClient, 'callFile' | 'close'> = new FinanceClient(
      process.env.FINANCE_GRPC_TARGET ?? '127.0.0.1:3204',
      process.env.GATEWAY_FINANCE_SECRET ?? '',
    ),
  ) {}
  async handle(request: IncomingMessage, response: ServerResponse, url: URL, route: ReceiptRoute) {
    const upload = route.kind === 'upload';
    const record =
      route.kind === 'expense' || route.kind === 'evidence' ? attached[route.kind] : undefined;
    if (request.method !== (upload ? 'POST' : 'GET'))
      return fail(response, 404, 'RESOURCE_NOT_FOUND');
    let end: (() => void) | null = null;
    const cancellation = new AbortController();
    const abort = () => cancellation.abort();
    request.once('aborted', abort);
    response.once('close', abort);
    try {
      const auth = await authenticate(request, response, this.validateSession, upload);
      if (!auth) return;
      end = await (upload ? this.uploads : this.reads).take(cancellation.signal);
      if (cancellation.signal.aborted) return;
      if (!end) return fail(response, 503, 'SERVICE_UNAVAILABLE', { retryable: true });
      const rawId =
        route.kind === 'expense'
          ? route.expenseId
          : route.kind === 'evidence'
            ? route.contributionId
            : route.fundId;
      if (!uuid.test(rawId)) throw new RequestError('Invalid receipt scope');
      const id = rawId.toLowerCase();
      ensureQuery(url, route.kind === 'download' ? ['object_key'] : []);
      const key = url.searchParams.get('object_key');
      if (
        !upload &&
        ((route.kind === 'download' && (!key || !KEY.test(key))) ||
          request.headers['transfer-encoding'] ||
          (request.headers['content-length'] !== undefined &&
            request.headers['content-length'] !== '0'))
      )
        throw new RequestError('Invalid download');
      const body = upload
        ? await receiptMultipart(request, cancellation.signal)
        : record
          ? { [record.key]: id }
          : { object_key: key };
      const result = await this.client.callFile(
        upload ? 'UploadFinanceReceipt' : (record?.method ?? 'DownloadFinanceReceipt'),
        { ...body, ...(!record ? { fund_id: id } : {}), actor_user_id: auth.actorUserId },
        auth.correlationId,
        cancellation.signal,
      );
      if (
        (record
          ? result[record.key] !== id ||
            typeof result.fund_id !== 'string' ||
            !uuid.test(result.fund_id)
          : typeof result.object_key !== 'string' ||
            !KEY.test(result.object_key) ||
            !result.object_key.startsWith(`funds/${id}/receipts/`)) ||
        !MIMES.includes(String(result.mime_type)) ||
        !Number.isInteger(result.size_bytes) ||
        Number(result.size_bytes) < 1 ||
        Number(result.size_bytes) > LIMIT
      )
        throw new Error('Invalid file response');
      if (upload)
        return json(response, 201, {
          data: {
            object_key: result.object_key,
            mime_type: result.mime_type,
            size_bytes: result.size_bytes,
          },
          meta: { correlation_id: auth.correlationId },
        });
      if (
        (!record && result.object_key !== key) ||
        !Buffer.isBuffer(result.content) ||
        result.content.length !== result.size_bytes
      )
        throw new Error('Invalid download response');
      response.writeHead(200, {
        'Content-Type': String(result.mime_type),
        'Content-Length': result.content.length,
        'Content-Disposition': `attachment; filename="receipt.${{ 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' }[String(result.mime_type)]}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(result.content);
    } catch (error) {
      if (response.destroyed) return;
      response.setHeader('Cache-Control', 'private, no-store');
      if (error instanceof RequestError) {
        response.setHeader('Connection', 'close');
        return fail(response, 400, 'VALIDATION_FAILED');
      }
      // Upload has no idempotency-key contract; retries may create another temporary file.
      return grpcFailure(response, error, false);
    } finally {
      end?.();
      request.off('aborted', abort);
      response.off('close', abort);
    }
  }
  close() {
    this.client.close();
  }
}
