import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withIsolatedTripDatabase } from './dresscode-v11-test-database.mjs';
import { migrate } from './migrations.mjs';

const color = { mode: 'FIXED', primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' } };
const rejected = (promise) => assert.rejects(promise, (error) => error.code === '23514');

test(
  'V024 preserves cancelled ballot history and permits removing only inactive cancelled listings',
  { timeout: 120_000 },
  async () => {
    await withIsolatedTripDatabase(
      async ({ client, connectionString, files }) => {
        async function workspace() {
          const work = {
            tripId: randomUUID(),
            userId: randomUUID(),
            memberId: randomUUID(),
            proposalId: randomUUID(),
          };
          await client.query(
            `INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id)
             VALUES($1,'Isolated cancelled listing',clock_timestamp(),
               clock_timestamp()+interval '1 day','Asia/Ho_Chi_Minh',$2)`,
            [work.tripId, work.userId],
          );
          await client.query(
            `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at)
             VALUES($1,$2,$3,'OWNER',clock_timestamp()-interval '1 minute')`,
            [work.memberId, work.tripId, work.userId],
          );
          await client.query(
            `INSERT INTO dresscode_v11_proposals(id,trip_id,scope_type,scope_key,title,
              required_attributes,created_by)
             VALUES($1,$2,'TRIP','TRIP','Historical proposal',ARRAY['COLOR'],$3)`,
            [work.proposalId, work.tripId, work.userId],
          );
          return work;
        }
        async function ballot(work) {
          const roundId = (
            await client.query(
              `INSERT INTO dresscode_v11_rounds(trip_id,proposal_id,round_number,attributes,
                closes_at,opened_by)
               VALUES($1,$2,1,ARRAY['COLOR'],clock_timestamp()+interval '1 hour',$3)
               RETURNING id`,
              [work.tripId, work.proposalId, work.userId],
            )
          ).rows[0].id;
          const optionId = (
            await client.query(
              `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,
                label,value,position,created_by)
               VALUES($1,$2,$3,'COLOR','White',$4::jsonb,0,$5) RETURNING id`,
              [work.tripId, work.proposalId, roundId, JSON.stringify(color), work.userId],
            )
          ).rows[0].id;
          await client.query("UPDATE dresscode_v11_proposals SET status='VOTING' WHERE id=$1", [
            work.proposalId,
          ]);
          await client.query(
            `INSERT INTO dresscode_v11_votes(poll_id,trip_id,proposal_id,attribute,member_id,option_id)
             VALUES($1,$2,$3,'COLOR',$4,$5)`,
            [roundId, work.tripId, work.proposalId, work.memberId, optionId],
          );
          return { roundId, optionId };
        }
        const cancelled = await workspace();
        const cancelledBallot = await ballot(cancelled);
        await client.query(
          "UPDATE dresscode_v11_rounds SET status='CANCELLED',cutoff_at=clock_timestamp() WHERE id=$1",
          [cancelledBallot.roundId],
        );
        await client.query("UPDATE dresscode_v11_proposals SET status='CANCELLED' WHERE id=$1", [
          cancelled.proposalId,
        ]);
        const open = await workspace();
        await ballot(open);
        const official = await workspace();
        const decisionId = randomUUID();
        await client.query(
          `INSERT INTO dresscode_v11_decisions(id,trip_id,proposal_id,scope_key,scope_version,
            attributes,snapshot,coverage,decided_by)
           VALUES($1,$2,$3,'TRIP',1,$4::jsonb,$5::jsonb,'{}'::uuid[],$6)`,
          [
            decisionId,
            official.tripId,
            official.proposalId,
            JSON.stringify({
              COLOR: { rule: color, provenance: { origin: 'DIRECT' } },
            }),
            JSON.stringify({
              scope_type: 'TRIP',
              scope_key: 'TRIP',
              selection_mode: 'ALL',
              activity_ids: [],
              title: 'Historical proposal',
            }),
            official.userId,
          ],
        );
        await client.query("UPDATE dresscode_v11_proposals SET status='CONFIRMED' WHERE id=$1", [
          official.proposalId,
        ]);
        const tripIds = [cancelled.tripId, open.tripId, official.tripId];
        async function preserved() {
          const tables = [
            'dresscode_v11_proposals',
            'dresscode_v11_rounds',
            'dresscode_v11_options',
            'dresscode_v11_votes',
            'dresscode_v11_decisions',
          ];
          const result = {};
          for (const table of tables) {
            const expression =
              table === 'dresscode_v11_proposals'
                ? "to_jsonb(t)-ARRAY['deleted_at','deleted_by']"
                : 'to_jsonb(t)';
            result[table] = (
              await client.query(
                `SELECT ${expression} AS value FROM ${table} t WHERE trip_id=ANY($1::uuid[])
                 ORDER BY to_jsonb(t)::text`,
                [tripIds],
              )
            ).rows.map((row) => row.value);
          }
          return result;
        }
        const before = await preserved();
        await migrate('trip', connectionString, files);
        assert.ok(files.some((file) => file.version === 'V024'));
        assert.deepEqual(await preserved(), before);
        assert.deepEqual(
          (
            await client.query(
              `SELECT deleted_at,deleted_by FROM dresscode_v11_proposals
               WHERE trip_id=ANY($1::uuid[])`,
              [tripIds],
            )
          ).rows,
          tripIds.map(() => ({ deleted_at: null, deleted_by: null })),
        );
        const remove = (work) =>
          client.query(
            `UPDATE dresscode_v11_proposals SET deleted_at=clock_timestamp(),deleted_by=$2
             WHERE id=$1`,
            [work.proposalId, work.userId],
          );
        await rejected(remove(official));
        await rejected(remove(open));
        for (const work of [official, open]) {
          await client.query('BEGIN');
          await client.query("UPDATE dresscode_v11_proposals SET status='CANCELLED' WHERE id=$1", [
            work.proposalId,
          ]);
          await rejected(remove(work));
          await client.query('ROLLBACK');
        }
        await remove(cancelled);
        assert.deepEqual(await preserved(), before);
        const removed = (
          await client.query(
            'SELECT status,deleted_at,deleted_by FROM dresscode_v11_proposals WHERE id=$1',
            [cancelled.proposalId],
          )
        ).rows[0];
        assert.equal(removed.status, 'CANCELLED');
        assert.ok(removed.deleted_at);
        assert.equal(removed.deleted_by, cancelled.userId);
        await rejected(
          client.query(
            'UPDATE dresscode_v11_proposals SET deleted_at=NULL,deleted_by=NULL WHERE id=$1',
            [cancelled.proposalId],
          ),
        );
        await rejected(
          client.query('UPDATE dresscode_v11_proposals SET version=version+1 WHERE id=$1', [
            cancelled.proposalId,
          ]),
        );
        assert.deepEqual(
          await migrate('trip', connectionString, files),
          files.map((f) => f.version),
        );
        assert.deepEqual(await preserved(), before);
      },
      { throughVersion: 'V023' },
    );
  },
);
