import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import pg, { type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import type { DresscodeInput } from './dresscode.service';
import { DresscodeV11Service } from './v11.service';
import { loadV11State, type V11State } from './v11-read-model';
import { CONCEPT_RANKING_DATA } from './concept-ranking-data';
import { digest, insertReceipt, type QueryClient } from '../trip-common';
import { normalizeSelection, type Attribute, type TypedRule } from './v11-domain';

type Actor = { userId: string; memberId: string };
type Workspace = { tripId: string; owner: Actor; member: Actor; activityId: string };
type IsolatedDatabase = { client: pg.Client; connectionString: string };
type DatabaseHarness = (run: (database: IsolatedDatabase) => Promise<void>) => Promise<void>;
type QuestionInput = {
  attribute: Attribute;
  options: { label: string; value: TypedRule; media_ids: string[] }[];
};

const white: TypedRule = {
  mode: 'FIXED',
  primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' },
};
const blue: TypedRule = {
  mode: 'FIXED',
  primary_color: { name_vi: 'Xanh', hex: '#0000FF' },
};
const aoDai: TypedRule = {
  mode: 'REQUIRED',
  name: 'Áo dài',
  accepted_variants: ['Truyền thống', 'Cách tân'],
};
const groupShirt: TypedRule = {
  mode: 'REQUIRED',
  name: 'Áo thun nhóm',
  accepted_variants: ['Áo thun', 'Áo polo'],
};
const linenShirt: TypedRule = {
  mode: 'REQUIRED',
  name: 'Sơ mi linen',
  accepted_variants: ['Dài tay', 'Ngắn tay'],
};
const free: TypedRule = { mode: 'FREE' };
const nonConcretePollRules: { label: string; attribute: Attribute; value: TypedRule }[] = [
  { label: 'inherited color', attribute: 'COLOR', value: { mode: 'INHERIT' } },
  { label: 'inherited garment', attribute: 'GARMENT', value: { mode: 'INHERIT' } },
  {
    label: 'recommended garment',
    attribute: 'GARMENT',
    value: { mode: 'RECOMMENDED', name: 'Sơ mi', accepted_variants: [] },
  },
];

describe('typed Dresscode workflow on a disposable PostgreSQL database', () => {
  let pool: pg.Pool;
  let service: DresscodeV11Service;
  let finishFixture: (() => void) | undefined;
  let fixtureTask: Promise<void> | undefined;
  let rejectNextOutbox = false;
  let delayNextRoundClose = false;
  let delayedCloseError: unknown;

  async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const value = await work(client);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // After a VM clock correction, wait only for timestamps already committed in
  // this poll. Both the vote trigger and the LIST cutoff use the real DB clock.
  async function waitForRoundClock(client: PoolClient | pg.Pool, roundId: unknown) {
    await client.query(
      `SELECT pg_sleep(least(2, extract(epoch FROM latest - statement_timestamp()))::double precision)
       FROM (SELECT greatest(r.opened_at,
         (SELECT max(updated_at) FROM dresscode_v11_votes WHERE poll_id=r.id)) AS latest
         FROM dresscode_v11_rounds r WHERE r.id=$1) AS poll
       WHERE latest > statement_timestamp()`,
      [roundId],
    );
  }

  beforeAll(async () => {
    const helper = pathToFileURL(resolve('scripts/dresscode-v11-test-database.mjs')).href;
    const harness = (await import(/* @vite-ignore */ helper))
      .withIsolatedTripDatabase as DatabaseHarness;
    let announceReady!: () => void;
    let announceFailure!: (error: unknown) => void;
    const ready = new Promise<void>((accept, reject) => {
      announceReady = accept;
      announceFailure = reject;
    });
    const finished = new Promise<void>((accept) => {
      finishFixture = accept;
    });
    fixtureTask = harness(async ({ connectionString }) => {
      pool = new pg.Pool({ connectionString, max: 8 });
      const database = {
        query: pool.query.bind(pool),
        withTransaction: <T>(work: (client: QueryClient) => Promise<T>) =>
          transaction(async (client) => {
            const wrapper = {
              query: async (sql: string, values?: unknown[]) => {
                if (
                  delayNextRoundClose &&
                  sql.startsWith("UPDATE dresscode_v11_rounds SET status='CLOSED'")
                ) {
                  delayNextRoundClose = false;
                  await client.query(
                    `SELECT pg_sleep(greatest(0,extract(epoch FROM
                    (closes_at-clock_timestamp())))::double precision+0.03)
                    FROM dresscode_v11_rounds WHERE id=$1`,
                    [values![0]],
                  );
                  try {
                    return await client.query(sql, values);
                  } catch (error) {
                    delayedCloseError = error;
                    throw error;
                  }
                }
                if (rejectNextOutbox && sql.includes('INSERT INTO outbox_events')) {
                  rejectNextOutbox = false;
                  throw new Error('ISOLATED_TEST_OUTBOX_FAILURE');
                }
                if (sql.startsWith('INSERT INTO dresscode_v11_votes')) {
                  await waitForRoundClock(client, values![0]);
                }
                return client.query(sql, values);
              },
            };
            return work(wrapper as QueryClient);
          }),
      } as unknown as DatabaseProvider;
      service = new DresscodeV11Service(database);
      announceReady();
      try {
        await finished;
      } finally {
        await pool.end();
      }
    });
    void fixtureTask.catch(announceFailure);
    await ready;
  }, 120_000);

  afterAll(async () => {
    finishFixture?.();
    await fixtureTask;
  }, 60_000);

  async function workspace(): Promise<Workspace> {
    const tripId = randomUUID();
    const owner = { userId: randomUUID(), memberId: randomUUID() };
    const member = { userId: randomUUID(), memberId: randomUUID() };
    const activityId = randomUUID();
    await pool.query(
      `INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id,plan_edit_policy)
       VALUES($1,'Isolated typed workflow',clock_timestamp()-interval '1 day',
         clock_timestamp()+interval '3 days','Asia/Ho_Chi_Minh',$2,'ALL_MEMBERS')`,
      [tripId, owner.userId],
    );
    await pool.query(
      `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at)
       VALUES($1,$3,$4,'OWNER',clock_timestamp()-interval '1 minute'),
         ($2,$3,$5,'MEMBER',clock_timestamp()-interval '1 minute')`,
      [owner.memberId, member.memberId, tripId, owner.userId, member.userId],
    );
    await pool.query(
      `INSERT INTO activities(id,trip_id,title,starts_at,ends_at,position,created_by_user_id)
       VALUES($1,$2,'Occurrence',date_trunc('day',clock_timestamp())+interval '2 hours',
         date_trunc('day',clock_timestamp())+interval '3 hours',0,$3)`,
      [activityId, tripId, owner.userId],
    );
    return { tripId, owner, member, activityId };
  }

  async function versions(work: Workspace) {
    return (
      await pool.query<{ plan_version: number; export_revision: number }>(
        'SELECT plan_version,export_revision FROM trips WHERE id=$1',
        [work.tripId],
      )
    ).rows[0]!;
  }

  async function input(
    work: Workspace,
    action: string,
    payload: Record<string, unknown>,
    actor = work.owner,
    operationId = randomUUID(),
  ): Promise<DresscodeInput> {
    const revision = await versions(work);
    return {
      action,
      actorUserId: actor.userId,
      tripId: work.tripId,
      operationId,
      correlationId: randomUUID(),
      payload:
        action === 'LIST' || action === 'VOTE'
          ? payload
          : { expected_plan_version: revision.plan_version, ...payload },
    };
  }

  async function execute(
    work: Workspace,
    action: string,
    payload: Record<string, unknown> = {},
    actor = work.owner,
  ) {
    return service.execute(await input(work, action, payload, actor));
  }

  async function state(work: Workspace): Promise<V11State> {
    return transaction((client) => loadV11State(client as unknown as QueryClient, work.tripId));
  }

  function questions(
    attributes: Attribute[],
    values: Partial<Record<Attribute, TypedRule[]>> = {},
  ): QuestionInput[] {
    return attributes.map((attribute) => ({
      attribute,
      options: (
        values[attribute] ?? (attribute === 'COLOR' ? [blue, white] : [aoDai, groupShirt])
      ).map((value, index) => ({
        label: `${attribute} ${index}`,
        value,
        media_ids: [],
      })),
    }));
  }

  async function proposal(
    work: Workspace,
    attributes: Attribute[] = ['COLOR', 'GARMENT'],
    values: Partial<Record<Attribute, TypedRule[]>> = {},
    scope: Record<string, unknown> = { scope_type: 'TRIP' },
  ): Promise<string> {
    const scopeKey = normalizeSelection(scope).scope_key;
    const base = (await state(work)).decisions.find(
      (decision) => decision.active && decision.scope_key === scopeKey,
    );
    const result = await execute(work, 'CREATE_PROPOSAL', {
      ...scope,
      ...(base ? { base_decision_id: base.id } : {}),
      title: 'Typed proposal',
      required_attributes: attributes,
      questions: questions(attributes, values),
    });
    return String(result.proposal_id);
  }

  async function open(
    work: Workspace,
    proposalId: string,
    attributes?: Attribute[],
    seconds = 3600,
  ): Promise<string> {
    const deadline = (
      await pool.query<{ deadline: Date }>(
        "SELECT clock_timestamp()+$1::double precision*interval '1 second' AS deadline",
        [seconds],
      )
    ).rows[0]!.deadline.toISOString();
    const result = await execute(work, 'OPEN_POLL', {
      proposal_id: proposalId,
      closes_at: deadline,
      ...(attributes ? { attributes } : {}),
    });
    const current = await state(work);
    const proposed = current.proposals.find((entry) => entry.id === proposalId)!;
    if (
      current.decisions.some(
        (decision) => decision.active && decision.scope_key === proposed.scope_key,
      )
    ) {
      // This disposable fixture simulates the published deadline without waiting
      // 24 hours. Production/API deadline immutability is tested independently.
      await fixtureDeadline(String(result.poll_id), seconds);
    }
    return String(result.poll_id);
  }

  async function fixtureDeadline(roundId: string, seconds: number) {
    await transaction(async (client) => {
      await client.query(
        'ALTER TABLE dresscode_v11_rounds DISABLE TRIGGER dresscode_v11_round_lifecycle',
      );
      // A VM clock step must not move the simulated deadline before committed votes or membership changes.
      await client.query(
        `UPDATE dresscode_v11_rounds r SET closes_at=date_trunc('milliseconds',
           greatest(clock_timestamp(),r.opened_at,
             (SELECT max(updated_at) FROM dresscode_v11_votes WHERE poll_id=r.id),
             (SELECT max(greatest(joined_at,left_at)) FROM trip_members WHERE trip_id=r.trip_id))
           + $2::double precision*interval '1 second')
         WHERE r.id=$1 AND r.status='OPEN'`,
        [roundId, seconds],
      );
      await client.query(
        'ALTER TABLE dresscode_v11_rounds ENABLE TRIGGER dresscode_v11_round_lifecycle',
      );
    });
  }

  async function expireReplacementRound(work: Workspace, roundId: string) {
    const snapshot = await state(work);
    const round = snapshot.rounds.find((entry) => entry.id === roundId)!;
    const proposed = snapshot.proposals.find((entry) => entry.id === round.proposal_id)!;
    if (
      snapshot.decisions.some(
        (decision) => decision.active && decision.scope_key === proposed.scope_key,
      )
    ) {
      await fixtureDeadline(roundId, 0.06);
      await waitUntilDeadline(roundId);
    }
  }

  function option(
    snapshot: V11State,
    proposalId: string,
    roundId: string | null,
    attribute: Attribute,
    position = 0,
  ): string {
    const chosen = snapshot.options.find(
      (item) =>
        item.proposal_id === proposalId &&
        item.round_id === roundId &&
        item.attribute === attribute &&
        item.position === position,
    );
    expect(chosen, `Missing ${attribute} option ${position} in round ${roundId}`).toBeDefined();
    return chosen!.id;
  }

  async function vote(
    work: Workspace,
    roundId: string,
    actor: Actor,
    answers: Partial<Record<Attribute, string>>,
  ) {
    return execute(
      work,
      'VOTE',
      {
        poll_id: roundId,
        answers: Object.entries(answers).map(([attribute, option_id]) => ({
          attribute,
          option_id,
        })),
      },
      actor,
    );
  }

  // Seed votes recorded under the previous partial-ballot API without sending a new partial command.
  async function historicalVote(
    work: Workspace,
    roundId: string,
    actor: Actor,
    answers: Partial<Record<Attribute, string>>,
  ) {
    const current = await state(work);
    const round = current.rounds.find((entry) => entry.id === roundId)!;
    await waitForRoundClock(pool, roundId);
    for (const [attribute, optionId] of Object.entries(answers))
      await pool.query(
        `INSERT INTO dresscode_v11_votes(poll_id,trip_id,proposal_id,attribute,member_id,option_id)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [roundId, work.tripId, round.proposal_id, attribute, actor.memberId, optionId],
      );
  }

  async function join(work: Workspace, timing: 'initial' | 'current' = 'current'): Promise<Actor> {
    const actor = { userId: randomUUID(), memberId: randomUUID() };
    await transaction(async (client) => {
      await client.query('SELECT id FROM trips WHERE id=$1 FOR UPDATE', [work.tripId]);
      // Initial voters belong to the same cohort as the seeded members. Preserve
      // real join times for cases that exercise changes during or after a poll.
      await client.query(
        `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at)
         VALUES($1,$2,$3,'MEMBER',CASE WHEN $4='initial'
           THEN (SELECT joined_at FROM trip_members WHERE id=$5) ELSE clock_timestamp() END)`,
        [actor.memberId, work.tripId, actor.userId, timing, work.owner.memberId],
      );
      await client.query('UPDATE trips SET membership_revision=membership_revision+1 WHERE id=$1', [
        work.tripId,
      ]);
    });
    return actor;
  }

  async function leave(work: Workspace, actor: Actor): Promise<void> {
    await transaction(async (client) => {
      await client.query('SELECT id FROM trips WHERE id=$1 FOR UPDATE', [work.tripId]);
      await client.query(
        "UPDATE trip_members SET left_at=clock_timestamp(),left_reason='LEFT' WHERE id=$1",
        [actor.memberId],
      );
      await client.query('UPDATE trips SET membership_revision=membership_revision+1 WHERE id=$1', [
        work.tripId,
      ]);
    });
  }

  async function waitUntilDeadline(roundId: string): Promise<void> {
    const limit = performance.now() + 5_000;
    for (;;) {
      const { rows } = await pool.query<{ remaining_ms: number }>(
        `SELECT extract(epoch FROM (closes_at-clock_timestamp()))::double precision * 1000
           AS remaining_ms FROM dresscode_v11_rounds WHERE id=$1`,
        [roundId],
      );
      const remaining = rows[0]!.remaining_ms;
      if (remaining <= 0) return;
      expect(performance.now(), `Poll ${roundId} has not reached its deadline`).toBeLessThan(limit);
      await delay(Math.min(remaining + 30, 250));
    }
  }

  async function readClosedRound(work: Workspace, roundId: string): Promise<V11State> {
    // A VM clock correction can occur between the deadline check and LIST.
    // Repeat only an OPEN read. Surface command failures and other states immediately.
    const limit = performance.now() + 5_000;
    for (;;) {
      await execute(work, 'LIST');
      const snapshot = await state(work);
      const round = snapshot.rounds.find((item) => item.id === roundId)!;
      if (round.status !== 'OPEN' || performance.now() >= limit) {
        expect(round.status).toBe('CLOSED');
        return snapshot;
      }
      await delay(100);
    }
  }

  async function initialOfficial(work: Workspace) {
    const proposed = await proposal(work, ['COLOR', 'GARMENT'], {
      COLOR: [white, free],
      GARMENT: [free, aoDai],
    });
    const snapshot = await state(work);
    const selections = {
      COLOR: option(snapshot, proposed, null, 'COLOR'),
      GARMENT: option(snapshot, proposed, null, 'GARMENT'),
    };
    const result = await execute(work, 'DECIDE', {
      proposal_id: proposed,
      selections,
      direct: true,
      expected_scope_version: 0,
    });
    return { proposalId: proposed, decisionId: String(result.id) };
  }

  async function unanimousSelections(work: Workspace, proposalId: string) {
    const roundId = await open(work, proposalId);
    const snapshot = await state(work);
    const attributes = snapshot.proposals.find(
      (item) => item.id === proposalId,
    )!.required_attributes;
    const selections = Object.fromEntries(
      attributes.map((attribute) => [attribute, option(snapshot, proposalId, roundId, attribute)]),
    );
    await vote(work, roundId, work.owner, selections);
    await vote(work, roundId, work.member, selections);
    await expireReplacementRound(work, roundId);
    return selections;
  }

  async function storedSnapshot(work: Workspace) {
    const effects = (
      await pool.query<{
        operations: number;
        audits: number;
        outbox: number;
      }>(
        `SELECT
         (SELECT count(*)::int FROM trip_operations WHERE trip_id=$1) AS operations,
         (SELECT count(*)::int FROM trip_audit_logs WHERE trip_id=$1) AS audits,
         (SELECT count(*)::int FROM outbox_events WHERE trip_id=$1) AS outbox`,
        [work.tripId],
      )
    ).rows[0]!;
    return { state: await state(work), versions: await versions(work), effects };
  }

  it.each([
    [6, 3, false],
    [6, 4, true],
    [6, 6, true],
    [10, 2, false],
    [10, 6, true],
  ] as const)(
    'requires more than half of all %i current members, not only the %i participating voters',
    async (size, approvals, accepted) => {
      const work = await workspace();
      const official = await initialOfficial(work);
      const actors = [work.owner, work.member];
      while (actors.length < size) actors.push(await join(work, 'initial'));
      const proposed = await proposal(work, ['COLOR']);
      const roundId = await open(work, proposed);
      const selected = option(await state(work), proposed, roundId, 'COLOR');
      for (const actor of actors.slice(0, approvals))
        await vote(work, roundId, actor, { COLOR: selected });
      await expect(execute(work, 'CLOSE_POLL', { poll_id: roundId })).rejects.toMatchObject({
        details: { reason: 'REPLACEMENT_VOTE_OPEN' },
      });
      await expect(
        execute(work, 'DECIDE', {
          proposal_id: proposed,
          selections: { COLOR: selected },
          expected_scope_version: 1,
        }),
      ).rejects.toMatchObject({ details: { reason: 'REPLACEMENT_VOTE_OPEN' } });
      const beforeDeadline = await execute(work, 'LIST');
      expect(beforeDeadline.proposals).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: proposed,
            can_confirm: false,
            cannot_confirm_reason: 'REPLACEMENT_VOTE_OPEN',
            replacement_vote: expect.objectContaining({
              eligible_voter_count: size,
              required_votes: Math.floor(size / 2) + 1,
              support_count: approvals,
              deadline_reached: false,
            }),
          }),
        ]),
      );
      await expireReplacementRound(work, roundId);
      const closed = await execute(work, 'LIST');
      expect(closed.proposals).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: proposed,
            status: 'CLOSED',
            can_confirm: accepted,
            replacement_vote: expect.objectContaining({
              eligible_voter_count: size,
              has_majority: accepted,
              deadline_reached: true,
            }),
          }),
        ]),
      );
      const before = await state(work);
      expect(before.decisions.filter((decision) => decision.active)).toEqual([
        expect.objectContaining({ id: official.decisionId }),
      ]);
      const request = execute(work, 'DECIDE', {
        proposal_id: proposed,
        selections: { COLOR: selected },
        expected_scope_version: 1,
      });
      if (!accepted) {
        await expect(request).rejects.toMatchObject({
          details: { reason: 'REPLACEMENT_MAJORITY_REQUIRED' },
        });
        expect((await state(work)).decisions).toEqual(before.decisions);
      } else {
        await request;
        const applied = await state(work);
        expect(applied.decisions.filter((decision) => decision.active)).toEqual([
          expect.objectContaining({ proposal_id: proposed, scope_version: 2 }),
        ]);
        expect(applied.decisions).toHaveLength(2);
      }
    },
    30_000,
  );

  it('uses a server-owned 24 hour replacement deadline and asks every required question', async () => {
    const work = await workspace();
    await initialOfficial(work);
    const proposed = await proposal(work);
    // Use the same clock as the service even when PostgreSQL runs in a separate VM.
    const databaseNow = async () =>
      (await pool.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0]!.now.getTime();
    const before = await databaseNow();
    const result = await execute(work, 'OPEN_POLL', {
      proposal_id: proposed,
      attributes: ['COLOR'],
      closes_at: new Date(before + 60_000).toISOString(),
    });
    const after = await databaseNow();
    const round = (await state(work)).rounds.find((entry) => entry.id === result.poll_id)!;
    expect(round.attributes).toEqual(['COLOR', 'GARMENT']);
    expect(new Date(round.closes_at).getTime() - before).toBeGreaterThanOrEqual(86_400_000);
    expect(new Date(round.closes_at).getTime() - after).toBeLessThanOrEqual(86_400_000);
  });

  it('does not combine different member attribute majorities into one replacement decision', async () => {
    const work = await workspace();
    await initialOfficial(work);
    const actors = [
      work.owner,
      work.member,
      await join(work, 'initial'),
      await join(work, 'initial'),
      await join(work, 'initial'),
    ];
    const proposed = await proposal(work);
    const roundId = await open(work, proposed);
    const snapshot = await state(work);
    const c0 = option(snapshot, proposed, roundId, 'COLOR');
    const c1 = option(snapshot, proposed, roundId, 'COLOR', 1);
    const g0 = option(snapshot, proposed, roundId, 'GARMENT');
    const g1 = option(snapshot, proposed, roundId, 'GARMENT', 1);
    for (let index = 0; index < actors.length; index++)
      await vote(work, roundId, actors[index]!, {
        COLOR: index < 3 ? c0 : c1,
        GARMENT: index === 0 || index > 2 ? g0 : g1,
      });
    await expireReplacementRound(work, roundId);
    const view = await execute(work, 'LIST');
    expect(view.proposals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: proposed,
          can_confirm: false,
          cannot_confirm_reason: 'REPLACEMENT_MAJORITY_REQUIRED',
          replacement_vote: expect.objectContaining({
            required_votes: 3,
            support_count: 2,
            has_majority: false,
          }),
        }),
      ]),
    );
    const before = await state(work);
    await expect(
      execute(work, 'DECIDE', {
        proposal_id: proposed,
        selections: { COLOR: c0, GARMENT: g0 },
        expected_scope_version: 1,
      }),
    ).rejects.toMatchObject({ details: { reason: 'REPLACEMENT_MAJORITY_REQUIRED' } });
    expect((await state(work)).decisions).toEqual(before.decisions);
  });

  it('retains the current decision when the majority chooses the unchanged official rule', async () => {
    const work = await workspace();
    await initialOfficial(work);
    const proposed = await proposal(work, ['COLOR']);
    const roundId = await open(work, proposed);
    const selected = option(await state(work), proposed, roundId, 'COLOR', 1);
    for (const actor of [work.owner, work.member])
      await vote(work, roundId, actor, { COLOR: selected });
    await expireReplacementRound(work, roundId);
    const before = await state(work);
    expect((await execute(work, 'LIST')).proposals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: proposed,
          can_confirm: false,
          cannot_confirm_reason: 'DRESSCODE_UNCHANGED',
        }),
      ]),
    );
    await expect(
      execute(work, 'DECIDE', {
        proposal_id: proposed,
        selections: { COLOR: selected },
        expected_scope_version: 1,
      }),
    ).rejects.toMatchObject({ details: { reason: 'DRESSCODE_UNCHANGED' } });
    expect((await state(work)).decisions).toEqual(before.decisions);
  });

  it('freezes replacement membership at the deadline, counting earlier joiners and excluding earlier leavers', async () => {
    const work = await workspace();
    await initialOfficial(work);
    const third = await join(work, 'initial');
    const departed = await join(work, 'initial');
    const proposed = await proposal(work, ['COLOR']);
    const roundId = await open(work, proposed);
    const selected = option(await state(work), proposed, roundId, 'COLOR');
    await vote(work, roundId, work.owner, { COLOR: selected });
    await vote(work, roundId, third, { COLOR: selected });
    await leave(work, departed);
    await expireReplacementRound(work, roundId);
    await join(work);
    const view = await execute(work, 'LIST');
    expect(view.proposals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: proposed,
          can_confirm: true,
          replacement_vote: expect.objectContaining({
            eligible_voter_count: 3,
            required_votes: 2,
            support_count: 2,
            deadline_reached: true,
          }),
        }),
      ]),
    );
    await execute(work, 'DECIDE', {
      proposal_id: proposed,
      selections: { COLOR: selected },
      expected_scope_version: 1,
    });
  });

  it.each(['DIRECT', 'POLL'] as const)(
    'cancels a confirmed %s activity dresscode atomically, restores the shared rule and replays its receipt',
    async (origin) => {
      const work = await workspace();
      const shared = await initialOfficial(work);
      const own = await proposal(
        work,
        ['GARMENT'],
        { GARMENT: [aoDai, groupShirt] },
        { scope_type: 'ACTIVITY', target_id: work.activityId },
      );
      const selections =
        origin === 'POLL'
          ? await unanimousSelections(work, own)
          : { GARMENT: option(await state(work), own, null, 'GARMENT') };
      const confirmed = await execute(work, 'DECIDE', {
        proposal_id: own,
        direct: origin === 'DIRECT',
        selections,
        expected_scope_version: 0,
      });
      const before = await storedSnapshot(work);
      await expect(execute(work, 'DELETE_PROPOSAL', { proposal_id: own })).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
        details: { reason: 'PROPOSAL_NOT_CANCELLED' },
      });
      if (origin === 'POLL')
        await expect(
          execute(work, 'CANCEL_POLL', {
            poll_id: before.state.rounds.find((round) => round.proposal_id === own)!.id,
          }),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(await storedSnapshot(work)).toEqual(before);
      await pool.query("UPDATE trips SET plan_edit_policy='OWNER_ONLY' WHERE id=$1", [work.tripId]);
      await expect(
        execute(work, 'CANCEL_PROPOSAL', { proposal_id: own }, work.member),
      ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
      await pool.query("UPDATE trips SET plan_edit_policy='ALL_MEMBERS' WHERE id=$1", [
        work.tripId,
      ]);
      const request = await input(work, 'CANCEL_PROPOSAL', { proposal_id: own }, work.member);
      await expect(
        service.execute({
          ...request,
          operationId: randomUUID(),
          payload: { ...request.payload, expected_plan_version: before.versions.plan_version - 1 },
        }),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      rejectNextOutbox = true;
      await expect(service.execute(request)).rejects.toThrow('ISOLATED_TEST_OUTBOX_FAILURE');
      expect(await storedSnapshot(work)).toEqual(before);
      const result = await service.execute(request);
      expect(result).toMatchObject({
        proposal_id: own,
        cancelled: true,
        plan_version: before.versions.plan_version + 1,
        export_revision: before.versions.export_revision + 1,
      });
      const after = await storedSnapshot(work);
      const deleted = after.state.proposals.find((item) => item.id === own)!;
      expect(deleted).toMatchObject({
        status: 'CANCELLED',
        version: before.state.proposals.find((item) => item.id === own)!.version + 1,
      });
      const ended = after.state.decisions.find((item) => item.id === confirmed.id)!;
      expect(ended.active).toBe(false);
      expect(ended.ended_at).not.toBeNull();
      expect(ended.attributes).toEqual(
        before.state.decisions.find((item) => item.id === confirmed.id)!.attributes,
      );
      expect(after.state.options).toEqual(before.state.options);
      expect(after.state.votes).toEqual(before.state.votes);
      expect(after.state.decisions.find((item) => item.id === shared.decisionId)!.active).toBe(
        true,
      );
      const view = await execute(work, 'LIST');
      expect(view.proposals).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: own, status: 'CANCELLED' })]),
      );
      expect(
        (view.effective_by_activity as Record<string, unknown>)[work.activityId],
      ).toMatchObject({
        garment: { mode: 'FREE', source: { decision_id: shared.decisionId } },
      });
      const event = (
        await pool.query<{ payload: Record<string, unknown> }>(
          'SELECT payload FROM outbox_events WHERE operation_id=$1',
          [request.operationId],
        )
      ).rows[0]!;
      expect(event.payload).toMatchObject({
        changed_entities: [{ type: 'DRESS_CODE', id: confirmed.id, action: 'DELETE' }],
        tombstones: [
          {
            type: 'DRESS_CODE',
            id: confirmed.id,
            source_version: before.versions.plan_version + 1,
          },
        ],
      });
      expect(await service.execute(request)).toEqual(result);
      expect(await storedSnapshot(work)).toEqual(after);
      await expect(execute(work, 'CANCEL_PROPOSAL', { proposal_id: own })).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
      });
      expect(await storedSnapshot(work)).toEqual(after);
      const removed = await execute(work, 'DELETE_PROPOSAL', { proposal_id: own });
      expect(removed).toMatchObject({
        deleted: true,
        plan_version: after.versions.plan_version + 1,
        export_revision: after.versions.export_revision,
      });
      expect((await execute(work, 'LIST')).proposals).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ id: own })]),
      );
    },
    30_000,
  );

  it('removes a cancelled poll from listings with permission, version and receipt guards while retaining its history', async () => {
    const work = await workspace();
    const official = await initialOfficial(work);
    const proposed = await proposal(work, ['COLOR']);
    const roundId = await open(work, proposed);
    const selected = option(await state(work), proposed, roundId, 'COLOR');
    await vote(work, roundId, work.member, { COLOR: selected });
    await execute(work, 'CANCEL_PROPOSAL', { proposal_id: proposed });
    const before = await storedSnapshot(work);
    expect((await execute(work, 'LIST')).proposals).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: proposed, status: 'CANCELLED' })]),
    );
    await pool.query("UPDATE trips SET plan_edit_policy='OWNER_ONLY' WHERE id=$1", [work.tripId]);
    await expect(
      execute(work, 'DELETE_PROPOSAL', { proposal_id: proposed }, work.member),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await pool.query("UPDATE trips SET plan_edit_policy='ALL_MEMBERS' WHERE id=$1", [work.tripId]);
    const request = await input(work, 'DELETE_PROPOSAL', { proposal_id: proposed }, work.member);
    await expect(
      service.execute({
        ...request,
        operationId: randomUUID(),
        payload: { ...request.payload, expected_plan_version: before.versions.plan_version - 1 },
      }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const other = await workspace();
    await expect(
      execute(other, 'DELETE_PROPOSAL', { proposal_id: proposed }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    rejectNextOutbox = true;
    await expect(service.execute(request)).rejects.toThrow('ISOLATED_TEST_OUTBOX_FAILURE');
    expect(await storedSnapshot(work)).toEqual(before);

    const result = await service.execute(request);
    expect(result).toMatchObject({
      proposal_id: proposed,
      deleted: true,
      plan_version: before.versions.plan_version + 1,
      export_revision: before.versions.export_revision,
    });
    const after = await storedSnapshot(work);
    expect(after.state.proposals).toHaveLength(before.state.proposals.length);
    expect(after.state.proposals.find((item) => item.id === proposed)).toMatchObject({
      status: 'CANCELLED',
      deleted_at: expect.any(Date),
      deleted_by: work.member.userId,
      version: before.state.proposals.find((item) => item.id === proposed)!.version + 1,
    });
    expect(after.state.rounds).toEqual(before.state.rounds);
    expect(after.state.options).toEqual(before.state.options);
    expect(after.state.votes).toEqual(before.state.votes);
    expect(after.state.decisions).toEqual(before.state.decisions);
    const view = await execute(work, 'LIST');
    expect(view.proposals).toHaveLength(1);
    expect(view.proposals).toEqual([
      expect.objectContaining({ id: official.proposalId, status: 'CONFIRMED' }),
    ]);
    expect((view.proposals as Record<string, unknown>[])[0]).not.toHaveProperty('deleted_at');
    expect((view.proposals as Record<string, unknown>[])[0]).not.toHaveProperty('deleted_by');
    expect((view.effective_by_activity as Record<string, unknown>)[work.activityId]).toMatchObject({
      garment: { source: { decision_id: official.decisionId } },
    });
    const event = (
      await pool.query<{ payload: Record<string, unknown> }>(
        'SELECT payload FROM outbox_events WHERE operation_id=$1',
        [request.operationId],
      )
    ).rows[0]!;
    expect(event.payload).toMatchObject({
      changed_entities: [{ type: 'DRESS_CODE', id: proposed, action: 'DELETE' }],
      tombstones: [
        {
          type: 'DRESS_CODE',
          id: proposed,
          source_version: before.versions.plan_version + 1,
        },
      ],
    });
    expect(await service.execute(request)).toEqual(result);
    expect(await storedSnapshot(work)).toEqual(after);
    await expect(execute(work, 'DELETE_PROPOSAL', { proposal_id: proposed })).rejects.toMatchObject(
      { code: 'RESOURCE_NOT_FOUND' },
    );
    await expect(
      execute(work, 'OPEN_POLL', {
        proposal_id: proposed,
        closes_at: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    await expect(vote(work, roundId, work.owner, { COLOR: selected })).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
  }, 30_000);

  it('cancels an open poll while keeping its options, votes and existing official decision', async () => {
    const work = await workspace();
    const official = await initialOfficial(work);
    const proposed = await proposal(work, ['COLOR']);
    const roundId = await open(work, proposed);
    const pending = await state(work);
    await vote(work, roundId, work.member, {
      COLOR: option(pending, proposed, roundId, 'COLOR'),
    });
    const before = await storedSnapshot(work);
    await expect(
      execute(work, 'DELETE_PROPOSAL', { proposal_id: proposed }, work.member),
    ).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'PROPOSAL_NOT_CANCELLED' },
    });
    expect(await storedSnapshot(work)).toEqual(before);
    const result = await execute(work, 'CANCEL_PROPOSAL', { proposal_id: proposed }, work.member);
    const after = await state(work);
    expect(result).toMatchObject({
      proposal_id: proposed,
      cancelled: true,
      plan_version: before.versions.plan_version + 1,
      export_revision: before.versions.export_revision,
    });
    expect(after.proposals.find((item) => item.id === proposed)!.status).toBe('CANCELLED');
    expect(after.rounds.find((item) => item.id === roundId)).toMatchObject({
      status: 'CANCELLED',
      version: before.state.rounds.find((item) => item.id === roundId)!.version + 1,
    });
    expect(after.options).toEqual(before.state.options);
    expect(after.votes).toEqual(before.state.votes);
    expect(after.decisions).toEqual(before.state.decisions);
    expect(after.decisions.find((item) => item.id === official.decisionId)!.active).toBe(true);
    await expect(
      vote(work, roundId, work.owner, { COLOR: option(after, proposed, roundId, 'COLOR') }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  }, 30_000);

  it.each(['DRAFT', 'CLOSED'] as const)(
    'requires cancellation before deleting a %s Dresscode',
    async (status) => {
      const work = await workspace();
      const proposed = await proposal(work, ['COLOR']);
      if (status === 'CLOSED') {
        await unanimousSelections(work, proposed);
        const round = (await state(work)).rounds.find((entry) => entry.proposal_id === proposed)!;
        await execute(work, 'CLOSE_POLL', { poll_id: round.id });
      }
      const before = await storedSnapshot(work);
      expect(before.state.proposals.find((entry) => entry.id === proposed)!.status).toBe(status);
      await expect(
        execute(work, 'DELETE_PROPOSAL', { proposal_id: proposed }),
      ).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
        details: { reason: 'PROPOSAL_NOT_CANCELLED' },
      });
      expect(await storedSnapshot(work)).toEqual(before);
      await execute(work, 'CANCEL_PROPOSAL', { proposal_id: proposed });
      expect((await execute(work, 'LIST')).proposals).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: proposed, status: 'CANCELLED' })]),
      );
      await execute(work, 'DELETE_PROPOSAL', { proposal_id: proposed });
      expect((await execute(work, 'LIST')).proposals).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ id: proposed })]),
      );
    },
  );

  it('resolves saved Hue and Geoapify places through the outfit library', async () => {
    const work = await workspace();
    const locationId = randomUUID();
    await pool.query(
      `INSERT INTO selected_locations(id,trip_id,provider,provider_place_id,name,metadata,created_by_user_id)
       VALUES($1,$2,'WOLFARI','ov-386b0ff9-3b48-46fd-83f7-9fd71832901d','Đại Nội Huế',
         '{"categories":["historic"]}'::jsonb,$3)`,
      [locationId, work.tripId, work.owner.userId],
    );
    await pool.query(
      "UPDATE activities SET selected_location_id=$1,activity_type='SIGHTSEEING' WHERE id=$2",
      [locationId, work.activityId],
    );
    const preview = async () => {
      const result = await execute(
        work,
        'OUTFIT_LIBRARY',
        { scope_type: 'ACTIVITY', target_id: work.activityId },
        work.member,
      );
      expect(result.reason).toBe('READY');
      return (result.top_scored_outfits as { id: string }[]).map((item) => item.id);
    };
    const hue = await preview();
    expect(hue).toHaveLength(3);
    expect(hue).toEqual(expect.arrayContaining(['ao_nhat_binh', 'ao_tac_tay_thung']));
    expect(hue).not.toContain('ao_ngu_than');
    expect(hue).not.toContain('ao_dai');
    await pool.query(
      `UPDATE selected_locations SET provider='GEOAPIFY',provider_place_id='external-museum',name='Museum', metadata='{"categories":["entertainment","entertainment.museum"]}'::jsonb WHERE id=$1`,
      [locationId],
    );
    const external = await preview();
    expect(external).toHaveLength(3);
    await pool.query(
      `UPDATE selected_locations SET provider='WOLFARI',provider_place_id='dn-bao-tang-cham',metadata='{"categories":["museum"]}'::jsonb WHERE id=$1`,
      [locationId],
    );
    expect(await preview()).toEqual(external);
  });

  it('reads contextual outfits from exact scopes/subsets and manual sessions without a receipt or Trip mutation', async () => {
    const work = await workspace();
    const locationId = randomUUID();
    const cultureActivityId = randomUUID();
    await pool.query(
      `INSERT INTO selected_locations(id,trip_id,provider,provider_place_id,name,metadata,created_by_user_id)
       VALUES($1,$2,'WOLFARI','dn-pho-co-hoi-an','Stored verified place',
         '{"category":"old_quarter"}'::jsonb,$3)`,
      [locationId, work.tripId, work.owner.userId],
    );
    await pool.query('UPDATE activities SET selected_location_id=$1 WHERE id=$2', [
      locationId,
      work.activityId,
    ]);
    await pool.query(
      `INSERT INTO activities(id,trip_id,title,activity_type,selected_location_id,starts_at,ends_at,
        position,created_by_user_id)
       SELECT $1,trip_id,'Stored culture occurrence','CULTURE',$2,starts_at,ends_at,1,created_by_user_id
       FROM activities WHERE id=$3`,
      [cultureActivityId, locationId, work.activityId],
    );
    await execute(work, 'SET_SESSION', { activity_id: work.activityId, session: 'EVENING' });
    const before = await storedSnapshot(work);
    const planDate = before.state.activities[0]!.plan_date;
    const today = new Date().toISOString().slice(0, 10);
    const research = CONCEPT_RANKING_DATA.trend_research;
    const hasTrendBoost = today >= research.published_on && today <= research.valid_through;
    const expected = ['casual_nang_dong', hasTrendBoost ? 'retro_70s' : 'denim_on_denim'];
    for (const [scope, matchingIds] of [
      [{}, [work.activityId, cultureActivityId]],
      [
        { scope_type: 'TRIP', selection_mode: 'SELECTED', activity_ids: [work.activityId] },
        [work.activityId],
      ],
      [{ scope_type: 'DAY', plan_date: planDate }, [work.activityId, cultureActivityId]],
      [{ scope_type: 'SESSION', plan_date: planDate, session: 'EVENING' }, [work.activityId]],
      [{ scope_type: 'ACTIVITY', target_id: cultureActivityId }, [cultureActivityId]],
    ] as [Record<string, unknown>, string[]][]) {
      const result = await execute(work, 'OUTFIT_LIBRARY', scope, work.member);
      expect((result.outfits as { id: string }[]).map((item) => item.id)).toEqual(expected);
      expect(result.discovery_outfits).toEqual([
        expect.objectContaining({ id: 'ao_dai', kind: 'special' }),
      ]);
      const suggestions = [
        ...(result.outfits as { matched_activity_ids: string[] }[]),
        ...(result.discovery_outfits as { matched_activity_ids: string[] }[]),
      ];
      expect(suggestions).toHaveLength(3);
      for (const item of suggestions)
        expect([...item.matched_activity_ids].sort()).toEqual([...matchingIds].sort());
      expect(result.catalog).toHaveLength(62);
      expect(result).toMatchObject({
        schema_version: 2,
        plan_version: before.versions.plan_version,
      });
      expect(await storedSnapshot(work)).toEqual(before);
    }
    await expect(
      execute(work, 'OUTFIT_LIBRARY', {
        scope_type: 'TRIP',
        selection_mode: 'SELECTED',
        activity_ids: [randomUUID()],
      }),
    ).rejects.toMatchObject({ details: { reason: 'ACTIVITY_OUTSIDE_SCOPE' } });
    await expect(
      execute(work, 'OUTFIT_LIBRARY', {
        scope_type: 'TRIP',
        expected_plan_version: before.versions.plan_version + 1,
      }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(
      execute(work, 'OUTFIT_LIBRARY', {}, { userId: randomUUID(), memberId: randomUUID() }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    expect(await storedSnapshot(work)).toEqual(before);
  });

  it('stores complete outfit choices, adds them atomically, rejects cross-pair votes and confirms one tied combination', async () => {
    const work = await workspace();
    const pairs = [randomUUID(), randomUUID()];
    const pairedQuestions = questions(['COLOR', 'GARMENT'], { COLOR: [white, white] }).map((q) => ({
      ...q,
      options: q.options.map((o, index) => ({
        ...o,
        label: q.attribute === 'COLOR' ? 'Trắng' : o.label,
        combination_id: pairs[index],
      })),
    }));
    const created = await execute(work, 'CREATE_PROPOSAL', {
      scope_type: 'TRIP',
      title: 'Complete combinations',
      required_attributes: ['COLOR', 'GARMENT'],
      questions: pairedQuestions,
    });
    const proposalId = String(created.proposal_id);
    await expect(open(work, proposalId, ['COLOR'])).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    const roundId = await open(work, proposalId);
    const append = await input(
      work,
      'ADD_COMBINATION',
      {
        proposal_id: proposalId,
        color: { label: 'Tự do', value: free },
        garment: { label: 'Tự do', value: free },
      },
      work.member,
    );
    const added = await service.execute(append);
    const afterAdd = await storedSnapshot(work);
    expect(await service.execute(append)).toEqual(added);
    expect(await storedSnapshot(work)).toEqual(afterAdd);
    const snapshot = await state(work);
    expect(snapshot.options.filter((o) => o.combination_id === added.combination_id)).toHaveLength(
      2,
    );
    const listing = await execute(work, 'LIST');
    const listed = (
      listing.proposals as {
        questions: { options: { combination_id: string | null }[] }[];
        rounds: { questions: { options: { combination_id: string | null }[] }[] }[];
      }[]
    )[0]!;
    expect(listed.questions[0]!.options.map((o) => o.combination_id)).toEqual([
      ...pairs,
      added.combination_id,
    ]);
    expect(listed.rounds[0]!.questions[0]!.options.map((o) => o.combination_id)).toEqual([
      ...pairs,
      added.combination_id,
    ]);
    await expect(
      execute(
        work,
        'ADD_OPTION',
        { proposal_id: proposalId, attribute: 'COLOR', label: 'Blue', value: blue },
        work.member,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      vote(work, roundId, work.owner, {
        COLOR: option(snapshot, proposalId, roundId, 'COLOR', 0),
        GARMENT: option(snapshot, proposalId, roundId, 'GARMENT', 1),
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await storedSnapshot(work)).toEqual(afterAdd);
    await vote(work, roundId, work.owner, {
      COLOR: option(snapshot, proposalId, roundId, 'COLOR', 0),
      GARMENT: option(snapshot, proposalId, roundId, 'GARMENT', 0),
    });
    const beforeLatePair = await state(work);
    const appendAfterVote = await input(
      work,
      'ADD_COMBINATION',
      {
        proposal_id: proposalId,
        color: { label: 'Blue', value: blue },
        garment: { label: 'Linen', value: linenShirt },
      },
      work.member,
    );
    const latePair = await service.execute(appendAfterVote);
    const afterLatePair = await storedSnapshot(work);
    expect(await service.execute(appendAfterVote)).toEqual(latePair);
    expect(await storedSnapshot(work)).toEqual(afterLatePair);
    expect(afterLatePair.state.votes).toEqual(beforeLatePair.votes);
    expect(afterLatePair.state.rounds).toEqual(beforeLatePair.rounds);
    expect(
      afterLatePair.state.options.filter((item) =>
        beforeLatePair.options.some((original) => original.id === item.id),
      ),
    ).toEqual(beforeLatePair.options);
    expect(
      afterLatePair.state.options.filter((item) => item.combination_id === latePair.combination_id),
    ).toHaveLength(2);
    await vote(work, roundId, work.member, {
      COLOR: option(snapshot, proposalId, roundId, 'COLOR', 1),
      GARMENT: option(snapshot, proposalId, roundId, 'GARMENT', 1),
    });
    const beforeConfirm = await storedSnapshot(work);
    await expect(
      execute(work, 'DECIDE', {
        proposal_id: proposalId,
        selections: {
          COLOR: option(snapshot, proposalId, roundId, 'COLOR', 0),
          GARMENT: option(snapshot, proposalId, roundId, 'GARMENT', 1),
        },
        expected_scope_version: 0,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await storedSnapshot(work)).toEqual(beforeConfirm);
    await execute(work, 'DECIDE', {
      proposal_id: proposalId,
      selections: {
        COLOR: option(snapshot, proposalId, roundId, 'COLOR', 1),
        GARMENT: option(snapshot, proposalId, roundId, 'GARMENT', 1),
      },
      expected_scope_version: 0,
    });
    const result = await state(work);
    expect(result.decisions[0]!.attributes.COLOR!.rule).toEqual(white);
    expect(result.decisions[0]!.attributes.GARMENT!.rule).toEqual(groupShirt);
    expect(result.rounds[0]!.results.COLOR!.total_votes).toBe(2);
    expect(result.rounds[0]!.results.GARMENT!.total_votes).toBe(2);
    expect(result.rounds[0]!.results.COLOR!.tied).toBe(true);
  });

  it('rejects incomplete combinations and database partial or mixed-pair ballots without leaving a vote lock', async () => {
    const work = await workspace();
    const pairs = [randomUUID(), randomUUID()];
    const paired = questions(['COLOR', 'GARMENT'], { GARMENT: [aoDai, aoDai] }).map((q) => ({
      ...q,
      options: q.options.map((o, index) => ({ ...o, combination_id: pairs[index] })),
    }));
    const before = await storedSnapshot(work);
    await expect(
      execute(work, 'CREATE_PROPOSAL', {
        scope_type: 'TRIP',
        title: 'Incomplete',
        required_attributes: ['COLOR', 'GARMENT'],
        questions: [paired[0], { ...paired[1], options: paired[1]!.options.slice(0, 1) }],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await storedSnapshot(work)).toEqual(before);
    const created = await execute(work, 'CREATE_PROPOSAL', {
      scope_type: 'TRIP',
      title: 'DB paired guards',
      required_attributes: ['COLOR', 'GARMENT'],
      questions: paired,
    });
    const proposalId = String(created.proposal_id);
    const roundId = await open(work, proposalId);
    const snapshot = await state(work);
    const beforeVote = await storedSnapshot(work);
    for (const positions of [[0], [0, 1]]) {
      await expect(
        transaction(async (client) => {
          for (const [index, position] of positions.entries()) {
            const attribute = index === 0 ? 'COLOR' : 'GARMENT';
            await client.query(
              `INSERT INTO dresscode_v11_votes(poll_id,trip_id,proposal_id,attribute,member_id,option_id) VALUES($1,$2,$3,$4,$5,$6)`,
              [
                roundId,
                work.tripId,
                proposalId,
                attribute,
                work.owner.memberId,
                option(snapshot, proposalId, roundId, attribute, position),
              ],
            );
          }
        }),
      ).rejects.toMatchObject({ code: '23514' });
      expect(await storedSnapshot(work)).toEqual(beforeVote);
    }
    await expect(
      transaction(async (client) => {
        await client.query(
          `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,label,value,position,created_by,combination_id)
        VALUES($1,$2,$3,'COLOR','One half',$4::jsonb,2,$5,$6)`,
          [work.tripId, proposalId, roundId, JSON.stringify(free), work.owner.userId, randomUUID()],
        );
      }),
    ).rejects.toMatchObject({ code: '23514' });
    expect(await storedSnapshot(work)).toEqual(beforeVote);
  });

  it('keeps semantic duplicate and ten-combination limits atomic and requires editor permission on paired drafts', async () => {
    const work = await workspace();
    const pairIds = [randomUUID(), randomUUID()];
    const paired = questions(['COLOR', 'GARMENT']).map((q) => ({
      ...q,
      options: q.options.map((o, index) => ({ ...o, combination_id: pairIds[index] })),
    }));
    const create = await execute(work, 'CREATE_PROPOSAL', {
      scope_type: 'TRIP',
      title: 'Pair limits',
      required_attributes: ['COLOR', 'GARMENT'],
      questions: paired,
    });
    const proposalId = String(create.proposal_id);
    const before = await storedSnapshot(work);
    await expect(
      execute(work, 'ADD_COMBINATION', {
        proposal_id: proposalId,
        color: { label: 'Different blue label', value: blue },
        garment: {
          label: 'Different label',
          value: { mode: 'REQUIRED', name: '  ÁO DÀI  ', accepted_variants: [] },
        },
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { reason: 'DUPLICATE_COMBINATION' },
    });
    expect(await storedSnapshot(work)).toEqual(before);
    await pool.query("UPDATE trips SET plan_edit_policy='OWNER_ONLY' WHERE id=$1", [work.tripId]);
    await expect(
      execute(
        work,
        'ADD_COMBINATION',
        {
          proposal_id: proposalId,
          color: { label: 'Free color', value: free },
          garment: { label: 'Free style', value: free },
        },
        work.member,
      ),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    for (let n = 2; n < 10; n++)
      await execute(work, 'ADD_COMBINATION', {
        proposal_id: proposalId,
        color: {
          label: `Color ${n}`,
          value: {
            mode: 'FIXED',
            primary_color: { name_vi: `Color ${n}`, hex: `#0000${String(n).padStart(2, '0')}` },
          },
        },
        garment: { label: 'Same style', value: { mode: 'REQUIRED', name: 'Shared shirt' } },
      });
    const atLimit = await storedSnapshot(work);
    expect(atLimit.state.options.filter((o) => o.attribute === 'COLOR')).toHaveLength(10);
    await expect(
      execute(work, 'ADD_COMBINATION', {
        proposal_id: proposalId,
        color: { label: 'Free color', value: free },
        garment: { label: 'Free style', value: free },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await storedSnapshot(work)).toEqual(atLimit);
  });

  it('pairs an unchanged saved catalog concept without treating the new pairing metadata as a catalog edit', async () => {
    const work = await workspace();
    const catalog = {
      label: 'Áo dài',
      value: { mode: 'REQUIRED', name: 'Áo dài' },
      outfit_id: 'ao-dai',
      media_ids: [],
    };
    const created = await execute(work, 'CREATE_PROPOSAL', {
      scope_type: 'TRIP',
      title: 'Saved catalog draft',
      required_attributes: ['GARMENT'],
      questions: [{ attribute: 'GARMENT', options: [catalog] }],
    });
    const proposalId = String(created.proposal_id);
    const snapshot = await state(work);
    const combinationId = randomUUID();
    await execute(work, 'UPDATE_PROPOSAL', {
      proposal_id: proposalId,
      expected_version: 1,
      scope_type: 'TRIP',
      title: 'Saved catalog draft',
      required_attributes: ['COLOR', 'GARMENT'],
      questions: [
        {
          attribute: 'COLOR',
          options: [{ label: 'Tự do', value: free, combination_id: combinationId }],
        },
        {
          attribute: 'GARMENT',
          options: [
            {
              ...catalog,
              id: option(snapshot, proposalId, null, 'GARMENT'),
              combination_id: combinationId,
            },
          ],
        },
      ],
    });
    const after = await state(work);
    expect(after.options.filter((o) => o.combination_id === combinationId)).toHaveLength(2);
    expect(after.options.find((o) => o.attribute === 'GARMENT')).toMatchObject({
      outfit_id: 'ao-dai',
      value: { mode: 'REQUIRED', name: 'Áo dài' },
    });
  });

  it('reports missing context and previews confirmed facts without saving Plan or creating receipts', async () => {
    const work = await workspace();
    const before = await storedSnapshot(work);
    const manual = await execute(work, 'OUTFIT_LIBRARY');
    expect(manual).toMatchObject({
      outfits: [],
      reason: 'NEED_CONTEXT',
      missing_context: [
        {
          activity_id: work.activityId,
          fields: ['place_type_tags'],
        },
      ],
    });
    expect(manual.catalog).toHaveLength(62);
    const preview = await execute(
      work,
      'OUTFIT_LIBRARY',
      {
        per_visit_contexts: [
          {
            activity_id: work.activityId,
            place_type_tags: ['old_town'],
          },
        ],
      },
      work.member,
    );
    expect(preview.reason).toBe('READY');
    // The category fallback omits photo/theme-only Preppy for an ordinary saved visit.
    expect(new Set((preview.outfits as { id: string }[]).map((item) => item.id))).toEqual(
      new Set(['casual_nang_dong', 'retro_70s', 'denim_on_denim']),
    );
    expect(await storedSnapshot(work)).toEqual(before);
    expect((await execute(work, 'OUTFIT_LIBRARY')).reason).toBe('NEED_CONTEXT');
    for (const context of [
      { activity_id: randomUUID(), place_type_tags: ['old_town'] },
      { activity_id: work.activityId, walking_level: 1 },
      { activity_id: work.activityId, planned_duration_hours: 1 },
      { activity_id: work.activityId, venue_rules_status: 'OK' },
    ])
      await expect(
        execute(work, 'OUTFIT_LIBRARY', { per_visit_contexts: [context] }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await storedSnapshot(work)).toEqual(before);
    await pool.query('DELETE FROM activities WHERE id=$1', [work.activityId]);
    const empty = await execute(work, 'OUTFIT_LIBRARY');
    expect(empty).toMatchObject({ outfits: [], reason: 'NEED_ACTIVITIES' });
    expect(empty.catalog).toHaveLength(62);
  });

  it('persists a new concept identity and keeps its link-only image through a complete poll', async () => {
    const work = await workspace();
    const created = await execute(work, 'CREATE_PROPOSAL', {
      scope_type: 'ACTIVITY',
      target_id: work.activityId,
      title: 'Concept v4',
      required_attributes: ['GARMENT'],
      questions: [
        {
          attribute: 'GARMENT',
          options: [
            {
              label: 'Áo ngũ thân Huế',
              value: { mode: 'REQUIRED', name: 'Áo ngũ thân Huế' },
              outfit_id: 'ngu_than_hue',
              media_ids: [],
            },
            { label: 'Trang phục tự do', value: { mode: 'FREE' } },
          ],
        },
      ],
    });
    const proposed = String(created.proposal_id);
    const selected = option(await state(work), proposed, null, 'GARMENT');
    const roundId = await open(work, proposed);
    for (const actor of [work.owner, work.member])
      await vote(work, roundId, actor, { GARMENT: selected });
    await execute(work, 'DECIDE', {
      proposal_id: proposed,
      selections: { GARMENT: selected },
      expected_scope_version: 0,
    });
    expect((await state(work)).options.find((entry) => entry.id === selected)).toMatchObject({
      outfit_id: 'ngu_than_hue',
      value: { name: 'Áo ngũ thân Huế' },
      reference_image: { usage_status: 'LINK_ONLY', url: null, attribution: 'ONOFF' },
    });
  });

  it('only accepts supplemental visit dates within the Trip local calendar range', async () => {
    const work = await workspace();
    await pool.query(
      `UPDATE activities SET starts_at=NULL,ends_at=NULL,scheduled_date=NULL,
       duration_minutes=NULL,duration_origin=NULL WHERE id=$1`,
      [work.activityId],
    );
    const before = await storedSnapshot(work);
    await expect(
      execute(work, 'OUTFIT_LIBRARY', {
        per_visit_contexts: [{ activity_id: work.activityId, plan_date: '2099-01-01' }],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const date = (
      await pool.query<{ plan_date: string }>(
        `SELECT (start_at AT TIME ZONE timezone)::date::text AS plan_date
         FROM trips WHERE id=$1`,
        [work.tripId],
      )
    ).rows[0]!.plan_date;
    const preview = await execute(work, 'OUTFIT_LIBRARY', {
      per_visit_contexts: [
        {
          activity_id: work.activityId,
          plan_date: date,
          place_type_tags: ['old_town'],
          planned_duration_hours: 1,
        },
      ],
    });
    expect(preview.reason).toBe('READY');
    expect(await storedSnapshot(work)).toEqual(before);
  });

  it('keeps a chosen curated reference and private media separate through publication, voting and confirmation', async () => {
    const work = await workspace();
    const privateMediaId = randomUUID();
    await pool.query(
      `INSERT INTO dresscode_v11_media_assets(id,trip_id,uploader_id,storage_key,size_bytes)
       VALUES($1,$2,$3,$4,120)`,
      [
        privateMediaId,
        work.tripId,
        work.owner.userId,
        `trips/${work.tripId}/dress-images/${privateMediaId}.jpg`,
      ],
    );
    const result = await execute(work, 'CREATE_PROPOSAL', {
      scope_type: 'TRIP',
      title: 'Catalog reference',
      required_attributes: ['GARMENT'],
      questions: [
        {
          attribute: 'GARMENT',
          options: [
            {
              label: 'Áo dài',
              value: { mode: 'REQUIRED', name: 'Áo dài' },
              outfit_id: 'ao-dai',
              media_ids: [],
            },
            { label: 'Trang phục tự do', value: { mode: 'FREE' } },
          ],
        },
      ],
    });
    const proposed = String(result.proposal_id);
    let snapshot = await state(work);
    const selected = option(snapshot, proposed, null, 'GARMENT');
    // Seed already-saved historical evidence; new catalog options cannot upload a private image.
    await pool.query('UPDATE dresscode_v11_options SET media_ids=ARRAY[$2::uuid] WHERE id=$1', [
      selected,
      privateMediaId,
    ]);
    snapshot = await state(work);
    const initial = snapshot.options.find((entry) => entry.id === selected)!;
    expect(initial).toMatchObject({
      outfit_id: 'ao-dai',
      media_ids: [privateMediaId],
      reference_image: { attribution: 'Lavender', usage_status: 'REFERENCE_ONLY' },
    });
    const roundId = await open(work, proposed);
    for (const actor of [work.owner, work.member])
      await vote(work, roundId, actor, { GARMENT: selected });
    const locked = await storedSnapshot(work);
    await expect(
      pool.query('UPDATE dresscode_v11_options SET outfit_id=NULL WHERE id=$1', [selected]),
    ).rejects.toMatchObject({ code: '23514' });
    expect(await storedSnapshot(work)).toEqual(locked);
    await execute(work, 'DECIDE', {
      proposal_id: proposed,
      selections: { GARMENT: selected },
      expected_scope_version: 0,
    });
    snapshot = await state(work);
    expect(snapshot.options.find((entry) => entry.id === selected)).toMatchObject({
      outfit_id: 'ao-dai',
      media_ids: [privateMediaId],
      reference_image: initial.reference_image,
    });
    expect(snapshot.decisions[0]!.attributes.GARMENT).toMatchObject({
      provenance: { origin: 'POLL', option_id: selected },
    });
    expect(await execute(work, 'LIST')).toMatchObject({
      proposals: [
        {
          questions: [
            {
              options: expect.arrayContaining([
                expect.objectContaining({
                  id: selected,
                  outfit_id: 'ao-dai',
                  reference_image: initial.reference_image,
                }),
              ]),
            },
          ],
        },
      ],
    });
  });

  it.each([
    ['a missing garment answer', 'missingGarment'],
    ['a missing color answer', 'missingColor'],
    ['a duplicate color answer', 'duplicateColor'],
    ['an unknown garment option', 'unknownGarment'],
    ['a color option submitted as a garment answer', 'wrongAttribute'],
  ] as const)(
    'rejects %s before writing any choice, receipt, audit or first-vote lock',
    async (_label, invalidCase) => {
      const work = await workspace();
      const proposed = await proposal(work);
      const roundId = await open(work, proposed);
      const snapshot = await state(work);
      const color = option(snapshot, proposed, roundId, 'COLOR');
      const garment = option(snapshot, proposed, roundId, 'GARMENT');
      const colorAnswer = { attribute: 'COLOR', option_id: color };
      const garmentAnswer = { attribute: 'GARMENT', option_id: garment };
      const invalidAnswers = {
        missingGarment: [colorAnswer],
        missingColor: [garmentAnswer],
        duplicateColor: [colorAnswer, colorAnswer],
        unknownGarment: [colorAnswer, { attribute: 'GARMENT', option_id: randomUUID() }],
        wrongAttribute: [colorAnswer, { attribute: 'GARMENT', option_id: color }],
      };
      const before = await storedSnapshot(work);
      await expect(
        execute(
          work,
          'VOTE',
          { poll_id: roundId, answers: invalidAnswers[invalidCase] },
          work.member,
        ),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(await storedSnapshot(work)).toEqual(before);
    },
  );

  it('records and revises a complete joint ballot without rewriting the first-vote lock', async () => {
    const work = await workspace();
    const proposed = await proposal(work);
    const roundId = await open(work, proposed);
    const snapshot = await state(work);
    const color = option(snapshot, proposed, roundId, 'COLOR');
    const garment = option(snapshot, proposed, roundId, 'GARMENT');
    const before = await storedSnapshot(work);
    await vote(work, roundId, work.member, { COLOR: color, GARMENT: garment });
    const after = await storedSnapshot(work);
    expect(after.state.votes).toHaveLength(2);
    expect(after.state.rounds[0]!.first_vote_at).not.toBeNull();
    expect(after.effects.operations).toBe(before.effects.operations + 1);
    expect(after.effects.audits).toBe(before.effects.audits + 1);
    await expect(vote(work, roundId, work.member, { COLOR: color })).rejects.toMatchObject({
      details: { reason: 'ALL_ROUND_ANSWERS_REQUIRED' },
    });
    expect(await storedSnapshot(work)).toEqual(after);
    await vote(work, roundId, work.member, {
      COLOR: option(snapshot, proposed, roundId, 'COLOR', 1),
      GARMENT: option(snapshot, proposed, roundId, 'GARMENT', 1),
    });
    const revised = await state(work);
    expect(revised.votes).toHaveLength(2);
    expect(revised.votes.find((entry) => entry.attribute === 'COLOR')!.option_id).toBe(
      option(snapshot, proposed, roundId, 'COLOR', 1),
    );
    expect(revised.rounds[0]!.first_vote_at).toEqual(after.state.rounds[0]!.first_vote_at);
  });

  it('replays an old partial-vote receipt and completes its historic partial ballot without rewriting the lock', async () => {
    const work = await workspace();
    const proposed = await proposal(work);
    const roundId = await open(work, proposed);
    const snapshot = await state(work);
    const color = option(snapshot, proposed, roundId, 'COLOR');
    const garment = option(snapshot, proposed, roundId, 'GARMENT');
    await historicalVote(work, roundId, work.member, { COLOR: color });
    const request = await input(
      work,
      'VOTE',
      {
        poll_id: roundId,
        answers: [{ attribute: 'COLOR', option_id: color }],
      },
      work.member,
    );
    const revision = await versions(work);
    const outcome = {
      poll_id: roundId,
      proposal_id: proposed,
      schema_version: 2,
      trip_id: work.tripId,
      ...revision,
    };
    const operationType = 'DRESSCODE_V11_VOTE';
    await insertReceipt(pool as unknown as QueryClient, {
      operationId: request.operationId!,
      tripId: work.tripId,
      operationType,
      actorUserId: work.member.userId,
      requestHash: digest({
        operationType,
        actor: work.member.userId,
        tripId: work.tripId,
        payload: request.payload,
      }),
      contextRevision: revision.plan_version,
      outcome,
      commandPayload: request.payload,
    });
    const before = await storedSnapshot(work);
    expect(await service.execute(request)).toEqual(outcome);
    expect(await storedSnapshot(work)).toEqual(before);
    await expect(service.execute({ ...request, operationId: randomUUID() })).rejects.toMatchObject({
      details: { reason: 'ALL_ROUND_ANSWERS_REQUIRED' },
    });
    expect(await storedSnapshot(work)).toEqual(before);
    await waitForRoundClock(pool, roundId);
    const listed = await execute(work, 'LIST', {}, work.member);
    expect(listed).toMatchObject({
      proposals: [{ id: proposed, rounds: [{ id: roundId, my_answers: { COLOR: color } }] }],
    });
    await vote(work, roundId, work.member, { COLOR: color, GARMENT: garment });
    const current = await state(work);
    expect(current.votes).toHaveLength(2);
    expect(current.rounds[0]!.first_vote_at).toEqual(before.state.rounds[0]!.first_vote_at);
  });

  it.each(['COLOR', 'GARMENT'] as const)(
    'confirms a FREE %s winner as POLL, stops inheritance and requires a revote to replace it',
    async (attribute) => {
      const work = await workspace();
      const parent = await proposal(work, [attribute]);
      let snapshot = await state(work);
      await execute(work, 'DECIDE', {
        proposal_id: parent,
        direct: true,
        selections: { [attribute]: option(snapshot, parent, null, attribute) },
        expected_scope_version: 0,
      });
      const proposed = await proposal(
        work,
        ['COLOR', 'GARMENT'],
        { [attribute]: [attribute === 'COLOR' ? white : aoDai, free] },
        {
          scope_type: 'ACTIVITY',
          target_id: work.activityId,
        },
      );
      const roundId = await open(work, proposed);
      snapshot = await state(work);
      const color = option(snapshot, proposed, roundId, 'COLOR', attribute === 'COLOR' ? 1 : 0);
      const garment = option(
        snapshot,
        proposed,
        roundId,
        'GARMENT',
        attribute === 'GARMENT' ? 1 : 0,
      );
      const freeOption = attribute === 'COLOR' ? color : garment;
      for (const actor of [work.owner, work.member])
        await vote(work, roundId, actor, { COLOR: color, GARMENT: garment });
      const payload = {
        proposal_id: proposed,
        selections: { COLOR: color, GARMENT: garment },
        expected_scope_version: 0,
      };
      await expect(execute(work, 'DECIDE', payload, work.member)).rejects.toMatchObject({
        details: { reason: 'OWNER_REQUIRED' },
      });
      await execute(work, 'DECIDE', payload);
      snapshot = await state(work);
      const official = snapshot.decisions.find((entry) => entry.proposal_id === proposed)!;
      expect(official.attributes[attribute]).toMatchObject({
        rule: free,
        provenance: { origin: 'POLL', poll_id: roundId, option_id: freeOption },
      });
      const view = await execute(work, 'LIST');
      expect(
        (view.effective_by_activity as Record<string, unknown>)[work.activityId],
      ).toMatchObject({
        [attribute === 'COLOR' ? 'color' : 'garment']: {
          mode: 'FREE',
          rule: free,
          source: { scope_type: 'ACTIVITY', provenance: { origin: 'POLL' } },
        },
      });
      const replacement = await proposal(
        work,
        [attribute],
        {},
        {
          scope_type: 'ACTIVITY',
          target_id: work.activityId,
        },
      );
      snapshot = await state(work);
      await expect(
        execute(work, 'DECIDE', {
          proposal_id: replacement,
          direct: true,
          selections: { [attribute]: option(snapshot, replacement, null, attribute) },
          expected_scope_version: 1,
        }),
      ).rejects.toMatchObject({ details: { reason: 'REQUIRES_REVOTE' } });
      expect((await state(work)).decisions.find((entry) => entry.id === official.id)!.active).toBe(
        true,
      );
    },
  );

  it.each(nonConcretePollRules)(
    'rejects $label when opening either saved or replacement poll options without changing state',
    async ({ attribute, value }) => {
      for (const suppliedQuestions of [false, true]) {
        const work = await workspace();
        const proposed = await proposal(
          work,
          [attribute],
          suppliedQuestions ? {} : { [attribute]: [attribute === 'COLOR' ? blue : aoDai, value] },
        );
        const before = await storedSnapshot(work);
        await expect(
          execute(work, 'OPEN_POLL', {
            proposal_id: proposed,
            closes_at: new Date(Date.now() + 3_600_000).toISOString(),
            ...(suppliedQuestions
              ? {
                  questions: questions([attribute], {
                    [attribute]: [attribute === 'COLOR' ? blue : aoDai, value],
                  }),
                }
              : {}),
          }),
        ).rejects.toMatchObject({
          code: 'VALIDATION_FAILED',
          details: {
            reason:
              attribute === 'COLOR'
                ? 'POLL_COLOR_MUST_BE_FIXED_OR_FREE'
                : 'POLL_GARMENT_MUST_BE_REQUIRED_OR_FREE',
          },
        });
        expect(await storedSnapshot(work)).toEqual(before);
      }
    },
  );

  it('appends member choices after votes without changing old choices or votes and rejects additions once closed', async () => {
    const work = await workspace();
    const proposed = await proposal(work, ['COLOR']);
    const pollId = await open(work, proposed);
    const added = await execute(
      work,
      'ADD_OPTION',
      { proposal_id: proposed, attribute: 'COLOR', label: 'Tự do', value: free },
      work.member,
    );
    expect(
      (await state(work)).options.find((entry) => entry.id === added.option_id)?.value,
    ).toEqual(free);
    await vote(work, pollId, work.member, { COLOR: String(added.option_id) });
    const beforeAppend = await state(work);
    const request = await input(
      work,
      'ADD_OPTION',
      { proposal_id: proposed, attribute: 'COLOR', label: 'Another free choice', value: free },
      work.member,
    );
    const late = await service.execute(request);
    const afterAppend = await storedSnapshot(work);
    expect(await service.execute(request)).toEqual(late);
    expect(await storedSnapshot(work)).toEqual(afterAppend);
    expect(afterAppend.state.votes).toEqual(beforeAppend.votes);
    expect(afterAppend.state.rounds).toEqual(beforeAppend.rounds);
    expect(
      afterAppend.state.options.filter((item) =>
        beforeAppend.options.some((original) => original.id === item.id),
      ),
    ).toEqual(beforeAppend.options);
    await expect(
      pool.query('UPDATE dresscode_v11_options SET label=$2 WHERE id=$1', [
        late.option_id,
        'Changed appended choice',
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      pool.query('DELETE FROM dresscode_v11_options WHERE id=$1', [late.option_id]),
    ).rejects.toMatchObject({ code: '23514' });
    expect(await storedSnapshot(work)).toEqual(afterAppend);
    await vote(work, pollId, work.owner, { COLOR: String(late.option_id) });
    const complete = await state(work);
    await execute(
      work,
      'ADD_OPTION',
      { proposal_id: proposed, attribute: 'COLOR', label: 'Unvoted addition', value: white },
      work.member,
    );
    const completeView = await execute(work, 'LIST');
    expect(completeView.proposals).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: proposed, can_confirm: true })]),
    );
    expect((await state(work)).votes).toEqual(complete.votes);
    expect((await state(work)).decisions).toHaveLength(0);
    await execute(work, 'CLOSE_POLL', { poll_id: pollId });
    const closed = await storedSnapshot(work);
    await expect(
      execute(
        work,
        'ADD_OPTION',
        { proposal_id: proposed, attribute: 'COLOR', label: 'Closed choice', value: free },
        work.member,
      ),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT', details: { reason: 'QUESTION_LOCKED' } });
    expect(await storedSnapshot(work)).toEqual(closed);
    const result = closed.state.rounds.find((item) => item.id === pollId)!.results.COLOR!;
    expect(result.total_votes).toBe(2);
    expect(result.winning_option_ids.sort()).toEqual(
      [String(added.option_id), String(late.option_id)].sort(),
    );
  });

  it('permits editing unpublished drafts but freezes published choices and metadata with zero votes', async () => {
    const work = await workspace();
    const proposed = await proposal(work, ['COLOR']);
    await pool.query("UPDATE trips SET plan_edit_policy='OWNER_ONLY' WHERE id=$1", [work.tripId]);
    const restricted = await storedSnapshot(work);
    await expect(
      execute(
        work,
        'ADD_OPTION',
        { proposal_id: proposed, attribute: 'COLOR', label: 'Member draft choice', value: free },
        work.member,
      ),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(await storedSnapshot(work)).toEqual(restricted);
    await execute(work, 'UPDATE_PROPOSAL', {
      proposal_id: proposed,
      expected_version: 1,
      scope_type: 'TRIP',
      title: 'Revised draft',
      required_attributes: ['COLOR'],
      questions: questions(['COLOR'], { COLOR: [white, free] }),
    });
    const draftView = await execute(work, 'LIST');
    expect(draftView.proposals).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: proposed, content_locked: false })]),
    );
    const pollId = await open(work, proposed);
    const publishedView = await execute(work, 'LIST');
    expect(publishedView.proposals).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: proposed, content_locked: true })]),
    );
    const published = await storedSnapshot(work);
    expect(published.state.rounds.find((item) => item.id === pollId)!.first_vote_at).toBeNull();
    const optionId = option(published.state, proposed, pollId, 'COLOR');
    const mutations: [string, unknown[]][] = [
      ['UPDATE dresscode_v11_options SET label=$2 WHERE id=$1', [optionId, 'Changed']],
      [
        'UPDATE dresscode_v11_options SET value=$2::jsonb WHERE id=$1',
        [optionId, JSON.stringify(blue)],
      ],
      ['UPDATE dresscode_v11_options SET round_id=NULL WHERE id=$1', [optionId]],
      ['DELETE FROM dresscode_v11_options WHERE id=$1', [optionId]],
      ['UPDATE dresscode_v11_proposals SET title=$2 WHERE id=$1', [proposed, 'Changed']],
    ];
    for (const [sql, values] of mutations) {
      await expect(pool.query(sql, values)).rejects.toMatchObject({ code: '23514' });
      expect(await storedSnapshot(work)).toEqual(published);
    }
    await expect(
      execute(work, 'UPDATE_PROPOSAL', {
        proposal_id: proposed,
        expected_version: published.state.proposals[0]!.version,
        scope_type: 'TRIP',
        title: 'Replaced published choices',
        required_attributes: ['COLOR'],
        questions: questions(['COLOR']),
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT', details: { reason: 'QUESTION_LOCKED' } });
    expect(await storedSnapshot(work)).toEqual(published);
  });

  it('rejects appending to an expired poll without changing choices, votes, results or receipts', async () => {
    const work = await workspace();
    const proposed = await proposal(work, ['COLOR']);
    const pollId = await open(work, proposed, undefined, 1.2);
    const prepared = await state(work);
    await vote(work, pollId, work.member, {
      COLOR: option(prepared, proposed, pollId, 'COLOR'),
    });
    await waitUntilDeadline(pollId);
    const expired = await storedSnapshot(work);
    await expect(
      execute(
        work,
        'ADD_OPTION',
        { proposal_id: proposed, attribute: 'COLOR', label: 'Too late', value: free },
        work.member,
      ),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT', details: { reason: 'QUESTION_LOCKED' } });
    expect(await storedSnapshot(work)).toEqual(expired);
    await expect(
      pool.query(
        `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,label,value,position,created_by)
         VALUES($1,$2,$3,'COLOR','Too late',$4::jsonb,2,$5)`,
        [work.tripId, proposed, pollId, JSON.stringify(free), work.owner.userId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    expect(await storedSnapshot(work)).toEqual(expired);
  });

  it.each(nonConcretePollRules)(
    'rejects member-added $label before the first vote without changing the active round',
    async ({ attribute, value }) => {
      const work = await workspace();
      const proposed = await proposal(work, [attribute]);
      const pollId = await open(work, proposed);
      const before = await storedSnapshot(work);
      expect(before.state.rounds.find((round) => round.id === pollId)!.first_vote_at).toBeNull();
      await expect(
        execute(
          work,
          'ADD_OPTION',
          {
            proposal_id: proposed,
            attribute,
            label: 'New invalid poll choice',
            value,
          },
          work.member,
        ),
      ).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        details: {
          reason:
            attribute === 'COLOR'
              ? 'POLL_COLOR_MUST_BE_FIXED_OR_FREE'
              : 'POLL_GARMENT_MUST_BE_REQUIRED_OR_FREE',
        },
      });
      expect(await storedSnapshot(work)).toEqual(before);
    },
  );

  it.each(nonConcretePollRules)(
    'keeps $label available in draft contributions and direct decisions',
    async ({ attribute, value }) => {
      const work = await workspace();
      const proposed = await proposal(
        work,
        [attribute],
        { [attribute]: [attribute === 'COLOR' ? blue : aoDai] },
        { scope_type: 'ACTIVITY', target_id: work.activityId },
      );
      const added = await execute(
        work,
        'ADD_OPTION',
        {
          proposal_id: proposed,
          attribute,
          label: 'Direct-only choice',
          value,
        },
        work.member,
      );
      expect(
        (await state(work)).options.find((entry) => entry.id === added.option_id)?.value,
      ).toEqual(value);
      await execute(work, 'DECIDE', {
        proposal_id: proposed,
        direct: true,
        selections: { [attribute]: added.option_id },
        expected_scope_version: 0,
      });
      expect((await state(work)).decisions[0]!.attributes[attribute]).toMatchObject({
        rule: value,
        provenance: { origin: 'DIRECT', poll_id: null },
      });
    },
  );

  it.each(['REQUIRED', 'RECOMMENDED'] as const)(
    'normalizes an omitted variant list to an empty list for a %s direct garment',
    async (mode) => {
      const work = await workspace();
      const result = await execute(work, 'CREATE_PROPOSAL', {
        scope_type: 'TRIP',
        title: 'Garment without variants',
        required_attributes: ['GARMENT'],
        questions: [
          {
            attribute: 'GARMENT',
            options: [{ label: 'Sơ mi', value: { mode, name: 'Sơ mi' } }],
          },
        ],
      });
      const proposed = String(result.proposal_id);
      const stored = (await state(work)).options.find((entry) => entry.proposal_id === proposed)!;
      expect(stored.value).toEqual({ mode, name: 'Sơ mi', accepted_variants: [] });
      await execute(work, 'DECIDE', {
        proposal_id: proposed,
        direct: true,
        selections: { GARMENT: stored.id },
        expected_scope_version: 0,
      });
      expect((await state(work)).decisions[0]!.attributes.GARMENT?.rule).toEqual(stored.value);
    },
  );

  it('accepts a required member poll option with omitted variants before the first vote', async () => {
    const work = await workspace();
    const proposed = await proposal(work, ['GARMENT']);
    const pollId = await open(work, proposed);
    const added = await execute(
      work,
      'ADD_OPTION',
      {
        proposal_id: proposed,
        attribute: 'GARMENT',
        label: 'Sơ mi tối giản',
        value: { mode: 'REQUIRED', name: 'Sơ mi tối giản' },
      },
      work.member,
    );
    const stored = (await state(work)).options.find((entry) => entry.id === added.option_id)!;
    expect(stored.round_id).toBe(pollId);
    expect(stored.value).toEqual({
      mode: 'REQUIRED',
      name: 'Sơ mi tối giản',
      accepted_variants: [],
    });
  });

  it('confirms DIRECT only for the owner and replays the exact receipt without another write', async () => {
    const work = await workspace();
    const proposed = await proposal(work);
    const snapshot = await state(work);
    const payload = {
      proposal_id: proposed,
      direct: true,
      selections: {
        COLOR: option(snapshot, proposed, null, 'COLOR'),
        GARMENT: option(snapshot, proposed, null, 'GARMENT'),
      },
      expected_scope_version: 0,
    };
    await expect(execute(work, 'DECIDE', payload, work.member)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      details: { reason: 'OWNER_REQUIRED' },
    });
    const request = await input(work, 'DECIDE', payload);
    const first = await service.execute(request);
    expect(await service.execute(request)).toEqual(first);
    await expect(
      service.execute({ ...request, payload: { ...request.payload, direct: false } }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    const current = await state(work);
    expect(current.decisions).toHaveLength(1);
    expect(current.decisions[0]!.attributes.COLOR?.provenance.origin).toBe('DIRECT');
    expect(current.decisions[0]!.attributes.GARMENT?.provenance.origin).toBe('DIRECT');
    expect((await versions(work)).plan_version).toBe(2);
    expect(
      (
        await pool.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM outbox_events WHERE trip_id=$1',
          [work.tripId],
        )
      ).rows[0]!.count,
    ).toBe(1);
  }, 30_000);

  it('rejects fresh direct and poll drafts in a confirmed scope without replacing its dresscode', async () => {
    const work = await workspace();
    const official = await initialOfficial(work);
    const before = await state(work);
    const revision = await versions(work);
    for (const values of [{ COLOR: [blue] }, { COLOR: [blue, white] }]) {
      await expect(
        execute(work, 'CREATE_PROPOSAL', {
          scope_type: 'TRIP',
          title: 'Duplicate dresscode',
          required_attributes: ['COLOR'],
          questions: questions(['COLOR'], values),
        }),
      ).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
        details: {
          reason: 'DRESSCODE_SCOPE_OCCUPIED',
          existing_proposal_id: official.proposalId,
        },
      });
    }
    expect(await state(work)).toEqual(before);
    expect(await versions(work)).toEqual(revision);
  });

  it('reserves a standalone legacy dresscode scope while allowing a nested activity dresscode', async () => {
    const work = await workspace();
    const legacyId = randomUUID();
    await pool.query(
      `INSERT INTO dress_codes(id,trip_id,scope_type,label,created_by_user_id)
       VALUES($1,$2,'TRIP','Legacy trip dresscode',$3)`,
      [legacyId, work.tripId, work.owner.userId],
    );
    const before = await state(work);
    expect(before.legacy.find((entry) => entry.id === legacyId)?.reserves_scope).toBe(true);
    await expect(proposal(work, ['COLOR'])).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'DRESSCODE_SCOPE_OCCUPIED', existing_dress_code_id: legacyId },
    });
    expect(await state(work)).toEqual(before);
    const child = await proposal(
      work,
      ['COLOR'],
      {},
      { scope_type: 'ACTIVITY', target_id: work.activityId },
    );
    expect(child).toBeTruthy();
  });

  it.each([true, false])(
    'reserves a legacy decision mirror only while its decision is active (%s)',
    async (active) => {
      const work = await workspace();
      const legacyId = randomUUID();
      const oldProposalId = randomUUID();
      const oldOptionId = randomUUID();
      await transaction(async (client) => {
        await client.query(
          `INSERT INTO dress_codes(id,trip_id,scope_type,label,created_by_user_id)
           VALUES($1,$2,'TRIP','Legacy decision mirror',$3)`,
          [legacyId, work.tripId, work.owner.userId],
        );
        await client.query(
          `INSERT INTO dresscode_proposals(id,trip_id,scope_type,scope_key,title,created_by)
           VALUES($1,$2,'TRIP','TRIP','Legacy proposal',$3)`,
          [oldProposalId, work.tripId, work.owner.userId],
        );
        await client.query(
          `INSERT INTO dresscode_options(id,proposal_id,label,colors,position)
           VALUES($1,$2,'Legacy colour',$3::jsonb,0)`,
          [oldOptionId, oldProposalId, JSON.stringify([{ name_vi: 'Trắng', hex: '#FFFFFF' }])],
        );
        await client.query("UPDATE dresscode_proposals SET status='CONFIRMED' WHERE id=$1", [
          oldProposalId,
        ]);
        await client.query(
          `INSERT INTO dresscode_decisions(trip_id,proposal_id,option_id,scope_key,scope_version,
            active,legacy_dress_code_id,ended_at,decided_by)
           VALUES($1,$2,$3,'TRIP',1,$4,$5,CASE WHEN $4 THEN NULL ELSE clock_timestamp() END,$6)`,
          [work.tripId, oldProposalId, oldOptionId, active, legacyId, work.owner.userId],
        );
      });
      const before = await state(work);
      expect(before.legacy.find((entry) => entry.id === legacyId)?.reserves_scope).toBe(active);
      if (active) {
        await expect(proposal(work, ['COLOR'])).rejects.toMatchObject({
          code: 'STATE_CONFLICT',
          details: { reason: 'DRESSCODE_SCOPE_OCCUPIED' },
        });
        expect(await state(work)).toEqual(before);
      } else {
        expect(await proposal(work, ['COLOR'])).toBeTruthy();
        expect((await state(work)).legacy).toEqual(before.legacy);
      }
    },
  );

  it('keeps explicit replacement drafts editable while checking the current confirmed base', async () => {
    const work = await workspace();
    await initialOfficial(work);
    const original = (await state(work)).decisions.find((decision) => decision.active)!;
    await expect(
      execute(work, 'CREATE_PROPOSAL', {
        scope_type: 'TRIP',
        base_decision_id: randomUUID(),
        title: 'Stale replacement',
        required_attributes: ['COLOR'],
        questions: questions(['COLOR']),
      }),
    ).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { reason: 'BASE_DECISION_CHANGED' },
    });
    const replacement = await proposal(work, ['COLOR']);
    await execute(work, 'UPDATE_PROPOSAL', {
      proposal_id: replacement,
      expected_version: 1,
      scope_type: 'TRIP',
      title: 'Edited replacement draft',
      required_attributes: ['COLOR'],
      questions: questions(['COLOR']),
    });
    const snapshot = await state(work);
    expect(snapshot.proposals.find((entry) => entry.id === replacement)).toMatchObject({
      title: 'Edited replacement draft',
      version: 2,
      status: 'DRAFT',
    });
    expect(snapshot.decisions.find((decision) => decision.active)).toEqual(original);
    await expect(proposal(work, ['COLOR'])).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'REPLACEMENT_PENDING', existing_proposal_id: replacement },
    });
  });

  it('keeps a DIRECT dresscode official through replacement saves and reads until the replacement vote is confirmed', async () => {
    const work = await workspace();
    const official = await initialOfficial(work);
    const original = await storedSnapshot(work);
    const preview = await execute(work, 'PREVIEW', {
      scope_type: 'TRIP',
      base_decision_id: official.decisionId,
      title: 'Proposed colour change',
      required_attributes: ['COLOR'],
      questions: questions(['COLOR']),
    });
    expect(preview.requires_revote_attributes).toEqual(['COLOR']);
    expect(await storedSnapshot(work)).toEqual(original);
    const replacement = await proposal(work, ['COLOR']);
    await execute(work, 'UPDATE_PROPOSAL', {
      proposal_id: replacement,
      expected_version: 1,
      scope_type: 'TRIP',
      title: 'Proposed colour change',
      required_attributes: ['COLOR'],
      questions: questions(['COLOR']),
    });
    for (let read = 0; read < 2; read++) {
      const view = await execute(work, 'LIST');
      expect(view.decisions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: official.decisionId, active: true }),
        ]),
      );
      expect(view.decisions).toHaveLength(1);
      expect(view.proposals).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: replacement,
            status: 'DRAFT',
            can_confirm: false,
            cannot_confirm_reason: 'REQUIRES_REVOTE',
            requires_revote_attributes: ['COLOR'],
          }),
        ]),
      );
    }
    const pending = await storedSnapshot(work);
    expect(pending.state.decisions).toEqual(original.state.decisions);
    expect(pending.state.legacy).toEqual(original.state.legacy);
    expect(pending.versions).toEqual(original.versions);
    expect(pending.effects.outbox).toBe(original.effects.outbox);
    await expect(
      execute(work, 'DECIDE', {
        proposal_id: replacement,
        direct: true,
        selections: { COLOR: option(pending.state, replacement, null, 'COLOR') },
        expected_scope_version: 1,
      }),
    ).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'REQUIRES_REVOTE' },
    });
    expect(await storedSnapshot(work)).toEqual(pending);
    const selections = await unanimousSelections(work, replacement);
    expect((await state(work)).decisions).toEqual(original.state.decisions);
    await execute(work, 'DECIDE', {
      proposal_id: replacement,
      selections,
      expected_scope_version: 1,
    });
    const confirmed = await state(work);
    expect(confirmed.decisions).toHaveLength(2);
    expect(confirmed.decisions.filter((item) => item.active)).toEqual([
      expect.objectContaining({ proposal_id: replacement, scope_version: 2 }),
    ]);
    expect(confirmed.decisions.find((item) => item.id === official.decisionId)?.active).toBe(false);
    expect(confirmed.legacy).toEqual(original.state.legacy);
  }, 30_000);

  it.each(['DRAFT', 'CONFIRMED'] as const)(
    'rejects moving another draft into a scope occupied by a %s dresscode',
    async (status) => {
      const work = await workspace();
      if (status === 'CONFIRMED') await initialOfficial(work);
      else await proposal(work, ['COLOR']);
      const activityDraft = await proposal(
        work,
        ['COLOR'],
        {},
        { scope_type: 'ACTIVITY', target_id: work.activityId },
      );
      const before = await state(work);
      await expect(
        execute(work, 'UPDATE_PROPOSAL', {
          proposal_id: activityDraft,
          expected_version: 1,
          scope_type: 'TRIP',
          title: 'Moved duplicate',
          required_attributes: ['COLOR'],
          questions: questions(['COLOR']),
        }),
      ).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
        details: {
          reason: status === 'CONFIRMED' ? 'DRESSCODE_SCOPE_OCCUPIED' : 'REPLACEMENT_PENDING',
        },
      });
      expect(await state(work)).toEqual(before);
    },
  );

  it('preserves historical partial ballots and requires a complete replacement reballot', async () => {
    const work = await workspace();
    const official = await initialOfficial(work);
    const proposed = await proposal(work);
    await expect(proposal(work, ['COLOR'])).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'REPLACEMENT_PENDING' },
    });
    const firstRound = await open(work, proposed, ['COLOR', 'GARMENT']);
    let snapshot = await state(work);
    const color = option(snapshot, proposed, firstRound, 'COLOR');
    const garment = option(snapshot, proposed, firstRound, 'GARMENT');
    await historicalVote(work, firstRound, work.owner, { COLOR: color });
    await historicalVote(work, firstRound, work.member, { COLOR: color });
    await expect(execute(work, 'CLOSE_POLL', { poll_id: firstRound })).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'REPLACEMENT_VOTE_OPEN' },
    });
    await expireReplacementRound(work, firstRound);
    snapshot = await readClosedRound(work, firstRound);
    expect(
      snapshot.proposals.find((item) => item.id === proposed)!.ready_results.COLOR,
    ).toMatchObject({ poll_id: firstRound, total_votes: 2 });
    expect(
      snapshot.proposals.find((item) => item.id === proposed)!.ready_results.GARMENT,
    ).toBeUndefined();
    const readyColor = structuredClone(
      snapshot.proposals.find((item) => item.id === proposed)!.ready_results.COLOR,
    );
    await expect(
      execute(work, 'DECIDE', {
        proposal_id: proposed,
        selections: { COLOR: color, GARMENT: garment },
        expected_scope_version: 1,
      }),
    ).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'MISSING_QUESTION_RESULT' },
    });
    expect(snapshot.decisions.filter((item) => item.active).map((item) => item.id)).toEqual([
      official.decisionId,
    ]);
    expect(await versions(work)).toMatchObject({ plan_version: 3, export_revision: 2 });

    const secondRound = await open(work, proposed);
    snapshot = await state(work);
    expect(snapshot.rounds.find((item) => item.id === secondRound)!.attributes).toEqual([
      'COLOR',
      'GARMENT',
    ]);
    expect(snapshot.votes.filter((item) => item.poll_id === secondRound)).toHaveLength(0);
    const chosenGarment = option(snapshot, proposed, secondRound, 'GARMENT');
    const otherGarment = option(snapshot, proposed, secondRound, 'GARMENT', 1);
    const chosenColor = option(snapshot, proposed, secondRound, 'COLOR');
    await vote(work, secondRound, work.owner, { COLOR: chosenColor, GARMENT: chosenGarment });
    await vote(work, secondRound, work.member, { COLOR: chosenColor, GARMENT: chosenGarment });
    expect((await state(work)).rounds.find((item) => item.id === secondRound)!.status).toBe('OPEN');
    await vote(work, secondRound, work.owner, { COLOR: chosenColor, GARMENT: otherGarment });
    await vote(work, secondRound, work.owner, { COLOR: chosenColor, GARMENT: chosenGarment });
    await expireReplacementRound(work, secondRound);
    const beforeConfirm = await versions(work);
    const result = await execute(work, 'DECIDE', {
      proposal_id: proposed,
      selections: { COLOR: chosenColor, GARMENT: chosenGarment },
      expected_scope_version: 1,
    });
    snapshot = await state(work);
    const active = snapshot.decisions.filter((item) => item.active);
    expect(active).toHaveLength(1);
    expect(active[0]!.id).toBe(result.id);
    expect(active[0]!.attributes.COLOR).toMatchObject({
      rule: blue,
      provenance: { origin: 'POLL', poll_id: secondRound, option_id: chosenColor },
    });
    expect(active[0]!.attributes.GARMENT).toMatchObject({
      rule: aoDai,
      provenance: { origin: 'POLL', poll_id: secondRound, option_id: chosenGarment },
    });
    expect(snapshot.rounds.find((item) => item.id === firstRound)!.results.COLOR).toEqual(
      readyColor,
    );
    expect(snapshot.decisions.find((item) => item.id === official.decisionId)!.active).toBe(false);
    expect(await versions(work)).toEqual({
      plan_version: beforeConfirm.plan_version + 1,
      export_revision: beforeConfirm.export_revision + 1,
    });
  }, 30_000);

  it('allows new members to vote, excludes leavers and freezes closure against later joins', async () => {
    const work = await workspace();
    const proposed = await proposal(work, ['COLOR']);
    const roundId = await open(work, proposed);
    let snapshot = await state(work);
    const first = option(snapshot, proposed, roundId, 'COLOR');
    const other = option(snapshot, proposed, roundId, 'COLOR', 1);
    await vote(work, roundId, work.owner, { COLOR: first });
    await vote(work, roundId, work.member, { COLOR: first });
    expect((await state(work)).rounds[0]!.status).toBe('OPEN');
    const late = await join(work);
    await expect(execute(work, 'CLOSE_POLL', { poll_id: roundId })).rejects.toMatchObject({
      details: { reason: 'POLL_NOT_FINISHABLE' },
    });
    await vote(work, roundId, late, { COLOR: other });
    await leave(work, work.member);
    await execute(work, 'CLOSE_POLL', { poll_id: roundId });
    snapshot = await state(work);
    const frozen = structuredClone(snapshot.rounds.find((item) => item.id === roundId)!.results);
    expect(frozen.COLOR).toMatchObject({
      total_votes: 2,
      tied: true,
      winning_option_ids: [first, other],
    });
    expect(frozen.COLOR!.eligible_member_ids.sort()).toEqual(
      [work.owner.memberId, late.memberId].sort(),
    );
    const afterClose = await join(work);
    await expect(vote(work, roundId, afterClose, { COLOR: first })).rejects.toMatchObject({
      details: { reason: 'POLL_CLOSED' },
    });
    await execute(work, 'LIST');
    expect((await state(work)).rounds.find((item) => item.id === roundId)!.results).toEqual(frozen);
    await execute(work, 'DECIDE', {
      proposal_id: proposed,
      selections: { COLOR: other },
      expected_scope_version: 0,
    });
    expect((await state(work)).decisions[0]!.attributes.COLOR?.rule).toEqual(white);
  }, 30_000);

  it('reconstructs the deadline cutoff when members leave or join before the first lazy close', async () => {
    const work = await workspace();
    const proposed = await proposal(work, ['COLOR']);
    const roundId = await open(work, proposed, ['COLOR']);
    let snapshot = await state(work);
    const first = option(snapshot, proposed, roundId, 'COLOR');
    const other = option(snapshot, proposed, roundId, 'COLOR', 1);
    await vote(work, roundId, work.owner, { COLOR: first });
    await vote(work, roundId, work.member, { COLOR: other });
    // Start the short deadline only after both ballots commit, even on a busy VM.
    await fixtureDeadline(roundId, 0.1);
    await waitUntilDeadline(roundId);
    await leave(work, work.member);
    const afterDeadline = await join(work);
    snapshot = await readClosedRound(work, roundId);
    const closed = snapshot.rounds.find((item) => item.id === roundId)!;
    expect(closed.status).toBe('CLOSED');
    expect(new Date(closed.cutoff_at!).getTime()).toBe(new Date(closed.closes_at).getTime());
    expect(closed.results.COLOR!.eligible_member_ids.sort()).toEqual(
      [work.owner.memberId, work.member.memberId].sort(),
    );
    expect(closed.results.COLOR!.eligible_member_ids).not.toContain(afterDeadline.memberId);
    expect(closed.results.COLOR).toMatchObject({ total_votes: 2, tied: true });
    await execute(work, 'DECIDE', {
      proposal_id: proposed,
      selections: { COLOR: other },
      expected_scope_version: 0,
    });
    expect((await state(work)).decisions[0]!.attributes.COLOR?.rule).toEqual(white);
  }, 30_000);

  it('rejects a lower-ranked choice and nonowner confirmation without partially closing or applying', async () => {
    const work = await workspace();
    const third = await join(work, 'initial');
    const proposed = await proposal(work, ['COLOR']);
    const roundId = await open(work, proposed);
    let snapshot = await state(work);
    const top = option(snapshot, proposed, roundId, 'COLOR');
    const lower = option(snapshot, proposed, roundId, 'COLOR', 1);
    await vote(work, roundId, work.owner, { COLOR: top });
    await vote(work, roundId, work.member, { COLOR: top });
    await vote(work, roundId, third, { COLOR: lower });
    const payload = {
      proposal_id: proposed,
      selections: { COLOR: lower },
      expected_scope_version: 0,
    };
    await expect(execute(work, 'DECIDE', payload, work.member)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    await expect(execute(work, 'DECIDE', payload)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'OPTION_NOT_TOP_RANKED' },
    });
    snapshot = await state(work);
    expect(snapshot.decisions).toHaveLength(0);
    expect(snapshot.rounds[0]!.status).toBe('OPEN');
    await execute(work, 'DECIDE', { ...payload, selections: { COLOR: top } });
    expect((await state(work)).decisions[0]!.attributes.COLOR?.rule).toEqual(blue);
  }, 30_000);

  it('keeps published choices immutable but permits appending after the only voter leaves', async () => {
    const work = await workspace();
    const proposed = await proposal(work);
    const roundId = await open(work, proposed);
    let snapshot = await state(work);
    const color = option(snapshot, proposed, roundId, 'COLOR');
    const garment = option(snapshot, proposed, roundId, 'GARMENT');
    await vote(work, roundId, work.member, { COLOR: color, GARMENT: garment });
    const firstVote = (await state(work)).rounds[0]!.first_vote_at;
    await leave(work, work.member);
    const afterLeave = await state(work);
    await execute(work, 'ADD_OPTION', {
      proposal_id: proposed,
      attribute: 'GARMENT',
      label: 'Late garment',
      value: linenShirt,
    });
    await expect(
      pool.query('UPDATE dresscode_v11_options SET label=$2 WHERE id=$1', [
        garment,
        'Typo correction',
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    snapshot = await state(work);
    expect(snapshot.votes).toEqual(afterLeave.votes);
    expect(new Date(snapshot.rounds[0]!.first_vote_at!).getTime()).toBe(
      new Date(firstVote!).getTime(),
    );
    expect(snapshot.votes).toHaveLength(2);
    expect(snapshot.members.filter((item) => item.left_at === null)).toHaveLength(1);
    expect(snapshot.options.find((item) => item.id === garment)!.label).toBe('GARMENT 0');
  }, 30_000);

  it('serializes an option contribution against the first vote across both questions', async () => {
    const work = await workspace();
    const proposed = await proposal(work);
    const roundId = await open(work, proposed);
    const snapshot = await state(work);
    const color = option(snapshot, proposed, roundId, 'COLOR');
    const garment = option(snapshot, proposed, roundId, 'GARMENT');
    const results = await Promise.allSettled([
      vote(work, roundId, work.member, { COLOR: color, GARMENT: garment }),
      execute(work, 'ADD_OPTION', {
        proposal_id: proposed,
        attribute: 'GARMENT',
        label: 'Concurrent garment',
        value: linenShirt,
      }),
    ]);
    expect(results[0]!.status).toBe('fulfilled');
    expect(results[1]!.status).toBe('fulfilled');
    const current = await state(work);
    const garmentOptions = current.options.filter(
      (item) => item.round_id === roundId && item.attribute === 'GARMENT',
    );
    expect(garmentOptions).toHaveLength(3);
    expect(current.votes).toHaveLength(2);
    await execute(work, 'ADD_OPTION', {
      proposal_id: proposed,
      attribute: 'GARMENT',
      label: 'After the race',
      value: linenShirt,
    });
    expect((await state(work)).votes).toEqual(current.votes);
  }, 30_000);

  it('rechecks 100 percent after a concurrent membership transaction commits', async () => {
    const work = await workspace();
    const proposed = await proposal(work, ['COLOR']);
    const roundId = await open(work, proposed);
    const snapshot = await state(work);
    const selected = option(snapshot, proposed, roundId, 'COLOR');
    await vote(work, roundId, work.owner, { COLOR: selected });
    await vote(work, roundId, work.member, { COLOR: selected });
    const locker = await pool.connect();
    try {
      await locker.query('BEGIN');
      await locker.query('SELECT id FROM trips WHERE id=$1 FOR UPDATE', [work.tripId]);
      await locker.query(
        `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at)
         VALUES($1,$2,$3,'MEMBER',clock_timestamp())`,
        [randomUUID(), work.tripId, randomUUID()],
      );
      const waiting = execute(work, 'DECIDE', {
        proposal_id: proposed,
        selections: { COLOR: selected },
        expected_scope_version: 0,
      });
      // Attach the rejection handler before releasing the blocked transaction.
      const rejected = expect(waiting).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
        details: { reason: 'POLL_NOT_FINISHABLE' },
      });
      await delay(30);
      await locker.query('COMMIT');
      await rejected;
    } catch (error) {
      await locker.query('ROLLBACK');
      throw error;
    } finally {
      locker.release();
    }
    const current = await state(work);
    expect(current.decisions).toHaveLength(0);
    expect(current.rounds[0]!.status).toBe('OPEN');
  }, 30_000);

  it('rolls back the old head, new head, revision and receipt together if the outbox write fails', async () => {
    const work = await workspace();
    const official = await initialOfficial(work);
    const proposed = await proposal(work, ['COLOR']);
    const selections = await unanimousSelections(work, proposed);
    const snapshot = await state(work);
    const request = await input(work, 'DECIDE', {
      proposal_id: proposed,
      selections,
      expected_scope_version: 1,
    });
    rejectNextOutbox = true;
    await expect(service.execute(request)).rejects.toThrow('ISOLATED_TEST_OUTBOX_FAILURE');
    let current = await state(work);
    expect(current.decisions).toHaveLength(1);
    expect(current.decisions[0]!.id).toBe(official.decisionId);
    expect(current.decisions[0]!.active).toBe(true);
    expect(current.proposals.find((item) => item.id === proposed)!.status).toBe('VOTING');
    expect((await versions(work)).plan_version).toBe(3);
    expect(
      (
        await pool.query('SELECT operation_id FROM trip_operations WHERE operation_id=$1', [
          request.operationId,
        ])
      ).rowCount,
    ).toBe(0);
    const result = await service.execute(request);
    expect(await service.execute(request)).toEqual(result);
    current = await state(work);
    expect(current.decisions.filter((item) => item.active)).toHaveLength(1);
    expect(current.decisions.filter((item) => item.active)[0]!.attributes.GARMENT).toEqual(
      snapshot.decisions[0]!.attributes.GARMENT,
    );
    expect((await versions(work)).plan_version).toBe(4);
  }, 30_000);

  it('preserves the unchanged attribute evidence and requires a vote for every replacement', async () => {
    const work = await workspace();
    await initialOfficial(work);
    const colorProposal = await proposal(work, ['COLOR']);
    const colorRound = await open(work, colorProposal);
    let snapshot = await state(work);
    const color = option(snapshot, colorProposal, colorRound, 'COLOR');
    await vote(work, colorRound, work.owner, { COLOR: color });
    await vote(work, colorRound, work.member, { COLOR: color });
    await expireReplacementRound(work, colorRound);
    await execute(work, 'DECIDE', {
      proposal_id: colorProposal,
      selections: { COLOR: color },
      expected_scope_version: 1,
    });
    snapshot = await state(work);
    const colorEvidence = structuredClone(
      snapshot.decisions.find((item) => item.active)!.attributes.COLOR,
    );
    const garmentProposal = await proposal(work, ['GARMENT']);
    snapshot = await state(work);
    await expect(
      execute(work, 'DECIDE', {
        proposal_id: garmentProposal,
        direct: true,
        selections: { GARMENT: option(snapshot, garmentProposal, null, 'GARMENT') },
        expected_scope_version: 2,
      }),
    ).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'REQUIRES_REVOTE' },
    });
    const garmentSelections = await unanimousSelections(work, garmentProposal);
    await execute(work, 'DECIDE', {
      proposal_id: garmentProposal,
      selections: garmentSelections,
      expected_scope_version: 2,
    });
    snapshot = await state(work);
    expect(snapshot.decisions.find((item) => item.active)!.attributes.COLOR).toEqual(colorEvidence);
    expect(snapshot.decisions.find((item) => item.active)!.attributes.GARMENT).toMatchObject({
      rule: aoDai,
      provenance: { origin: 'POLL' },
    });

    const forbidden = await proposal(work, ['COLOR'], { COLOR: [free, white] });
    snapshot = await state(work);
    await expect(
      execute(work, 'DECIDE', {
        proposal_id: forbidden,
        direct: true,
        selections: { COLOR: option(snapshot, forbidden, null, 'COLOR') },
        expected_scope_version: 3,
      }),
    ).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'REQUIRES_REVOTE' },
    });
    await execute(work, 'CANCEL_PROPOSAL', { proposal_id: forbidden });
    expect((await state(work)).decisions.find((item) => item.active)!.attributes.COLOR).toEqual(
      colorEvidence,
    );
  }, 30_000);

  it('does not shrink a preserved voted COLOR through a GARMENT-only subset replacement', async () => {
    const work = await workspace();
    await initialOfficial(work);
    const parent = await proposal(work, ['COLOR']);
    const roundId = await open(work, parent);
    const snapshot = await state(work);
    const color = option(snapshot, parent, roundId, 'COLOR');
    await vote(work, roundId, work.owner, { COLOR: color });
    await vote(work, roundId, work.member, { COLOR: color });
    await expireReplacementRound(work, roundId);
    await execute(work, 'DECIDE', {
      proposal_id: parent,
      selections: { COLOR: color },
      expected_scope_version: 1,
    });
    await expect(
      proposal(
        work,
        ['GARMENT'],
        {},
        {
          scope_type: 'TRIP',
          selection_mode: 'SELECTED',
          activity_ids: [work.activityId],
        },
      ),
    ).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: {
        reason: 'SCOPE_CHANGE_REQUIRES_ATTRIBUTES',
        missing_attributes: ['COLOR'],
      },
    });
    expect((await state(work)).decisions.find((d) => d.active)!.snapshot.selection_mode).toBe(
      'ALL',
    );
    const garmentOnly = await proposal(work, ['GARMENT']);
    expect(garmentOnly).toBeTruthy();
  }, 30_000);

  it('keeps an independent child COLOR ballot valid when only the parent GARMENT changes', async () => {
    const work = await workspace();
    await initialOfficial(work);
    const child = await proposal(
      work,
      ['COLOR'],
      {},
      { scope_type: 'ACTIVITY', target_id: work.activityId },
    );
    const roundId = await open(work, child);
    let snapshot = await state(work);
    const color = option(snapshot, child, roundId, 'COLOR');
    await vote(work, roundId, work.owner, { COLOR: color });
    await vote(work, roundId, work.member, { COLOR: color });
    await execute(work, 'CLOSE_POLL', { poll_id: roundId });

    const parent = await proposal(work, ['GARMENT']);
    const parentSelections = await unanimousSelections(work, parent);
    await execute(work, 'DECIDE', {
      proposal_id: parent,
      selections: parentSelections,
      expected_scope_version: 1,
    });
    await execute(work, 'DECIDE', {
      proposal_id: child,
      selections: { COLOR: color },
      expected_scope_version: 0,
    });
    snapshot = await state(work);
    expect(
      snapshot.decisions.find(
        (item) => item.active && item.scope_key === `ACTIVITY:${work.activityId}`,
      )!.attributes.COLOR,
    ).toMatchObject({ rule: blue, provenance: { origin: 'POLL', poll_id: roundId } });
  }, 30_000);

  it('allows a parent replacement vote that leaves a more-specific POLL rule untouched', async () => {
    const work = await workspace();
    await initialOfficial(work);
    const child = await proposal(
      work,
      ['COLOR'],
      {},
      { scope_type: 'ACTIVITY', target_id: work.activityId },
    );
    const childRound = await open(work, child);
    let snapshot = await state(work);
    const color = option(snapshot, child, childRound, 'COLOR');
    await vote(work, childRound, work.owner, { COLOR: color });
    await vote(work, childRound, work.member, { COLOR: color });
    await execute(work, 'DECIDE', {
      proposal_id: child,
      selections: { COLOR: color },
      expected_scope_version: 0,
    });
    const childEvidence = structuredClone(
      (await state(work)).decisions.find(
        (item) => item.active && item.scope_key === `ACTIVITY:${work.activityId}`,
      )!.attributes.COLOR,
    );
    const parent = await proposal(work, ['COLOR'], { COLOR: [free, white] });
    const parentSelections = await unanimousSelections(work, parent);
    await execute(work, 'DECIDE', {
      proposal_id: parent,
      selections: parentSelections,
      expected_scope_version: 1,
    });
    snapshot = await state(work);
    expect(
      snapshot.decisions.find((item) => item.active && item.scope_key === 'TRIP')!.attributes.COLOR,
    ).toMatchObject({ rule: free, provenance: { origin: 'POLL' } });
    expect(
      snapshot.decisions.find(
        (item) => item.active && item.scope_key === `ACTIVITY:${work.activityId}`,
      )!.attributes.COLOR,
    ).toEqual(childEvidence);
  }, 30_000);

  it('allows direct ACTIVITY and empty DAY/SESSION scopes while preserving an ancestor POLL', async () => {
    const work = await workspace();
    const parent = await proposal(work, ['COLOR']);
    const roundId = await open(work, parent);
    let snapshot = await state(work);
    const color = option(snapshot, parent, roundId, 'COLOR');
    await vote(work, roundId, work.owner, { COLOR: color });
    await vote(work, roundId, work.member, { COLOR: color });
    await execute(work, 'DECIDE', {
      proposal_id: parent,
      selections: { COLOR: color },
      expected_scope_version: 0,
    });
    const parentDecision = (await state(work)).decisions.find(
      (decision) => decision.active && decision.proposal_id === parent,
    )!;
    const date = (
      await pool.query<{ date: string }>(
        "SELECT to_char((clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')+interval '1 day','YYYY-MM-DD') AS date",
      )
    ).rows[0]!.date;
    for (const scope of [
      { scope_type: 'ACTIVITY', target_id: work.activityId },
      { scope_type: 'DAY', plan_date: date },
      { scope_type: 'SESSION', plan_date: date, session: 'MORNING' },
    ]) {
      const child = await proposal(work, ['COLOR'], { COLOR: [free, white] }, scope);
      snapshot = await state(work);
      const view = (await execute(work, 'LIST')) as {
        proposals: { id: string; requires_revote_attributes: Attribute[] }[];
      };
      expect(view.proposals.find((p) => p.id === child)!.requires_revote_attributes).toEqual([]);
      await execute(work, 'DECIDE', {
        proposal_id: child,
        direct: true,
        selections: { COLOR: option(snapshot, child, null, 'COLOR') },
        expected_scope_version: 0,
      });
      const after = await state(work);
      expect(
        after.decisions.find((decision) => decision.active && decision.proposal_id === child)!
          .attributes.COLOR?.provenance.origin,
      ).toBe('DIRECT');
      expect(after.decisions.find((decision) => decision.id === parentDecision.id)).toEqual(
        parentDecision,
      );
    }
  }, 30_000);

  it('invalidates an empty child ballot when its inherited ancestor attribute changes', async () => {
    const work = await workspace();
    await initialOfficial(work);
    const date = (
      await pool.query<{ date: string }>(
        "SELECT to_char((clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')+interval '1 day','YYYY-MM-DD') AS date",
      )
    ).rows[0]!.date;
    const child = await proposal(work, ['COLOR'], {}, { scope_type: 'DAY', plan_date: date });
    const roundId = await open(work, child);
    const snapshot = await state(work);
    const color = option(snapshot, child, roundId, 'COLOR');
    await vote(work, roundId, work.owner, { COLOR: color });
    await vote(work, roundId, work.member, { COLOR: color });
    const parent = await proposal(work, ['COLOR']);
    const parentSelections = await unanimousSelections(work, parent);
    await execute(work, 'DECIDE', {
      proposal_id: parent,
      selections: parentSelections,
      expected_scope_version: 1,
    });
    await expect(
      execute(work, 'DECIDE', {
        proposal_id: child,
        selections: { COLOR: color },
        expected_scope_version: 0,
      }),
    ).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { reason: 'BASE_DECISION_CHANGED' },
    });
    expect((await state(work)).rounds.find((r) => r.id === roundId)!.status).toBe('OPEN');
  }, 30_000);

  it('retries a rolled-back early close that crosses the deadline at the SQL guard', async () => {
    const work = await workspace();
    const proposed = await proposal(work, ['COLOR']);
    const roundId = await open(work, proposed, ['COLOR']);
    const snapshot = await state(work);
    const color = option(snapshot, proposed, roundId, 'COLOR');
    await vote(work, roundId, work.owner, { COLOR: color });
    await vote(work, roundId, work.member, { COLOR: color });
    const request = await input(work, 'CLOSE_POLL', { poll_id: roundId });
    // Only the close operation should race the deadline, never ballot preparation.
    await fixtureDeadline(roundId, 2);
    delayedCloseError = undefined;
    delayNextRoundClose = true;
    const result = await service.execute(request).finally(() => {
      delayNextRoundClose = false;
    });
    expect(delayedCloseError).toMatchObject({
      code: '23514',
      message: 'Expired round cutoff must equal its published deadline',
    });
    expect(await service.execute(request)).toEqual(result);
    const closed = (await state(work)).rounds.find((r) => r.id === roundId)!;
    expect(new Date(closed.cutoff_at!).getTime()).toBe(new Date(closed.closes_at).getTime());
    expect(closed.results.COLOR!.total_votes).toBe(2);
    expect(
      (
        await pool.query('SELECT 1 FROM trip_operations WHERE operation_id=$1', [
          request.operationId,
        ])
      ).rowCount,
    ).toBe(1);
  }, 30_000);

  it('keeps a ballot valid when only itinerary order changes', async () => {
    const work = await workspace();
    await initialOfficial(work);
    const first = (await state(work)).activities[0]!;
    const secondId = randomUUID();
    await pool.query(
      `INSERT INTO activities(id,trip_id,title,starts_at,ends_at,position,created_by_user_id)
       SELECT $1,trip_id,'Another occurrence',starts_at+interval '1 day',ends_at+interval '1 day',1,created_by_user_id
       FROM activities WHERE id=$2`,
      [secondId, work.activityId],
    );
    const child = await proposal(
      work,
      ['COLOR'],
      {},
      { scope_type: 'DAY', plan_date: first.plan_date },
    );
    let snapshot = await state(work);
    await execute(work, 'DECIDE', {
      proposal_id: child,
      direct: true,
      selections: { COLOR: option(snapshot, child, null, 'COLOR') },
      expected_scope_version: 0,
    });
    const proposed = await proposal(work, ['COLOR']);
    const roundId = await open(work, proposed);
    snapshot = await state(work);
    const color = option(snapshot, proposed, roundId, 'COLOR');
    await vote(work, roundId, work.owner, { COLOR: color });
    await vote(work, roundId, work.member, { COLOR: color });
    await transaction(async (client) => {
      await client.query('SET CONSTRAINTS uq_activities_2 DEFERRED');
      await client.query('UPDATE activities SET position=1-position WHERE trip_id=$1', [
        work.tripId,
      ]);
    });
    await expireReplacementRound(work, roundId);
    const result = await execute(work, 'DECIDE', {
      proposal_id: proposed,
      selections: { COLOR: color },
      expected_scope_version: 1,
    });
    expect(result.scope_version).toBe(2);
  }, 30_000);

  it('uses the deadline without a quorum and does not invent a zero-vote winner', async () => {
    for (const validVotes of [0, 1]) {
      const work = await workspace();
      const proposed = await proposal(work, ['COLOR']);
      const roundId = await open(work, proposed, ['COLOR']);
      let snapshot = await state(work);
      const selected = option(snapshot, proposed, roundId, 'COLOR');
      if (validVotes) await vote(work, roundId, work.owner, { COLOR: selected });
      await fixtureDeadline(roundId, 0.1);
      await waitUntilDeadline(roundId);
      snapshot = await readClosedRound(work, roundId);
      const closed = snapshot.rounds.find((item) => item.id === roundId)!;
      expect(closed.status).toBe('CLOSED');
      expect(closed.results.COLOR!.total_votes).toBe(validVotes);
      const decision = {
        proposal_id: proposed,
        selections: { COLOR: selected },
        expected_scope_version: 0,
      };
      if (validVotes) {
        await execute(work, 'DECIDE', decision);
        expect((await state(work)).decisions[0]!.attributes.COLOR?.provenance.origin).toBe('POLL');
      } else {
        expect(closed.results.COLOR!.winning_option_ids).toEqual([]);
        await expect(execute(work, 'DECIDE', decision)).rejects.toMatchObject({
          details: { reason: 'MISSING_QUESTION_RESULT' },
        });
        await execute(work, 'CANCEL_PROPOSAL', { proposal_id: proposed });
        const direct = await proposal(work, ['COLOR']);
        snapshot = await state(work);
        await execute(work, 'DECIDE', {
          proposal_id: direct,
          direct: true,
          selections: { COLOR: option(snapshot, direct, null, 'COLOR') },
          expected_scope_version: 0,
        });
        expect((await state(work)).decisions[0]!.attributes.COLOR?.provenance.origin).toBe(
          'DIRECT',
        );
      }
    }
  }, 30_000);

  it('recomputes itinerary session coverage while preserving activity-specific decisions', async () => {
    const work = await workspace();
    await initialOfficial(work);
    const anotherId = randomUUID();
    await pool.query(
      `INSERT INTO activities(id,trip_id,title,starts_at,ends_at,position,created_by_user_id)
       SELECT $1,trip_id,'Another occurrence',starts_at,ends_at,1,created_by_user_id
       FROM activities WHERE id=$2`,
      [anotherId, work.activityId],
    );
    let snapshot = await state(work);
    const planDate = snapshot.activities.find((item) => item.id === work.activityId)!.plan_date;
    const morning = await proposal(
      work,
      ['COLOR'],
      { COLOR: [blue, free] },
      { scope_type: 'SESSION', plan_date: planDate, session: 'MORNING' },
    );
    snapshot = await state(work);
    await execute(work, 'DECIDE', {
      proposal_id: morning,
      direct: true,
      selections: { COLOR: option(snapshot, morning, null, 'COLOR') },
      expected_scope_version: 0,
    });
    const afternoon = await proposal(
      work,
      ['COLOR'],
      { COLOR: [free, white] },
      { scope_type: 'SESSION', plan_date: planDate, session: 'AFTERNOON' },
    );
    snapshot = await state(work);
    await execute(work, 'DECIDE', {
      proposal_id: afternoon,
      direct: true,
      selections: { COLOR: option(snapshot, afternoon, null, 'COLOR') },
      expected_scope_version: 0,
    });
    const own = await proposal(
      work,
      ['GARMENT'],
      {},
      { scope_type: 'ACTIVITY', target_id: work.activityId },
    );
    snapshot = await state(work);
    const ownDecision = await execute(work, 'DECIDE', {
      proposal_id: own,
      direct: true,
      selections: { GARMENT: option(snapshot, own, null, 'GARMENT') },
      expected_scope_version: 0,
    });
    await execute(work, 'SET_SESSION', {
      activity_id: work.activityId,
      session: 'AFTERNOON',
    });
    const view = await execute(work, 'LIST');
    const effective = view.effective_by_activity as Record<
      string,
      {
        color: { mode: string; source: { scope_key: string } };
        garment: { mode: string; source: { decision_id: string } };
      }
    >;
    expect(effective[work.activityId]!.color).toMatchObject({
      mode: 'FREE',
      source: { scope_key: `SESSION:${planDate}:AFTERNOON` },
    });
    expect(effective[anotherId]!.color).toMatchObject({
      mode: 'FIXED',
      source: { scope_key: `SESSION:${planDate}:MORNING` },
    });
    expect(effective[work.activityId]!.garment).toMatchObject({
      mode: 'REQUIRED',
      source: { decision_id: ownDecision.id },
    });
    expect(
      (await state(work)).decisions.filter(
        (item) => item.active && item.scope_key.startsWith('SESSION:'),
      ),
    ).toHaveLength(2);
  }, 30_000);
});
