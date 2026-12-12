import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import type { QueryClient } from '../trip-common';
import { ACCESS_SQL, type AccessRow } from '../planning/plan.projection';
import type { DresscodeInput } from './dresscode.service';
import { DresscodeV11Service } from './v11.service';

function fixture() {
  const activityId = randomUUID();
  const input: DresscodeInput = {
    action: 'OUTFIT_LIBRARY',
    tripId: randomUUID(),
    actorUserId: randomUUID(),
    correlationId: randomUUID(),
    payload: { schema_version: 2, scope_type: 'TRIP' },
  };
  let current: AccessRow | undefined = {
    id: input.tripId,
    start_at: '2026-12-10T00:00:00Z',
    end_at: '2026-12-12T00:00:00Z',
    timezone: 'Asia/Ho_Chi_Minh',
    plan_edit_policy: 'ALL_MEMBERS',
    plan_version: 1,
    export_revision: 1,
    archived_at: null,
    membership_id: randomUUID(),
    role: 'MEMBER',
    selected_editor: false,
  };
  let transactionOpen = false;
  const providerTransactionStates: boolean[] = [];
  const query = vi.fn(async (sql: string) => {
    if (sql === ACCESS_SQL) return { rows: current ? [current] : [] };
    if (sql.includes('SELECT a.id,a.title,a.activity_type'))
      return {
        rows: [
          {
            id: activityId,
            title: 'A saved visit',
            activity_type: 'SIGHTSEEING',
            plan_date: '2026-12-11',
            local_hour: 8,
            session: null,
          },
        ],
      };
    if (sql.includes('SELECT a.id,a.activity_type,l.provider'))
      return {
        rows: [
          {
            id: activityId,
            activity_type: 'SIGHTSEEING',
            provider: 'WOLFARI',
            provider_place_id: 'dn-pho-co-hoi-an',
            metadata: { category: 'old_quarter' },
            latitude: 15.88,
            longitude: 108.338,
            starts_at: '2026-12-11T01:00:00Z',
            ends_at: '2026-12-11T03:00:00Z',
            duration_minutes: 120,
          },
        ],
      };
    return { rows: [] };
  });
  const database = {
    withTransaction: async <T>(work: (client: QueryClient) => Promise<T>) => {
      expect(transactionOpen).toBe(false);
      transactionOpen = true;
      try {
        return await work({ query } as unknown as QueryClient);
      } finally {
        transactionOpen = false;
      }
    },
  } as unknown as DatabaseProvider;
  const rankDresscode = vi.fn(async () => {
    providerTransactionStates.push(transactionOpen);
    return {
      result_json: JSON.stringify({
        outfit_context: [
          {
            activity_id: activityId,
            category: 'old_quarter',
            environment: 'OUTDOOR',
            weather: null,
          },
        ],
      }),
    };
  });
  return {
    input,
    database,
    rankDresscode,
    query,
    providerTransactionStates,
    setAccess: (next: AccessRow | undefined) => {
      current = next;
    },
    access: () => current!,
  };
}

describe('v13 outfit preview provider boundary', () => {
  it('finishes the read snapshot before calling Travel and rechecks access before returning', async () => {
    const f = fixture();
    const result = await new DresscodeV11Service(f.database, {
      rankDresscode: f.rankDresscode,
    }).execute(f.input);
    expect(f.rankDresscode).toHaveBeenCalledOnce();
    expect(f.providerTransactionStates).toEqual([false]);
    expect(f.query.mock.calls.filter(([sql]) => sql === ACCESS_SQL)).toHaveLength(2);
    expect(result.plan_version).toBe(1);
    expect(result.top_scored_outfits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'casual_nang_dong', score: expect.any(Number) }),
      ]),
    );
    expect(f.query.mock.calls.every(([sql]) => !/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql))).toBe(
      true,
    );
  });

  it.each(['version', 'archived', 'membership', 'left'] as const)(
    'rejects a %s change while the provider request is in flight',
    async (change) => {
      const f = fixture();
      f.rankDresscode.mockImplementationOnce(async () => {
        const prior = f.access();
        f.setAccess(
          change === 'left'
            ? undefined
            : {
                ...prior,
                ...(change === 'version' ? { plan_version: 2 } : {}),
                ...(change === 'archived' ? { archived_at: '2026-12-10T04:00:00Z' } : {}),
                ...(change === 'membership' ? { membership_id: randomUUID() } : {}),
              },
        );
        return { result_json: '{"outfit_context":[]}' };
      });
      await expect(
        new DresscodeV11Service(f.database, { rankDresscode: f.rankDresscode }).execute(f.input),
      ).rejects.toMatchObject({
        code: change === 'left' ? 'RESOURCE_NOT_FOUND' : 'VERSION_CONFLICT',
      });
    },
  );

  it('keeps catalog browsing available when the provider is unavailable', async () => {
    const f = fixture();
    f.rankDresscode.mockRejectedValueOnce(new Error('Travel unavailable'));
    const result = await new DresscodeV11Service(f.database, {
      rankDresscode: f.rankDresscode,
    }).execute(f.input);
    expect(result.catalog).toHaveLength(62);
    expect(result.outfits).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'casual_nang_dong' })]),
    );
    expect(f.query.mock.calls.filter(([sql]) => sql === ACCESS_SQL)).toHaveLength(2);
  });
});
