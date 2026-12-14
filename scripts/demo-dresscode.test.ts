import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error native CLI module
import {
  assertAcceptedTrip,
  invitationMailToken,
  seedDresscodeGuidance,
} from './demo-scenarios.mjs';

describe('demo invitation selection', () => {
  afterEach(() => vi.unstubAllGlobals());
  const actor = { email: 'member@wolfari.test', access: 'test-only' };
  const trip = { id: randomUUID(), name: 'Wolfari Demo — Đà Nẵng' };
  const invitation = { id: randomUUID(), email: actor.email, trip_id: trip.id };
  const requestedAt = '2032-05-02T12:00:00Z';
  it('fails fast on a completed acceptance receipt for a different trip without rewriting it', () => {
    const receipt = { membership: { trip_id: randomUUID() } };
    const original = structuredClone(receipt);
    expect(() => assertAcceptedTrip(receipt, trip.id, 'holder')).toThrow(
      'DEMO_ACCEPTED_TRIP_MISMATCH: accept-holder',
    );
    expect(receipt).toEqual(original);
    expect(() => assertAcceptedTrip({}, trip.id, 'member')).toThrow('DEMO_ACCEPTED_TRIP_MISMATCH');
    expect(() =>
      assertAcceptedTrip({ membership: { trip_id: trip.id } }, trip.id, 'holder'),
    ).not.toThrow();
  });
  it('filters other trips and old messages, then previews same-name messages before accepting a token', async () => {
    const message = (ID: string, seconds: number, name = trip.name, email = actor.email) => ({
      ID,
      Created: new Date(Date.parse(requestedAt) + seconds * 1000).toISOString(),
      To: [{ Address: email }],
      Subject: 'Lời mời tham gia chuyến đi “' + name + '” từ Demo owner',
    });
    const viewed: string[] = [];
    const previewed: string[] = [];
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      if (url.includes('/messages?'))
        return Response.json({
          messages: [
            message('other-trip', 30, 'API acceptance'),
            message('other-user', 20, trip.name, 'other@wolfari.test'),
            message('old', -30),
            message('resolved', 10),
            message('wrong-id', 5),
            message('correct', 2),
          ],
        });
      if (url.includes('/message/')) {
        const id = url.split('/').at(-1)!;
        viewed.push(id);
        return Response.json({ Text: 'http://localhost:5273/invitations#token=' + id });
      }
      expect(url).toMatch(/\/invitations\/preview$/);
      expect(options.method).toBe('POST');
      const { token } = JSON.parse(String(options.body));
      previewed.push(token);
      if (token === 'resolved') return Response.json({}, { status: 404 });
      return Response.json({
        data: {
          id: token === 'correct' ? invitation.id : randomUUID(),
          trip_name: trip.name,
          status: 'PENDING',
        },
      });
    });
    expect(await invitationMailToken(actor, trip, invitation, requestedAt)).toBe('correct');
    expect(viewed).toEqual(['resolved', 'wrong-id', 'correct']);
    expect(previewed).toEqual(viewed);
  });
  it('rejects an invitation journal for another trip before accessing mail or the Gateway', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(
      invitationMailToken(actor, trip, { ...invitation, trip_id: randomUUID() }, requestedAt),
    ).rejects.toThrow('DEMO_INVITATION_MISMATCH');
    expect(fetch).not.toHaveBeenCalled();
  });
});

const requireContract = createRequire(resolve('packages/contracts/package.json'));
const Ajv = requireContract('ajv');
const ajv = new Ajv({ strict: false, allErrors: true });
requireContract('ajv-formats')(ajv);
const spec = JSON.parse(readFileSync('docs/api/dresscode.openapi.json', 'utf8'));
const validator = (name: string) =>
  ajv.compile({
    $ref: '#/components/schemas/' + name,
    components: spec.components,
  });
const proposalInput = validator('TypedDresscodeProposalInput');
const decisionInput = validator('TypedDresscodeDecision');
const base = '/api/v1/trips/' + randomUUID(),
  activityId = randomUUID(),
  tripDay = '2032-05-02';
type Body = {
  scope_type: string;
  plan_date?: string;
  target_id?: string;
  expected_plan_version: number;
  proposal_id?: string;
  questions: { attribute: string; options: { label: string; value: { name: string } }[] }[];
};

function fixture(operations: Record<string, unknown> = {}, legacy: object[] = []) {
  const receipts = new Map<string, object>();
  const drafts = new Map<string, Body & { id: string; version: number; can_confirm: boolean }>();
  const decisions: { id: string; proposal_id: string; active: boolean }[] = [];
  const writes: string[] = [];
  let version = 4;
  const read = async () => ({
    plan_version: version,
    legacy,
    proposals: [...drafts.values()],
    decisions,
  });
  const step = async (
    name: string,
    prepare: () => Promise<{ path: string; body: Body }>,
    expected: number[],
  ) => {
    if (receipts.has(name)) return receipts.get(name);
    const { path, body } = await prepare();
    expect(expected).toEqual([201]);
    expect(body.expected_plan_version).toBe(version);
    writes.push(path);
    let result;
    if (path === base + '/dresscode/proposals') {
      expect(proposalInput(body), JSON.stringify(proposalInput.errors)).toBe(true);
      if (body.scope_type === 'ACTIVITY') expect(body.target_id).toBe(activityId);
      if (body.scope_type === 'DAY') expect(body.plan_date).toBe(tripDay);
      const id = randomUUID();
      const draft = { ...body, id, can_confirm: true, version: 1, status: 'DRAFT' };
      Object.assign(draft.questions[0].options[0], { id: randomUUID() });
      drafts.set(id, draft);
      result = { proposal_id: id, version: 1, plan_version: version };
    } else {
      expect(path).toBe(base + '/dresscode/decisions');
      expect(decisionInput(body), JSON.stringify(decisionInput.errors)).toBe(true);
      const draft = drafts.get(body.proposal_id!)!;
      expect(body).toMatchObject({
        direct: true,
        expected_scope_version: 0,
        selections: { GARMENT: Reflect.get(draft.questions[0].options[0], 'id') },
      });
      const decision = { id: randomUUID(), proposal_id: draft.id, active: true };
      decisions.push(decision);
      result = { ...decision, plan_version: ++version };
    }
    receipts.set(name, result);
    return result;
  };
  return {
    run: () => seedDresscodeGuidance({ base, tripDay, activityId, operations, step, read }),
    writes,
    drafts,
    decisions,
    receipts,
  };
}

describe('demo typed dresscode guidance', () => {
  it('creates three checked decisions with server option IDs and replays without new writes', async () => {
    const demo = fixture();
    const result = { typedConfirmed: ['TRIP', 'DAY', 'ACTIVITY'], legacyPreserved: [] };
    expect(await demo.run()).toEqual(result);
    expect(await demo.run()).toEqual(result);
    expect(demo.writes).toHaveLength(6);
    demo.decisions[0].active = false;
    await expect(demo.run()).rejects.toThrow('DEMO_DRESSCODE_DECISION_MISSING');
    expect(demo.writes).toHaveLength(6);
  });
  it('preserves earlier legacy receipts and committed legacy writes, and recovers from a rejected legacy create', async () => {
    const old = {
      'dress-code-0': { complete: true },
      'dress-code-1': { body: { label: 'Beach' } },
      'dress-code-2': { body: { label: 'City' } },
    };
    const original = structuredClone(old);
    const demo = fixture(old, [{ scope_type: 'DAY', plan_date: tripDay, label: 'Beach' }]);
    expect(await demo.run()).toEqual({
      typedConfirmed: ['ACTIVITY'],
      legacyPreserved: ['TRIP', 'DAY'],
    });
    expect(old).toEqual(original);
    expect(demo.writes).toHaveLength(2);
  });
  it('refuses to confirm an intervening edit to an unfinished seed draft', async () => {
    const demo = fixture();
    await demo.run();
    demo.receipts.delete('dresscode-v2-decision-0');
    [...demo.drafts.values()][0].version++;
    await expect(demo.run()).rejects.toThrow('DEMO_DRESSCODE_DRAFT_CHANGED');
    expect(demo.writes).toHaveLength(6);
  });
});
