import { describe, expect, it, vi } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import type { ConfigService } from '@nestjs/config';
import type { TravelClient } from '../planning/travel.client';
import { DresscodeService, type DresscodeInput } from './dresscode.service';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const tripId = id(1),
  actor = id(2),
  memberId = id(3),
  proposalId = id(4),
  pollId = id(5),
  optionId = id(6);
const access = {
  id: tripId,
  timezone: 'Asia/Ho_Chi_Minh',
  start_at: '2026-12-07T00:00:00Z',
  end_at: '2026-12-10T00:00:00Z',
  plan_edit_policy: 'OWNER_ONLY',
  plan_version: 4,
  export_revision: 4,
  archived_at: null,
  membership_id: memberId,
  role: 'OWNER',
  selected_editor: false,
};
function harness(overrides: Record<string, unknown> = {}, eligible = true, pollStatus = 'OPEN') {
  const receipts = new Map<string, Record<string, unknown>>();
  let savedVote: string | undefined;
  const query = vi.fn(
    async (sql: string, params: unknown[] = []): Promise<{ rows: Record<string, unknown>[] }> => {
      if (sql.includes('FROM trips t JOIN trip_members'))
        return { rows: [{ ...access, ...overrides }] };
      if (sql.startsWith('SELECT operation_id,trip_id'))
        return { rows: receipts.has(String(params[0])) ? [receipts.get(String(params[0]))!] : [] };
      if (sql.startsWith('SELECT * FROM dresscode_polls WHERE trip_id=')) return { rows: [] };
      if (sql.startsWith('SELECT * FROM dresscode_polls WHERE id='))
        return {
          rows: [
            {
              id: pollId,
              trip_id: tripId,
              proposal_id: proposalId,
              status: pollStatus,
              closes_at: new Date(Date.now() + 86400000),
              opened_at: new Date(),
              closed_at: null,
              tally: null,
            },
          ],
        };
      if (sql.startsWith('SELECT member_id FROM dresscode_poll_electorate'))
        return { rows: eligible ? [{ member_id: memberId }] : [] };
      if (sql.startsWith('SELECT id,label,colors'))
        return {
          rows: [
            {
              id: optionId,
              label: 'Trắng',
              colors: [{ name_vi: 'Trắng', hex: '#FFFFFF' }],
              instruction: null,
            },
          ],
        };
      if (sql.startsWith('INSERT INTO dresscode_votes')) {
        savedVote = String(params[3]);
        return { rows: [] };
      }
      if (sql.startsWith('SELECT member_id,option_id FROM dresscode_votes'))
        return { rows: savedVote ? [{ member_id: memberId, option_id: savedVote }] : [] };
      if (sql.startsWith('SELECT id FROM trip_members')) return { rows: [{ id: memberId }] };
      if (sql.includes('INSERT INTO trip_operations(')) {
        receipts.set(String(params[0]), {
          operation_id: params[0],
          trip_id: params[1],
          operation_type: params[2],
          actor_user_id: params[3],
          request_hash: params[4],
          state: 'SUCCEEDED',
          outcome: JSON.parse(String(params[6])),
        });
      }
      return { rows: [] };
    },
  );
  const database = {
    query,
    withTransaction: (work: (client: { query: typeof query }) => Promise<unknown>) =>
      work({ query }),
  } as unknown as DatabaseProvider;
  const travel = { rankDresscode: vi.fn() };
  const service = new DresscodeService(
    database,
    travel as unknown as TravelClient,
    { get: () => 's'.repeat(32) } as unknown as ConfigService,
  );
  const input = (action: string, payload: Record<string, unknown>): DresscodeInput => ({
    action,
    actorUserId: actor,
    tripId,
    operationId: id(9),
    correlationId: id(10),
    payload,
  });
  return { service, query, input, receipts, travel };
}

describe('dresscode service permission, voting and receipt boundaries', () => {
  it('requires current Trip membership before exposing any receipt', async () => {
    const h = harness();
    h.query.mockImplementation(async (sql) => ({
      rows: sql.includes('FROM trips t JOIN trip_members') ? [] : [],
    }));
    await expect(
      h.service.execute(h.input('VOTE', { poll_id: pollId, option_id: optionId })),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    expect(h.query.mock.calls.some(([sql]) => sql.startsWith('SELECT operation_id,trip_id'))).toBe(
      false,
    );
  });
  it('denies ordinary members from editor commands before receipt lookup', async () => {
    const h = harness({ role: 'MEMBER' });
    await expect(
      h.service.execute(h.input('DECIDE', { expected_plan_version: 4 })),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(h.query.mock.calls.some(([sql]) => sql.startsWith('SELECT operation_id,trip_id'))).toBe(
      false,
    );
  });
  it('does not allow a late-joining membership to vote in an existing electorate', async () => {
    const h = harness({ role: 'MEMBER' }, false);
    await expect(
      h.service.execute(h.input('VOTE', { poll_id: pollId, option_id: optionId })),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(h.query.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO dresscode_votes'))).toBe(
      false,
    );
  });
  it('accepts one vote and returns its stored outcome on an idempotent replay without a second write', async () => {
    const h = harness({ role: 'MEMBER' });
    const input = h.input('VOTE', { poll_id: pollId, option_id: optionId });
    const first = await h.service.execute(input);
    expect(first.tally).toMatchObject({ total_votes: 1, counts: { [optionId]: 1 } });
    expect(await h.service.execute(input)).toEqual(first);
    expect(
      h.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO dresscode_votes')),
    ).toHaveLength(1);
    expect(
      h.query.mock.calls.some(([sql]) => sql.startsWith('UPDATE trips SET plan_version')),
    ).toBe(false);
  });
  it('rejects an idempotency key reused for a different choice', async () => {
    const h = harness();
    await h.service.execute(h.input('VOTE', { poll_id: pollId, option_id: optionId }));
    await expect(
      h.service.execute(h.input('VOTE', { poll_id: pollId, option_id: id(7) })),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
  it('rejects closed polls, unknown choices, archive writes and stale plan versions', async () => {
    const closed = harness({}, true, 'CLOSED');
    await expect(
      closed.service.execute(closed.input('VOTE', { poll_id: pollId, option_id: optionId })),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const unknown = harness();
    await expect(
      unknown.service.execute(unknown.input('VOTE', { poll_id: pollId, option_id: id(77) })),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const archived = harness({ archived_at: new Date() });
    await expect(
      archived.service.execute(archived.input('VOTE', { poll_id: pollId, option_id: optionId })),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const stale = harness();
    await expect(
      stale.service.execute(stale.input('DECIDE', { expected_plan_version: 3 })),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', details: { plan_version: 4 } });
  });
  it('rejects client activity or weather injection at the recommendation boundary', async () => {
    const h = harness();
    await expect(
      h.service.execute(h.input('RECOMMEND', { scope_type: 'TRIP', activities: [] })),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      h.service.execute(h.input('RECOMMEND', { scope_type: 'TRIP', weather: {} })),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(h.query).not.toHaveBeenCalled();
  });
  it('distinguishes a rejected ranking input from an unavailable Travel service', async () => {
    for (const [code, expected] of [
      [3, 'VALIDATION_FAILED'],
      [14, 'SERVICE_UNAVAILABLE'],
    ] as const) {
      const h = harness();
      h.travel.rankDresscode.mockRejectedValue({ code });
      await expect(
        h.service.execute(
          h.input('RECOMMEND', {
            scope_type: 'TRIP',
            model_version: 'unknown-model',
          }),
        ),
      ).rejects.toMatchObject({ code: expected });
      expect(
        h.query.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO dresscode_recommendations')),
      ).toBe(false);
    }
  });
});
