import type { IncomingMessage, ServerResponse } from 'node:http';
import { isInternalGrpcTarget } from '@wolfari/common';
import { TripClient } from './trip-client';
import { DressCodeImageHttp, dressImageRoute } from './dress-code-image-http';
import {
  authenticate,
  ensureQuery,
  fail,
  grpcFailure,
  idempotencyKey,
  json,
  onlyKeys,
  record,
  responseRecord,
  requestBody,
  RequestError,
  uuid,
  type SessionValidator,
} from './trip-http';

const ROOT = /^\/api\/v1\/trips\/([^/]+)\/dresscode(?:\/(.*))?\/?$/;
type Route = { tripId?: string; action: string; resourceId?: string; status: number };
const rules: [string, RegExp, string, number][] = [
  ['GET', /^$/, 'LIST', 200],
  ['POST', /^clothing-notices\/preview\/?$/, 'PREVIEW_CLOTHING_NOTICES', 200],
  ['POST', /^recommendations\/?$/, 'RECOMMEND', 201],
  ['POST', /^proposals\/?$/, 'CREATE_PROPOSAL', 201],
  ['PATCH', /^proposals\/([^/]+)\/?$/, 'UPDATE_PROPOSAL', 200],
  ['DELETE', /^proposals\/([^/]+)\/?$/, 'DELETE_PROPOSAL', 200],
  ['POST', /^proposals\/([^/]+)\/options\/?$/, 'ADD_OPTION', 201],
  ['POST', /^proposals\/([^/]+)\/combinations\/?$/, 'ADD_COMBINATION', 201],
  ['POST', /^polls\/?$/, 'OPEN_POLL', 201],
  ['PUT', /^polls\/([^/]+)\/vote\/?$/, 'VOTE', 200],
  ['POST', /^polls\/([^/]+)\/close\/?$/, 'CLOSE_POLL', 200],
  ['POST', /^decisions\/?$/, 'DECIDE', 201],
  ['POST', /^preview\/?$/, 'PREVIEW', 200],
  ['GET', /^outfit-library\/?$/, 'OUTFIT_LIBRARY', 200],
  ['POST', /^outfit-library\/?$/, 'OUTFIT_LIBRARY', 200],
  ['POST', /^proposals\/([^/]+)\/cancel\/?$/, 'CANCEL_PROPOSAL', 200],
  ['POST', /^polls\/([^/]+)\/cancel\/?$/, 'CANCEL_POLL', 200],
  ['PUT', /^activities\/([^/]+)\/session\/?$/, 'SET_SESSION', 200],
  ['POST', /^media\/([^/]+)\/hide\/?$/, 'HIDE_MEDIA', 200],
  ['POST', /^media\/([^/]+)\/report\/?$/, 'REPORT_MEDIA', 200],
  ['POST', /^feedback\/challenges\/?$/, 'PAIRWISE_CHALLENGE', 201],
];
export function dresscodeRoute(method: string, path: string): Route | null {
  if (path === '/api/v1/dresscode/feedback/pairwise')
    return method === 'POST' ? { action: 'PAIRWISE_FEEDBACK', status: 201 } : null;
  const root = ROOT.exec(path);
  if (!root) return null;
  if (!uuid.test(root[1]!)) throw new RequestError('Invalid Trip ID');
  for (const [verb, pattern, action, status] of rules) {
    const match = pattern.exec(root[2] ?? '');
    if (method !== verb || !match) continue;
    if (match[1] && !uuid.test(match[1])) throw new RequestError('Invalid resource ID');
    return { tripId: root[1]!.toLowerCase(), action, resourceId: match[1]?.toLowerCase(), status };
  }
  return null;
}

const fields: Record<string, readonly string[]> = {
  LIST: [],
  PREVIEW_CLOTHING_NOTICES: ['scope_type', 'target_id', 'plan_date', 'session', 'activity_ids'],
  RECOMMEND: ['scope_type', 'target_id', 'plan_date', 'session', 'constraints', 'model_version'],
  CREATE_PROPOSAL: [
    'scope_type',
    'target_id',
    'plan_date',
    'session',
    'title',
    'instruction',
    'options',
    'recommendation_id',
    'reference_image_id',
    'expected_plan_version',
  ],
  UPDATE_PROPOSAL: [
    'scope_type',
    'target_id',
    'plan_date',
    'session',
    'title',
    'instruction',
    'options',
    'recommendation_id',
    'reference_image_id',
    'expected_plan_version',
    'expected_version',
  ],
  ADD_OPTION: ['label', 'colors', 'instruction', 'expected_plan_version'],
  DELETE_PROPOSAL: ['expected_plan_version'],
  OPEN_POLL: ['proposal_id', 'closes_at', 'expected_plan_version'],
  VOTE: ['option_id'],
  CLOSE_POLL: ['expected_plan_version'],
  DECIDE: ['proposal_id', 'option_id', 'expected_plan_version', 'expected_scope_version'],
  PAIRWISE_CHALLENGE: ['recommendation_id'],
  PAIRWISE_FEEDBACK: ['trip_id', 'challenge_id', 'chosen_color_id'],
};
const typedScope = [
  'scope_type',
  'target_id',
  'plan_date',
  'session',
  'selection_mode',
  'activity_ids',
];
const typedProposal = [
  ...typedScope,
  'title',
  'instruction',
  'required_attributes',
  'questions',
  'expected_plan_version',
  'expected_version',
  'base_decision_id',
];
const typedFields: Record<string, readonly string[]> = {
  LIST: [],
  OUTFIT_LIBRARY: [...typedScope, 'expected_plan_version', 'per_visit_contexts'],
  RECOMMEND: [...typedScope, 'constraints', 'model_version'],
  PREVIEW: typedProposal,
  CREATE_PROPOSAL: typedProposal,
  UPDATE_PROPOSAL: typedProposal,
  ADD_OPTION: [
    'attribute',
    'label',
    'value',
    'media_ids',
    'description',
    'outfit_id',
    'expected_plan_version',
  ],
  ADD_COMBINATION: ['color', 'garment', 'expected_plan_version'],
  DELETE_PROPOSAL: ['expected_plan_version'],
  CANCEL_PROPOSAL: ['expected_plan_version'],
  OPEN_POLL: ['proposal_id', 'attributes', 'questions', 'closes_at', 'expected_plan_version'],
  VOTE: ['answers', 'expected_plan_version'],
  CLOSE_POLL: ['expected_plan_version'],
  CANCEL_POLL: ['expected_plan_version'],
  DECIDE: [
    'proposal_id',
    'selections',
    'direct',
    'expected_scope_version',
    'expected_plan_version',
  ],
  SET_SESSION: ['session', 'expected_plan_version'],
  HIDE_MEDIA: ['reason', 'expected_plan_version'],
  REPORT_MEDIA: ['reason', 'expected_plan_version'],
};

export class DresscodeProxy {
  private readonly client: TripClient;
  private readonly images: DressCodeImageHttp;
  constructor(
    private readonly validateSession: SessionValidator,
    client?: TripClient,
  ) {
    if (client) {
      this.client = client;
      this.images = new DressCodeImageHttp(validateSession, client);
      return;
    }
    const target = process.env.TRIP_GRPC_TARGET ?? '127.0.0.1:3202';
    const secret = process.env.GATEWAY_TRIP_SECRET ?? '';
    if (!isInternalGrpcTarget(target) || secret.length < 32)
      throw new Error('Gateway Trip configuration invalid');
    this.client = new TripClient(target, secret);
    this.images = new DressCodeImageHttp(validateSession, this.client);
  }
  matches(request: IncomingMessage & { originalUrl?: string }) {
    const path = new URL(request.originalUrl ?? request.url ?? '/', 'http://localhost').pathname;
    return (
      /^\/api\/v1\/trips\/[^/]+\/dresscode(?:\/|$)/.test(path) ||
      /^\/api\/v1\/dresscode(?:\/|$)/.test(path)
    );
  }
  async handle(request: IncomingMessage & { originalUrl?: string }, response: ServerResponse) {
    response.setHeader('Cache-Control', 'no-store');
    let write = false;
    try {
      const url = new URL(request.originalUrl ?? request.url ?? '/', 'http://localhost');
      const image = dressImageRoute(url.pathname);
      if (image) return this.images.handle(request, response, url, image);
      const route = dresscodeRoute(request.method ?? '', url.pathname);
      if (!route) return fail(response, 404, 'RESOURCE_NOT_FOUND');
      // A preview has a POST body but never creates an operation or a receipt.
      const hasBody =
        route.action !== 'LIST' && (route.action !== 'OUTFIT_LIBRARY' || request.method === 'POST');
      write =
        hasBody &&
        !['PREVIEW_CLOTHING_NOTICES', 'PREVIEW', 'OUTFIT_LIBRARY'].includes(route.action);
      const auth = await authenticate(request, response, this.validateSession, write);
      if (!auth) return;
      ensureQuery(
        url,
        hasBody
          ? []
          : route.action === 'OUTFIT_LIBRARY'
            ? ['schema_version', ...typedScope, 'expected_plan_version']
            : ['schema_version'],
      );
      const body: Record<string, unknown> = hasBody ? record(await requestBody(request)) : {};
      if (!hasBody && route.action === 'OUTFIT_LIBRARY')
        for (const [key, value] of url.searchParams) {
          if (key === 'schema_version') continue;
          body[key] =
            key === 'activity_ids'
              ? value
                ? value.split(',')
                : []
              : key === 'expected_plan_version'
                ? Number(value)
                : value;
        }
      const version = hasBody
        ? body.schema_version
        : url.searchParams.has('schema_version')
          ? Number(url.searchParams.get('schema_version'))
          : undefined;
      if (version !== undefined && version !== 2) throw new RequestError('Invalid schema version');
      const typed = version === 2;
      if (typed && route.action === 'RECOMMEND') write = false;
      const allowed = typed ? typedFields[route.action] : fields[route.action];
      if (!allowed) throw new RequestError('Typed workflow required');
      onlyKeys(body, [...allowed, ...(typed ? ['schema_version'] : [])]);
      const tripId = route.tripId ?? body.trip_id;
      if (typeof tripId !== 'string' || !uuid.test(tripId))
        throw new RequestError('Invalid Trip ID');
      const payload = { ...body };
      if (typed) payload.schema_version = 2;
      delete payload.trip_id;
      if (route.resourceId)
        payload[
          [
            'UPDATE_PROPOSAL',
            'DELETE_PROPOSAL',
            'CANCEL_PROPOSAL',
            'ADD_OPTION',
            'ADD_COMBINATION',
          ].includes(route.action)
            ? 'proposal_id'
            : route.action === 'SET_SESSION'
              ? 'activity_id'
              : ['HIDE_MEDIA', 'REPORT_MEDIA'].includes(route.action)
                ? 'media_id'
                : 'poll_id'
        ] = route.resourceId;
      const result = await this.client.call<Record<string, unknown>, Record<string, unknown>>(
        'ExecuteDresscode',
        {
          actor_user_id: auth.actorUserId,
          trip_id: tripId.toLowerCase(),
          action: route.action,
          ...(write ? { operation_id: idempotencyKey(request, true) } : {}),
          payload_json: JSON.stringify(payload),
        },
        auth.correlationId,
      );
      const data = responseRecord(JSON.parse(String(result.result_json ?? 'null')));
      json(response, typed && route.action === 'RECOMMEND' ? 200 : route.status, {
        data,
        meta: { correlation_id: auth.correlationId },
      });
    } catch (error) {
      if (error instanceof RequestError) return fail(response, 400, 'VALIDATION_FAILED');
      return grpcFailure(response, error, write);
    }
  }
  close() {
    this.client.close();
  }
}
