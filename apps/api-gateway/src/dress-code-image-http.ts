import type { IncomingMessage, ServerResponse } from 'node:http';
import { Turns } from '@wolfari/common';
import type { TripClient } from './trip-client';
import { readMultipartFile } from './multipart-upload';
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

const LIMIT = 2 * 1024 * 1024;
type ImageRoute = {
  tripId: string;
  dressCodeId?: string;
  proposalId?: string;
  mediaId?: string;
  schemaVersion?: 2;
};
export function dressImageRoute(path: string): ImageRoute | undefined {
  const media = /^\/api\/v1\/trips\/([^/]+)\/dresscode\/media(?:\/([^/]+))?$/.exec(path);
  if (media)
    return {
      tripId: media[1]!,
      ...(media[2] ? { mediaId: media[2] } : { schemaVersion: 2 as const }),
    };
  const upload = /^\/api\/v1\/trips\/([^/]+)\/dress-code-images$/.exec(path);
  if (upload) return { tripId: upload[1]! };
  const read = /^\/api\/v1\/trips\/([^/]+)\/dress-codes\/([^/]+)\/reference-image$/.exec(path);
  if (read) return { tripId: read[1]!, dressCodeId: read[2]! };
  const proposal =
    /^\/api\/v1\/trips\/([^/]+)\/dresscode\/proposals\/([^/]+)\/reference-image$/.exec(path);
  if (proposal) return { tripId: proposal[1]!, proposalId: proposal[2]! };
}
export class DressCodeImageHttp {
  // Uploads are parsed in memory, so few at once; pictures being shown may arrive a pageful at a time.
  private readonly uploads = new Turns({ size: 2, waiting: 16, waitMs: 10_000 });
  private readonly reads = new Turns({ size: 8, waiting: 128, waitMs: 10_000 });
  constructor(
    private readonly validate: SessionValidator,
    private readonly client: Pick<TripClient, 'call'>,
  ) {}
  async handle(request: IncomingMessage, response: ServerResponse, url: URL, route: ImageRoute) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    const upload = !route.dressCodeId && !route.proposalId && !route.mediaId;
    if (request.method !== (upload ? 'POST' : 'GET'))
      return fail(response, 404, 'RESOURCE_NOT_FOUND');
    let end: (() => void) | null = null;
    const abort = new AbortController(),
      cancel = () => abort.abort();
    request.once('aborted', cancel);
    response.once('close', cancel);
    try {
      const auth = await authenticate(request, response, this.validate, upload);
      if (!auth) return;
      end = await (upload ? this.uploads : this.reads).take(abort.signal);
      if (abort.signal.aborted) return;
      if (!end) return fail(response, 503, 'SERVICE_UNAVAILABLE', { retryable: true });
      if (
        !uuid.test(route.tripId) ||
        (route.dressCodeId && !uuid.test(route.dressCodeId)) ||
        (route.proposalId && !uuid.test(route.proposalId)) ||
        (route.mediaId && !uuid.test(route.mediaId))
      )
        throw new RequestError('Invalid scope');
      ensureQuery(url, []);
      if (
        !upload &&
        (request.headers['transfer-encoding'] ||
          (request.headers['content-length'] && request.headers['content-length'] !== '0'))
      )
        throw new RequestError('Unexpected body');
      const file = upload
        ? await readMultipartFile(request, abort.signal, {
            maxBytes: LIMIT,
            mimeTypes: ['image/jpeg', 'image/png'],
          })
        : {};
      const result = await this.client.call<Record<string, unknown>, Record<string, unknown>>(
        upload ? 'UploadDressCodeImage' : 'GetDressCodeImage',
        {
          ...file,
          actor_user_id: auth.actorUserId,
          trip_id: route.tripId.toLowerCase(),
          ...(route.dressCodeId ? { dress_code_id: route.dressCodeId.toLowerCase() } : {}),
          ...(route.proposalId ? { proposal_id: route.proposalId.toLowerCase() } : {}),
          ...(route.mediaId ? { media_id: route.mediaId.toLowerCase() } : {}),
          ...(route.schemaVersion ? { schema_version: route.schemaVersion } : {}),
        },
        auth.correlationId,
      );
      if (abort.signal.aborted) return;
      if (
        result.mime_type !== 'image/jpeg' ||
        !Number.isInteger(result.size_bytes) ||
        Number(result.size_bytes) < 1 ||
        Number(result.size_bytes) > LIMIT
      )
        throw Error('Invalid image response');
      if (upload) {
        if (typeof result.image_id !== 'string' || !uuid.test(result.image_id))
          throw Error('Invalid image ID');
        return json(response, 201, {
          data: {
            image_id: result.image_id,
            ...(route.schemaVersion ? { media_id: result.image_id } : {}),
            mime_type: result.mime_type,
            size_bytes: result.size_bytes,
          },
          meta: { correlation_id: auth.correlationId },
        });
      }
      if (!Buffer.isBuffer(result.content) || result.content.length !== result.size_bytes)
        throw Error('Invalid image bytes');
      response.statusCode = 200;
      response.setHeader('Content-Type', 'image/jpeg');
      response.setHeader('Content-Length', result.content.length);
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Content-Disposition', 'inline; filename="dress-code-reference.jpg"');
      response.end(result.content);
    } catch (error) {
      if (abort.signal.aborted) return;
      if (error instanceof RequestError) return fail(response, 400, 'VALIDATION_FAILED');
      return grpcFailure(response, error, upload);
    } finally {
      end?.();
      request.off('aborted', cancel);
      response.off('close', cancel);
    }
  }
}
