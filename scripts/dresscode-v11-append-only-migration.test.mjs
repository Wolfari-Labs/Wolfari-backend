import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withIsolatedTripDatabase } from './dresscode-v11-test-database.mjs';
import { migrate } from './migrations.mjs';

const white = { mode: 'FIXED', primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' } };
const blue = { mode: 'FIXED', primary_color: { name_vi: 'Xanh', hex: '#0000FF' } };

test(
  'V023 preserves published ballots and permits only appending to live rounds',
  { timeout: 120_000 },
  async () => {
    await withIsolatedTripDatabase(
      async ({ client, connectionString, files }) => {
        async function workspace(voted) {
          const tripId = randomUUID(),
            ownerId = randomUUID(),
            memberId = randomUUID();
          await client.query(
            `INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id)
         VALUES($1,'Isolated append policy',clock_timestamp(),clock_timestamp()+interval '1 day',
           'Asia/Ho_Chi_Minh',$2)`,
            [tripId, ownerId],
          );
          await client.query(
            `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at)
         VALUES($1,$2,$3,'OWNER',clock_timestamp()-interval '1 minute')`,
            [memberId, tripId, ownerId],
          );
          const proposalId = (
            await client.query(
              `INSERT INTO dresscode_v11_proposals(trip_id,scope_type,scope_key,title,required_attributes,created_by)
         VALUES($1,'TRIP','TRIP','Published choices',ARRAY['COLOR'],$2) RETURNING id`,
              [tripId, ownerId],
            )
          ).rows[0].id;
          const roundId = (
            await client.query(
              `INSERT INTO dresscode_v11_rounds(trip_id,proposal_id,round_number,attributes,closes_at,opened_by)
         VALUES($1,$2,1,ARRAY['COLOR'],clock_timestamp()+interval '1 hour',$3) RETURNING id`,
              [tripId, proposalId, ownerId],
            )
          ).rows[0].id;
          const work = { tripId, ownerId, memberId, proposalId, roundId };
          const optionId = await addOption(work, white, 0);
          await client.query("UPDATE dresscode_v11_proposals SET status='VOTING' WHERE id=$1", [
            proposalId,
          ]);
          if (voted)
            await client.query(
              `INSERT INTO dresscode_v11_votes(poll_id,trip_id,proposal_id,attribute,member_id,option_id)
         VALUES($1,$2,$3,'COLOR',$4,$5)`,
              [roundId, tripId, proposalId, memberId, optionId],
            );
          return { ...work, optionId };
        }
        async function addOption(work, value, position) {
          return (
            await client.query(
              `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,label,value,position,created_by)
         VALUES($1,$2,$3,'COLOR',$4,$5::jsonb,$6,$7) RETURNING id`,
              [
                work.tripId,
                work.proposalId,
                work.roundId,
                `Choice ${position}`,
                JSON.stringify(value),
                position,
                work.ownerId,
              ],
            )
          ).rows[0].id;
        }
        async function snapshot() {
          const result = {};
          for (const table of [
            'trips',
            'dresscode_v11_proposals',
            'dresscode_v11_rounds',
            'dresscode_v11_options',
            'dresscode_v11_votes',
            'dresscode_v11_decisions',
          ]) {
            result[table] = (
              await client.query(
                `SELECT to_jsonb(t) AS value FROM ${table} t ORDER BY to_jsonb(t)::text`,
              )
            ).rows;
          }
          return result;
        }
        const zeroVotes = await workspace(false);
        const voted = await workspace(true);
        const before = await snapshot();
        const throughV023 = files.slice(0, files.findIndex((file) => file.version === 'V023') + 1);
        assert.equal((await migrate('trip', connectionString, throughV023)).at(-1), 'V023');
        assert.deepEqual(await snapshot(), before);
        assert.equal((await migrate('trip', connectionString, throughV023)).at(-1), 'V023');
        assert.deepEqual(await snapshot(), before);
        for (const work of [zeroVotes, voted]) {
          await assert.rejects(
            client.query('UPDATE dresscode_v11_options SET label=$2 WHERE id=$1', [
              work.optionId,
              'Changed',
            ]),
            (error) => error.code === '23514',
          );
          await assert.rejects(
            client.query('DELETE FROM dresscode_v11_options WHERE id=$1', [work.optionId]),
            (error) => error.code === '23514',
          );
          await assert.rejects(
            client.query('UPDATE dresscode_v11_proposals SET title=$2 WHERE id=$1', [
              work.proposalId,
              'Changed',
            ]),
            (error) => error.code === '23514',
          );
        }
        assert.deepEqual(await snapshot(), before);
        const appendedId = await addOption(voted, blue, 1);
        const appended = await snapshot();
        assert.deepEqual(appended.dresscode_v11_votes, before.dresscode_v11_votes);
        assert.deepEqual(appended.dresscode_v11_rounds, before.dresscode_v11_rounds);
        assert.equal(
          appended.dresscode_v11_options.length,
          before.dresscode_v11_options.length + 1,
        );
        await assert.rejects(
          client.query('DELETE FROM dresscode_v11_options WHERE id=$1', [appendedId]),
          (error) => error.code === '23514',
        );
        await client.query(
          "UPDATE dresscode_v11_rounds SET status='CANCELLED',cutoff_at=clock_timestamp() WHERE id=$1",
          [voted.roundId],
        );
        const closed = await snapshot();
        await assert.rejects(addOption(voted, blue, 2), (error) => error.code === '23514');
        assert.deepEqual(await snapshot(), closed);
      },
      { throughVersion: 'V022' },
    );
  },
);
