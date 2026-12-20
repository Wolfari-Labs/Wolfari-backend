import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg, { type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import { DresscodeNotificationContextService } from '../dresscode-notification-context';
import type { QueryClient } from '../trip-common';
import type { DresscodeInput } from './dresscode.service';
import type { Attribute, TypedRule } from './v11-domain';
import { typedDresscodeNotifications } from './v11-notifications';
import { DresscodeV11Service } from './v11.service';

type Workspace = {
  tripId: string;
  owner: string;
  member: string;
  memberId: string;
  activityId: string;
};
type DatabaseHarness = (
  run: (database: { connectionString: string }) => Promise<void>,
) => Promise<void>;

const white: TypedRule = {
  mode: 'FIXED',
  primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' },
};
const garment: TypedRule = {
  mode: 'REQUIRED',
  name: 'Áo dài',
  accepted_variants: ['Truyền thống', 'Cách tân'],
};

describe('typed Dresscode notification sources on isolated PostgreSQL', () => {
  let pool: pg.Pool;
  let workflow: DresscodeV11Service;
  let context: DresscodeNotificationContextService;
  let finishFixture: (() => void) | undefined;
  let fixtureTask: Promise<void> | undefined;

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
        withTransaction: <T>(work: (client: QueryClient) => Promise<T>) =>
          transaction((client) => work(client as unknown as QueryClient)),
      } as unknown as DatabaseProvider;
      workflow = new DresscodeV11Service(database);
      context = new DresscodeNotificationContextService(database);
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
    const memberId = randomUUID();
    const activityId = randomUUID();
    await pool.query(
      `INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id,plan_edit_policy)
       VALUES($1,'Isolated notification regression',clock_timestamp()-interval '1 day',
         clock_timestamp()+interval '3 days','Asia/Ho_Chi_Minh',$2,'ALL_MEMBERS')`,
      [tripId, owner],
    );
    await pool.query(
      `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at)
       VALUES($1,$3,$4,'OWNER',clock_timestamp()-interval '1 minute'),
         ($2,$3,$5,'MEMBER',clock_timestamp()-interval '1 minute')`,
      [randomUUID(), memberId, tripId, owner, member],
    );
    await pool.query(
      `INSERT INTO activities(id,trip_id,title,starts_at,ends_at,position,created_by_user_id)
       VALUES($1,$2,'Dresscode occurrence',date_trunc('day',clock_timestamp())+interval '2 hours',
         date_trunc('day',clock_timestamp())+interval '3 hours',0,$3)`,
      [activityId, tripId, owner],
    );
    return { tripId, owner, member, memberId, activityId };
  }

  async function execute(
    work: Workspace,
    action: string,
    payload: Record<string, unknown> = {},
    actorUserId = work.owner,
  ) {
    const version = (
      await pool.query<{ plan_version: number }>('SELECT plan_version FROM trips WHERE id=$1', [
        work.tripId,
      ])
    ).rows[0]!.plan_version;
    const input: DresscodeInput = {
      action,
      actorUserId,
      tripId: work.tripId,
      operationId: randomUUID(),
      correlationId: randomUUID(),
      payload: { expected_plan_version: version, ...payload },
    };
    return workflow.execute(input);
  }

  async function proposal(
    work: Workspace,
    attributes: Attribute[],
    scope: Record<string, unknown> = { scope_type: 'TRIP' },
  ) {
    const result = await execute(work, 'CREATE_PROPOSAL', {
      ...scope,
      title: 'Notification regression',
      required_attributes: attributes,
      questions: attributes.map((attribute) => ({
        attribute,
        options: [
          {
            label: `${attribute} fixed`,
            value: attribute === 'COLOR' ? white : garment,
            media_ids: [],
          },
          {
            label: `${attribute} alternative`,
            value:
              attribute === 'COLOR'
                ? { mode: 'FIXED', primary_color: { name_vi: 'Xanh', hex: '#0000FF' } }
                : { mode: 'REQUIRED', name: 'Áo thun nhóm', accepted_variants: ['Áo thun'] },
            media_ids: [],
          },
        ],
      })),
    });
    return String(result.proposal_id);
  }

  async function confirm(
    work: Workspace,
    attributes: Attribute[],
    scope: Record<string, unknown> = { scope_type: 'TRIP' },
  ) {
    const proposalId = await proposal(work, attributes, scope);
    const current = (
      await pool.query<{ scope_version: number }>(
        `SELECT d.scope_version FROM dresscode_v11_decisions d
         JOIN dresscode_v11_proposals p ON p.trip_id=d.trip_id AND p.scope_key=d.scope_key
         WHERE d.trip_id=$1 AND d.active AND p.id=$2`,
        [work.tripId, proposalId],
      )
    ).rows[0];
    const choices = (
      await pool.query<{ id: string; attribute: Attribute }>(
        `SELECT id,attribute FROM dresscode_v11_options
         WHERE proposal_id=$1 AND round_id IS NULL AND position=$2`,
        [proposalId, current ? 1 : 0],
      )
    ).rows;
    if (current) {
      const opened = await execute(work, 'OPEN_POLL', { proposal_id: proposalId });
      const pollId = String(opened.poll_id);
      const answers = choices.map((choice) => ({
        attribute: choice.attribute,
        option_id: choice.id,
      }));
      await execute(work, 'VOTE', { poll_id: pollId, answers });
      await execute(work, 'VOTE', { poll_id: pollId, answers }, work.member);
      // Expire this disposable fixture's poll; production deadline immutability is tested separately.
      await transaction(async (client) => {
        await client.query(
          'ALTER TABLE dresscode_v11_rounds DISABLE TRIGGER dresscode_v11_round_lifecycle',
        );
        // As in the poll lifecycle suite, preserve committed votes even after a VM clock step.
        await client.query(
          `UPDATE dresscode_v11_rounds r SET closes_at=date_trunc('milliseconds',
             greatest(clock_timestamp(),r.opened_at,
               (SELECT max(updated_at) FROM dresscode_v11_votes WHERE poll_id=r.id),
               (SELECT max(greatest(joined_at,left_at)) FROM trip_members WHERE trip_id=r.trip_id))
             + interval '60 milliseconds')
           WHERE r.id=$1 AND r.status='OPEN'`,
          [pollId],
        );
        await client.query(
          'ALTER TABLE dresscode_v11_rounds ENABLE TRIGGER dresscode_v11_round_lifecycle',
        );
      });
      // Wait after releasing the table lock, using the same database clock as DECIDE.
      await pool.query(
        `SELECT pg_sleep(greatest(0,extract(epoch FROM
           (closes_at-clock_timestamp())))::double precision+0.1)
         FROM dresscode_v11_rounds WHERE id=$1`,
        [pollId],
      );
      const deadline = await pool.query<{ reached: boolean }>(
        "SELECT clock_timestamp() >= closes_at AS reached FROM dresscode_v11_rounds WHERE id=$1 AND status='OPEN'",
        [pollId],
      );
      expect(deadline.rows[0]?.reached).toBe(true);
    }
    const result = await execute(work, 'DECIDE', {
      proposal_id: proposalId,
      direct: !current,
      expected_scope_version: current?.scope_version ?? 0,
      selections: Object.fromEntries(choices.map((choice) => [choice.attribute, choice.id])),
    });
    const sourceId = await auditSource(work, 'DECIDE', 'id', String(result.id));
    return {
      decisionId: String(result.id),
      sourceId,
      version: Number(result.plan_version),
    };
  }

  async function auditSource(
    work: Workspace,
    action: string,
    key: string,
    value: string,
  ): Promise<string> {
    const audit = (
      await pool.query<{ id: string }>(
        `SELECT id FROM trip_audit_logs WHERE trip_id=$1 AND action=$2
         AND details->>$3=$4 ORDER BY occurred_at DESC,id DESC LIMIT 1`,
        [work.tripId, `DRESSCODE_V11_${action}`, key, value],
      )
    ).rows[0];
    expect(audit).toBeDefined();
    return audit!.id;
  }

  async function allowed(work: Workspace, sourceId: string, recipient = work.member) {
    return (
      await context.get({
        tripId: work.tripId,
        sourceId,
        recipientUserId: recipient,
      })
    ).allowed;
  }

  async function openPoll(
    work: Workspace,
    { seconds = 3600, baseDecisionId }: { seconds?: number; baseDecisionId?: string } = {},
  ) {
    const proposalId = await proposal(work, ['COLOR'], {
      scope_type: 'TRIP',
      ...(baseDecisionId ? { base_decision_id: baseDecisionId } : {}),
    });
    const deadline = (
      await pool.query<{ deadline: Date }>(
        "SELECT clock_timestamp()+$1::double precision*interval '1 second' AS deadline",
        [seconds],
      )
    ).rows[0]!.deadline.toISOString();
    const result = await execute(work, 'OPEN_POLL', {
      proposal_id: proposalId,
      closes_at: deadline,
    });
    const pollId = String(result.poll_id);
    return {
      pollId,
      proposalId,
      sourceId: await auditSource(work, 'OPEN_POLL', 'poll_id', pollId),
      version: Number(result.plan_version),
    };
  }

  it('keeps unchanged attribute sources after aggregate replacement and retires only replaced sources', async () => {
    const work = await workspace();
    const initial = await confirm(work, ['COLOR', 'GARMENT']);
    const color = await confirm(work, ['COLOR'], {
      scope_type: 'TRIP',
      base_decision_id: initial.decisionId,
    });
    const active = (
      await pool.query<{
        id: string;
        attributes: Record<Attribute, { provenance: { source_decision_id: string } }>;
      }>('SELECT id,attributes FROM dresscode_v11_decisions WHERE trip_id=$1 AND active', [
        work.tripId,
      ])
    ).rows[0]!;
    expect(active.id).toBe(color.decisionId);
    expect(active.attributes.GARMENT.provenance.source_decision_id).toBe(initial.decisionId);
    expect(active.attributes.COLOR.provenance.source_decision_id).toBe(color.decisionId);
    expect(await allowed(work, initial.sourceId)).toBe(true);
    expect(await allowed(work, color.sourceId)).toBe(true);
    const delayed = await context.get({
      tripId: work.tripId,
      sourceVersion: initial.version,
      changedIds: [],
    });
    expect(delayed.notifications).toMatchObject([
      { source_id: initial.sourceId, type: 'DRESSCODE_CONFIRMED' },
    ]);
    expect(delayed.cancelled_source_ids).not.toContain(initial.sourceId);

    const replacement = await confirm(work, ['GARMENT'], {
      scope_type: 'TRIP',
      base_decision_id: color.decisionId,
    });
    expect(await allowed(work, initial.sourceId)).toBe(false);
    expect(await allowed(work, color.sourceId)).toBe(true);
    expect(await allowed(work, replacement.sourceId)).toBe(true);
    const latest = await transaction((client) =>
      typedDresscodeNotifications(
        client as unknown as QueryClient,
        work.tripId,
        replacement.version,
      ),
    );
    expect(latest.cancelled_source_ids).toContain(initial.sourceId);
    expect(latest.cancelled_source_ids).not.toContain(color.sourceId);
    expect(latest.notifications).toMatchObject([{ source_id: replacement.sourceId }]);
    expect(
      (await context.get({ tripId: work.tripId, sourceVersion: initial.version })).notifications,
    ).toEqual([]);
  });

  it('cancels a replacement draft without retiring the official decision or its notification', async () => {
    const work = await workspace();
    const official = await confirm(work, ['COLOR', 'GARMENT']);
    const draft = await proposal(work, ['COLOR'], {
      scope_type: 'TRIP',
      base_decision_id: official.decisionId,
    });
    const cancelled = await execute(work, 'CANCEL_PROPOSAL', { proposal_id: draft });
    expect(await allowed(work, official.sourceId)).toBe(true);
    const active = (
      await pool.query<{ id: string }>(
        'SELECT id FROM dresscode_v11_decisions WHERE trip_id=$1 AND active',
        [work.tripId],
      )
    ).rows;
    expect(active).toEqual([{ id: official.decisionId }]);
    const delayed = await context.get({
      tripId: work.tripId,
      sourceVersion: official.version,
    });
    expect(delayed.notifications.map((notice) => notice.source_id)).toContain(official.sourceId);
    const cancellation = await context.get({
      tripId: work.tripId,
      sourceVersion: Number(cancelled.plan_version),
    });
    expect(cancellation.notifications).toEqual([]);
    expect(cancellation.cancelled_source_ids).not.toContain(official.sourceId);
  });

  it('retires a confirmed source after cancelling its Dresscode without publishing a new confirmation', async () => {
    const work = await workspace();
    const official = await confirm(work, ['COLOR', 'GARMENT']);
    const proposalId = (
      await pool.query<{ proposal_id: string }>(
        'SELECT proposal_id FROM dresscode_v11_decisions WHERE id=$1',
        [official.decisionId],
      )
    ).rows[0]!.proposal_id;
    const cancelled = await execute(work, 'CANCEL_PROPOSAL', { proposal_id: proposalId });
    expect(await allowed(work, official.sourceId)).toBe(false);
    const cancellation = await context.get({
      tripId: work.tripId,
      sourceVersion: Number(cancelled.plan_version),
    });
    expect(cancellation.cancelled_source_ids).toContain(official.sourceId);
    expect(cancellation.notifications).toEqual([]);
    expect(
      (await context.get({ tripId: work.tripId, sourceVersion: official.version })).notifications,
    ).toEqual([]);
  });

  it('authorizes a newly joined current member for a still-open poll', async () => {
    const work = await workspace();
    const poll = await openPoll(work);
    const lateMember = randomUUID();
    await pool.query(
      `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at)
       VALUES($1,$2,$3,'MEMBER',clock_timestamp())`,
      [randomUUID(), work.tripId, lateMember],
    );
    expect(await allowed(work, poll.sourceId, lateMember)).toBe(true);
    const pending = await context.get({ tripId: work.tripId, sourceVersion: poll.version });
    expect(pending.notifications[0]!.recipient_ids).toContain(lateMember);
  });

  it('suppresses an expired poll before any command materializes its CLOSED state', async () => {
    const work = await workspace();
    const poll = await openPoll(work, { seconds: 2 });
    expect(await allowed(work, poll.sourceId)).toBe(true);
    expect(
      (await context.get({ tripId: work.tripId, sourceVersion: poll.version })).notifications,
    ).toMatchObject([{ source_id: poll.sourceId, type: 'DRESSCODE_POLL_OPENED' }]);
    await pool.query(
      `SELECT pg_sleep(greatest(0,extract(epoch FROM
        (closes_at-clock_timestamp())))::double precision+0.03)
       FROM dresscode_v11_rounds WHERE id=$1`,
      [poll.pollId],
    );
    expect(
      (
        await pool.query<{ status: string }>(
          'SELECT status FROM dresscode_v11_rounds WHERE id=$1',
          [poll.pollId],
        )
      ).rows[0]!.status,
    ).toBe('OPEN');
    expect(await allowed(work, poll.sourceId)).toBe(false);
    const expired = await context.get({ tripId: work.tripId, sourceVersion: poll.version });
    expect(expired.notifications).toEqual([]);
    expect(expired.cancelled_source_ids).toContain(poll.sourceId);
  });

  it.each(['CANCEL_POLL', 'CANCEL_PROPOSAL'])(
    'retires an opened-poll source after %s while retaining the official source',
    async (action) => {
      const work = await workspace();
      const official = await confirm(work, ['COLOR', 'GARMENT']);
      const poll = await openPoll(work, { baseDecisionId: official.decisionId });
      const result = await execute(
        work,
        action,
        action === 'CANCEL_POLL' ? { poll_id: poll.pollId } : { proposal_id: poll.proposalId },
      );
      expect(await allowed(work, poll.sourceId)).toBe(false);
      expect(await allowed(work, official.sourceId)).toBe(true);
      const cancelled = await context.get({
        tripId: work.tripId,
        sourceVersion: Number(result.plan_version),
      });
      expect(cancelled.cancelled_source_ids).toContain(poll.sourceId);
      expect(cancelled.cancelled_source_ids).not.toContain(official.sourceId);
      expect(cancelled.notifications).toEqual([]);
      expect(
        (await context.get({ tripId: work.tripId, sourceVersion: poll.version })).notifications,
      ).toEqual([]);
    },
  );

  it('uses current membership, join time and trip availability for final delivery authorization', async () => {
    const work = await workspace();
    const official = await confirm(work, ['COLOR']);
    const lateMember = randomUUID();
    await pool.query(
      `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at)
       VALUES($1,$2,$3,'MEMBER',clock_timestamp())`,
      [randomUUID(), work.tripId, lateMember],
    );
    expect(await allowed(work, official.sourceId, lateMember)).toBe(false);
    expect(await allowed(work, official.sourceId)).toBe(true);
    await pool.query(
      "UPDATE trip_members SET left_at=clock_timestamp(),left_reason='LEFT' WHERE id=$1",
      [work.memberId],
    );
    expect(await allowed(work, official.sourceId)).toBe(false);
    const delayed = await context.get({
      tripId: work.tripId,
      sourceVersion: official.version,
    });
    expect(delayed.notifications[0]!.recipient_ids).toEqual([work.owner]);
    await pool.query('UPDATE trips SET archived_at=clock_timestamp() WHERE id=$1', [work.tripId]);
    expect(await allowed(work, official.sourceId, work.owner)).toBe(false);
    expect(
      (await context.get({ tripId: work.tripId, sourceVersion: official.version })).notifications,
    ).toEqual([]);
  });

  it('retains the latest meaningful session source across a no-op and retires it after an effective change', async () => {
    const work = await workspace();
    const planDate = (
      await pool.query<{ plan_date: string }>(
        `SELECT to_char(starts_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD') AS plan_date
         FROM activities WHERE id=$1`,
        [work.activityId],
      )
    ).rows[0]!.plan_date;
    await confirm(work, ['COLOR'], {
      scope_type: 'SESSION',
      plan_date: planDate,
      session: 'MORNING',
    });
    const first = await execute(work, 'SET_SESSION', {
      activity_id: work.activityId,
      session: 'EVENING',
    });
    expect(first).toMatchObject({
      effective_changed: true,
      affected_activity_ids: [work.activityId],
    });
    const firstSource = await auditSource(work, 'SET_SESSION', 'id', work.activityId);
    expect(await allowed(work, firstSource)).toBe(true);
    expect(
      (await context.get({ tripId: work.tripId, sourceVersion: Number(first.plan_version) }))
        .notifications,
    ).toMatchObject([{ source_id: firstSource, type: 'DRESSCODE_CONTEXT_CHANGED' }]);
    const noOp = await execute(work, 'SET_SESSION', {
      activity_id: work.activityId,
      session: 'EVENING',
    });
    const noOpSource = await auditSource(work, 'SET_SESSION', 'id', work.activityId);
    expect(noOp).toMatchObject({
      effective_changed: false,
      affected_activity_ids: [],
      plan_version: first.plan_version,
      export_revision: first.export_revision,
    });
    expect(await allowed(work, noOpSource)).toBe(false);
    expect(await allowed(work, firstSource)).toBe(true);
    const second = await execute(work, 'SET_SESSION', {
      activity_id: work.activityId,
      session: 'MORNING',
    });
    expect(second).toMatchObject({
      effective_changed: true,
      affected_activity_ids: [work.activityId],
    });
    const secondSource = await auditSource(work, 'SET_SESSION', 'id', work.activityId);
    expect(secondSource).not.toBe(firstSource);
    expect(await allowed(work, firstSource)).toBe(false);
    expect(await allowed(work, secondSource)).toBe(true);
    const latest = await context.get({
      tripId: work.tripId,
      sourceVersion: Number(second.plan_version),
    });
    expect(latest.cancelled_source_ids).toContain(firstSource);
    expect(latest.notifications).toMatchObject([{ source_id: secondSource }]);
  });

  it('does not publish a session notice when no effective Dresscode changes', async () => {
    const work = await workspace();
    const result = await execute(work, 'SET_SESSION', {
      activity_id: work.activityId,
      session: 'MORNING',
    });
    const source = await auditSource(work, 'SET_SESSION', 'id', work.activityId);
    expect(result).toMatchObject({ effective_changed: false, affected_activity_ids: [] });
    expect(await allowed(work, source)).toBe(false);
    const notices = await context.get({
      tripId: work.tripId,
      sourceVersion: Number(result.plan_version),
    });
    expect(notices.notifications).toEqual([]);
  });
});
