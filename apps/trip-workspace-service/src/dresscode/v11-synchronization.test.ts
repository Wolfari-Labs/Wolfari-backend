import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg, { type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import { DresscodeNotificationContextService } from '../dresscode-notification-context';
import type { QueryClient } from '../trip-common';
import type { DresscodeInput } from './dresscode.service';
import type { Attribute } from './v11-domain';
import {
  captureDresscodeContext,
  syncDresscodeActivity,
  syncDresscodeTripContext,
  syncTypedDresscodeContext,
} from './synchronization';
import { DresscodeV11Service } from './v11.service';

type Workspace = {
  tripId: string;
  owner: string;
  member: string;
  activityIds: string[];
  planDate: string;
};
type DatabaseHarness = (
  run: (database: { connectionString: string }) => Promise<void>,
) => Promise<void>;
type ContextAudit = {
  id: string;
  to_version: number;
  details: {
    schema_version: number;
    effective_changed: boolean;
    affected_activity_ids: string[];
  };
};

describe('typed Dresscode context synchronization on isolated PostgreSQL', () => {
  let pool: pg.Pool;
  let workflow: DresscodeV11Service;
  let notices: DresscodeNotificationContextService;
  let finishFixture: (() => void) | undefined;
  let fixtureTask: Promise<void> | undefined;

  async function transaction<T>(work: (client: QueryClient) => Promise<T>): Promise<T> {
    const client: PoolClient = await pool.connect();
    try {
      await client.query('BEGIN');
      const value = await work(client as unknown as QueryClient);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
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
      pool = new pg.Pool({ connectionString, max: 4 });
      const database = {
        query: pool.query.bind(pool),
        withTransaction: transaction,
      } as unknown as DatabaseProvider;
      workflow = new DresscodeV11Service(database);
      notices = new DresscodeNotificationContextService(database);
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
    const owner = randomUUID();
    const member = randomUUID();
    const activityIds = [randomUUID(), randomUUID(), randomUUID()];
    await pool.query(
      `INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id,plan_edit_policy)
       VALUES($1,'Isolated Dresscode context',clock_timestamp()-interval '2 days',
         clock_timestamp()+interval '5 days','Asia/Ho_Chi_Minh',$2,'ALL_MEMBERS')`,
      [tripId, owner],
    );
    await pool.query(
      `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at)
       VALUES($1,$3,$4,'OWNER',clock_timestamp()-interval '1 minute'),
         ($2,$3,$5,'MEMBER',clock_timestamp()-interval '1 minute')`,
      [randomUUID(), randomUUID(), tripId, owner, member],
    );
    for (const [position, id] of activityIds.entries()) {
      await pool.query(
        `INSERT INTO activities(id,trip_id,title,starts_at,ends_at,position,created_by_user_id)
         VALUES($1,$2,'Occurrence',date_trunc('day',clock_timestamp())+interval '2 hours',
           date_trunc('day',clock_timestamp())+interval '3 hours',$3,$4)`,
        [id, tripId, position, owner],
      );
    }
    const planDate = (
      await pool.query<{ plan_date: string }>(
        `SELECT to_char(starts_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD') AS plan_date
         FROM activities WHERE id=$1`,
        [activityIds[0]],
      )
    ).rows[0]!.plan_date;
    return { tripId, owner, member, activityIds, planDate };
  }

  async function execute(work: Workspace, action: string, payload: Record<string, unknown>) {
    const version = (
      await pool.query<{ plan_version: number }>('SELECT plan_version FROM trips WHERE id=$1', [
        work.tripId,
      ])
    ).rows[0]!.plan_version;
    const input: DresscodeInput = {
      action,
      actorUserId: work.owner,
      tripId: work.tripId,
      operationId: randomUUID(),
      correlationId: randomUUID(),
      payload: { expected_plan_version: version, ...payload },
    };
    return workflow.execute(input);
  }

  async function proposal(
    work: Workspace,
    scope: Record<string, unknown>,
    attribute: Attribute = 'COLOR',
  ) {
    const result = await execute(work, 'CREATE_PROPOSAL', {
      ...scope,
      title: 'Context regression',
      required_attributes: [attribute],
      questions: [
        {
          attribute,
          options: [
            {
              label: 'Quy ước cố định',
              value:
                attribute === 'COLOR'
                  ? { mode: 'FIXED', primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' } }
                  : { mode: 'REQUIRED', name: 'Áo dài', accepted_variants: ['Truyền thống'] },
              media_ids: [],
            },
            {
              label: 'Phương án khác',
              value:
                attribute === 'COLOR'
                  ? { mode: 'FIXED', primary_color: { name_vi: 'Xanh', hex: '#0000FF' } }
                  : { mode: 'REQUIRED', name: 'Áo thun nhóm', accepted_variants: ['Áo thun'] },
              media_ids: [],
            },
          ],
        },
      ],
    });
    return String(result.proposal_id);
  }

  async function confirm(
    work: Workspace,
    scope: Record<string, unknown>,
    attribute: Attribute = 'COLOR',
  ) {
    const proposalId = await proposal(work, scope, attribute);
    const optionId = (
      await pool.query<{ id: string }>(
        `SELECT id FROM dresscode_v11_options
         WHERE proposal_id=$1 AND round_id IS NULL AND position=0`,
        [proposalId],
      )
    ).rows[0]!.id;
    const current = (
      await pool.query<{ scope_version: number }>(
        `SELECT d.scope_version FROM dresscode_v11_decisions d
         JOIN dresscode_v11_proposals p ON p.trip_id=d.trip_id AND p.scope_key=d.scope_key
         WHERE d.trip_id=$1 AND d.active AND p.id=$2`,
        [work.tripId, proposalId],
      )
    ).rows[0];
    const result = await execute(work, 'DECIDE', {
      proposal_id: proposalId,
      direct: true,
      expected_scope_version: current?.scope_version ?? 0,
      selections: { [attribute]: optionId },
    });
    return { proposalId, decisionId: String(result.id), optionId };
  }

  async function contextAudits(work: Workspace) {
    return (
      await pool.query<ContextAudit>(
        `SELECT id,to_version,details FROM trip_audit_logs
         WHERE trip_id=$1 AND action='DRESSCODE_V11_CONTEXT_CHANGED'
         ORDER BY occurred_at,id`,
        [work.tripId],
      )
    ).rows;
  }

  async function allowed(work: Workspace, sourceId: string) {
    return (
      await notices.get({
        tripId: work.tripId,
        sourceId,
        recipientUserId: work.member,
      })
    ).allowed;
  }

  async function change(
    work: Workspace,
    mutate: (client: QueryClient) => Promise<unknown>,
    options: { trip?: boolean; deletedActivityId?: string } = {},
  ) {
    return transaction(async (client) => {
      await client.query('SELECT id FROM trips WHERE id=$1 FOR UPDATE', [work.tripId]);
      const beforeDresscode = await captureDresscodeContext(client, work.tripId);
      await mutate(client);
      const version = (
        await client.query<{ plan_version: number }>(
          `UPDATE trips SET plan_version=plan_version+1,export_revision=export_revision+1
           WHERE id=$1 RETURNING plan_version`,
          [work.tripId],
        )
      ).rows[0]!.plan_version;
      const input = {
        tripId: work.tripId,
        actorUserId: work.owner,
        correlationId: randomUUID(),
        planVersion: version,
        beforeDresscode,
      };
      if (options.deletedActivityId)
        await syncDresscodeActivity(client, {
          ...input,
          activityId: options.deletedActivityId,
          kind: 'DELETED',
        });
      const affected = options.trip
        ? await syncDresscodeTripContext(client, input)
        : await syncTypedDresscodeContext(client, input);
      return { version, beforeDresscode, affected };
    });
  }

  it('writes no context notice when a title/time edit preserves effective attributes', async () => {
    const work = await workspace();
    await confirm(work, { scope_type: 'TRIP' });
    const same = await change(work, (client) =>
      client.query(
        `UPDATE activities SET title='Renamed',starts_at=starts_at+interval '1 day',
         ends_at=ends_at+interval '1 day' WHERE id=$1`,
        [work.activityIds[0]],
      ),
    );
    expect(same.affected).toEqual([]);
    expect(await contextAudits(work)).toEqual([]);
    expect(
      (await notices.get({ tripId: work.tripId, sourceVersion: same.version })).notifications,
    ).toEqual([]);
    const incomplete = await transaction((client) =>
      syncTypedDresscodeContext(client, {
        tripId: work.tripId,
        actorUserId: work.owner,
        correlationId: randomUUID(),
        planVersion: same.version,
      }),
    );
    expect(incomplete).toEqual([]);
    expect(await contextAudits(work)).toEqual([]);
  });

  it('audits the exact occurrence whose day movement changes its effective rule', async () => {
    const work = await workspace();
    const official = await confirm(work, { scope_type: 'DAY', plan_date: work.planDate });
    const result = await change(work, (client) =>
      client.query(
        `UPDATE activities SET starts_at=starts_at+interval '1 day',
         ends_at=ends_at+interval '1 day' WHERE id=$1`,
        [work.activityIds[0]],
      ),
    );
    expect(result.affected).toEqual([work.activityIds[0]]);
    const audits = await contextAudits(work);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      to_version: result.version,
      details: {
        schema_version: 2,
        effective_changed: true,
        affected_activity_ids: [work.activityIds[0]],
      },
    });
    const current = await transaction((client) => captureDresscodeContext(client, work.tripId));
    expect(result.beforeDresscode[work.activityIds[0]!]!.color.mode).toBe('FIXED');
    expect(current[work.activityIds[0]!]!.color.mode).toBe('UNSET');
    expect(current[work.activityIds[1]!]!.color.mode).toBe('FIXED');
    expect(
      (
        await pool.query<{ active: boolean }>(
          'SELECT active FROM dresscode_v11_decisions WHERE id=$1',
          [official.decisionId],
        )
      ).rows[0]!.active,
    ).toBe(true);
    const context = await notices.get({
      tripId: work.tripId,
      sourceVersion: result.version,
      changedIds: [],
    });
    expect(context.notifications).toMatchObject([
      {
        source_id: audits[0]!.id,
        type: 'DRESSCODE_CONTEXT_CHANGED',
        recipient_ids: [work.owner, work.member].sort(),
      },
    ]);
    expect(await allowed(work, audits[0]!.id)).toBe(true);
  });

  it('keeps DAY/SESSION subsets fixed when selected occurrences move outside their original scope', async () => {
    const work = await workspace();
    const [dayItem, sessionItem, unselected] = work.activityIds;
    await confirm(work, {
      scope_type: 'DAY',
      plan_date: work.planDate,
      selection_mode: 'SELECTED',
      activity_ids: [dayItem],
    });
    await confirm(
      work,
      {
        scope_type: 'SESSION',
        plan_date: work.planDate,
        session: 'MORNING',
        selection_mode: 'SELECTED',
        activity_ids: [sessionItem],
      },
      'GARMENT',
    );
    const result = await change(work, async (client) => {
      await client.query(
        `UPDATE activities SET starts_at=starts_at+interval '1 day',
         ends_at=ends_at+interval '1 day' WHERE id=$1`,
        [dayItem],
      );
      await client.query(
        `UPDATE activities SET starts_at=starts_at+interval '6 hours',
         ends_at=ends_at+interval '6 hours' WHERE id=$1`,
        [sessionItem],
      );
      await client.query("UPDATE activities SET title='Unselected item' WHERE id=$1", [unselected]);
    });
    expect(result.affected).toEqual([dayItem, sessionItem].sort());
    const after = await transaction((client) => captureDresscodeContext(client, work.tripId));
    expect(result.beforeDresscode[dayItem!]!.color.mode).toBe('FIXED');
    expect(result.beforeDresscode[sessionItem!]!.garment.mode).toBe('REQUIRED');
    expect(after[dayItem!]!.color.mode).toBe('UNSET');
    expect(after[sessionItem!]!.garment.mode).toBe('UNSET');
    expect(after[unselected!]!.color.mode).toBe('UNSET');
    expect(after[unselected!]!.garment.mode).toBe('UNSET');
    const selections = (
      await pool.query<{ activity_ids: string[]; status: string }>(
        'SELECT activity_ids,status FROM dresscode_v11_proposals WHERE trip_id=$1',
        [work.tripId],
      )
    ).rows;
    expect(selections).toHaveLength(2);
    expect(selections.map((row) => row.activity_ids[0]).sort()).toEqual(
      [dayItem, sessionItem].sort(),
    );
    expect(selections.every((row) => row.status === 'CONFIRMED')).toBe(true);
    expect((await contextAudits(work))[0]!.details.affected_activity_ids).toEqual(result.affected);
  });

  it('synchronizes timezone changes through the Trip context helper without altering decisions', async () => {
    const work = await workspace();
    const official = await confirm(work, { scope_type: 'DAY', plan_date: work.planDate });
    const storedBefore = (
      await pool.query('SELECT * FROM dresscode_v11_decisions WHERE id=$1', [official.decisionId])
    ).rows[0];
    const result = await change(
      work,
      (client) =>
        client.query("UPDATE trips SET timezone='America/Los_Angeles' WHERE id=$1", [work.tripId]),
      { trip: true },
    );
    expect(result.affected).toEqual([work.tripId]);
    const audit = (await contextAudits(work))[0]!;
    expect(audit.details.affected_activity_ids).toEqual([...work.activityIds].sort());
    expect(
      (await pool.query('SELECT * FROM dresscode_v11_decisions WHERE id=$1', [official.decisionId]))
        .rows[0],
    ).toEqual(storedBefore);
    expect(
      (await notices.get({ tripId: work.tripId, sourceVersion: result.version })).notifications,
    ).toMatchObject([{ source_id: audit.id, type: 'DRESSCODE_CONTEXT_CHANGED' }]);
  });

  it('preserves deleted ACTIVITY decision, option and vote history while cancelling active workflow', async () => {
    const work = await workspace();
    const activityId = work.activityIds[0]!;
    const scope = { scope_type: 'ACTIVITY', target_id: activityId };
    const official = await confirm(work, scope);
    const draftId = await proposal(work, { ...scope, base_decision_id: official.decisionId });
    const opened = await execute(work, 'OPEN_POLL', {
      proposal_id: draftId,
      closes_at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const pollId = String(opened.poll_id);
    const votedOption = (
      await pool.query<{ id: string }>(
        'SELECT id FROM dresscode_v11_options WHERE round_id=$1 AND position=0',
        [pollId],
      )
    ).rows[0]!.id;
    await execute(work, 'VOTE', {
      poll_id: pollId,
      answers: [{ attribute: 'COLOR', option_id: votedOption }],
    });
    const savedDecision = (
      await pool.query('SELECT * FROM dresscode_v11_decisions WHERE id=$1', [official.decisionId])
    ).rows[0]!;
    const savedOptions = (
      await pool.query('SELECT * FROM dresscode_v11_options WHERE trip_id=$1 ORDER BY id', [
        work.tripId,
      ])
    ).rows;
    const savedVotes = (
      await pool.query('SELECT * FROM dresscode_v11_votes WHERE poll_id=$1', [pollId])
    ).rows;
    const result = await change(
      work,
      (client) => client.query('DELETE FROM activities WHERE id=$1', [activityId]),
      { deletedActivityId: activityId },
    );
    expect(result.affected).toEqual([activityId]);
    const afterDecision = (
      await pool.query('SELECT * FROM dresscode_v11_decisions WHERE id=$1', [official.decisionId])
    ).rows[0]!;
    expect(afterDecision).toEqual({
      ...savedDecision,
      active: false,
      ended_at: expect.any(Date),
    });
    expect(
      (
        await pool.query('SELECT * FROM dresscode_v11_options WHERE trip_id=$1 ORDER BY id', [
          work.tripId,
        ])
      ).rows,
    ).toEqual(savedOptions);
    expect(
      (await pool.query('SELECT * FROM dresscode_v11_votes WHERE poll_id=$1', [pollId])).rows,
    ).toEqual(savedVotes);
    expect(
      (
        await pool.query<{ status: string }>(
          'SELECT status FROM dresscode_v11_proposals WHERE trip_id=$1',
          [work.tripId],
        )
      ).rows.every((row) => row.status === 'CANCELLED'),
    ).toBe(true);
    expect(
      (
        await pool.query<{ status: string }>(
          'SELECT status FROM dresscode_v11_rounds WHERE id=$1',
          [pollId],
        )
      ).rows[0]!.status,
    ).toBe('CANCELLED');
    const context = await notices.get({ tripId: work.tripId, sourceVersion: result.version });
    expect(context.notifications).toMatchObject([
      {
        source_id: (await contextAudits(work))[0]!.id,
        type: 'DRESSCODE_CONTEXT_CHANGED',
      },
    ]);
  });

  it('rolls context audit back together with a failed schedule mutation', async () => {
    const work = await workspace();
    await confirm(work, { scope_type: 'DAY', plan_date: work.planDate });
    const before = await transaction((client) => captureDresscodeContext(client, work.tripId));
    await expect(
      change(work, async (client) => {
        await client.query(
          `UPDATE activities SET starts_at=starts_at+interval '1 day',
         ends_at=ends_at+interval '1 day' WHERE id=$1`,
          [work.activityIds[0]],
        );
        // The outer transaction must also roll back the helper's audit after it is written.
        const changed = await syncTypedDresscodeContext(client, {
          tripId: work.tripId,
          actorUserId: work.owner,
          correlationId: randomUUID(),
          planVersion: 100,
          beforeDresscode: before,
        });
        expect(changed).toEqual([work.activityIds[0]]);
        throw new Error('ISOLATED_CONTEXT_ROLLBACK');
      }),
    ).rejects.toThrow('ISOLATED_CONTEXT_ROLLBACK');
    expect(await contextAudits(work)).toEqual([]);
    expect(await transaction((client) => captureDresscodeContext(client, work.tripId))).toEqual(
      before,
    );
  });

  it.each(['CONTEXT_CHANGED', 'SET_SESSION'])(
    'uses the committed Plan version for %s when transaction start times are reversed',
    async (action) => {
      const work = await workspace();
      const previous = randomUUID();
      const current = randomUUID();
      // now() is fixed at BEGIN. Pin the inversion in one statement so the test does
      // not depend on worker scheduling or elapsed time on the Docker host.
      await transaction(async (client) => {
        await client.query('UPDATE trips SET plan_version=3 WHERE id=$1', [work.tripId]);
        await client.query(
          `INSERT INTO trip_audit_logs(id,trip_id,actor_user_id,action,entity_type,entity_id,
             from_version,to_version,details,correlation_id,occurred_at)
           VALUES ($1,$3,$4,$5,'DRESS_CODE',$6,1,2,$7,$8,now()),
                  ($2,$3,$4,$5,'DRESS_CODE',$6,2,3,$7,$9,now()-interval '1 second')`,
          [
            previous,
            current,
            work.tripId,
            work.owner,
            'DRESSCODE_V11_' + action,
            action === 'SET_SESSION' ? work.activityIds[0] : work.tripId,
            JSON.stringify({ schema_version: 2, effective_changed: true }),
            randomUUID(),
            randomUUID(),
          ],
        );
      });
      const latest = await notices.get({ tripId: work.tripId, sourceVersion: 3 });
      expect(latest.notifications).toMatchObject([{ source_id: current }]);
      expect(latest.cancelled_source_ids).toEqual([previous]);
      expect(await allowed(work, current)).toBe(true);
      expect(await allowed(work, previous)).toBe(false);
    },
  );

  it.each(['context', 'decision', 'session'])(
    'retires a delayed context notice after a later meaningful %s change',
    async (next) => {
      const work = await workspace();
      await confirm(work, {
        scope_type: 'SESSION',
        plan_date: work.planDate,
        session: 'MORNING',
      });
      const first = await change(work, (client) =>
        client.query(
          `UPDATE activities SET starts_at=starts_at+interval '6 hours',
         ends_at=ends_at+interval '6 hours' WHERE id=$1`,
          [work.activityIds[0]],
        ),
      );
      const oldSource = (await contextAudits(work))[0]!.id;
      expect(await allowed(work, oldSource)).toBe(true);

      if (next === 'context') {
        await change(work, (client) =>
          client.query(
            `UPDATE activities SET starts_at=starts_at-interval '6 hours',
           ends_at=ends_at-interval '6 hours' WHERE id=$1`,
            [work.activityIds[0]],
          ),
        );
      } else if (next === 'decision') {
        await confirm(work, { scope_type: 'TRIP' }, 'GARMENT');
      } else {
        const sameEffective = await execute(work, 'SET_SESSION', {
          activity_id: work.activityIds[0],
          session: 'AFTERNOON',
        });
        expect(sameEffective.effective_changed).toBe(false);
        expect(await allowed(work, oldSource)).toBe(true);
        const changed = await execute(work, 'SET_SESSION', {
          activity_id: work.activityIds[0],
          session: 'MORNING',
        });
        expect(changed.effective_changed).toBe(true);
      }
      expect(await allowed(work, oldSource)).toBe(false);
      const delayed = await notices.get({ tripId: work.tripId, sourceVersion: first.version });
      expect(delayed.notifications).toEqual([]);
      expect(delayed.cancelled_source_ids).toContain(oldSource);
    },
  );
});
