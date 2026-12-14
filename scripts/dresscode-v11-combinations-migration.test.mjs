import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withIsolatedTripDatabase } from './dresscode-v11-test-database.mjs';
import { migrate } from './migrations.mjs';

test(
  'V019 preserves independent partial ballots and enforces atomic complete outfit rows',
  { timeout: 120_000 },
  async (t) => {
    await withIsolatedTripDatabase(
      async ({ client, connectionString, files }) => {
        const tripId = randomUUID(),
          userId = randomUUID(),
          memberId = randomUUID(),
          proposalId = randomUUID(),
          roundId = randomUUID();
        await client.query(
          `INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id)
      VALUES($1,'Isolated combination migration',clock_timestamp(),clock_timestamp()+interval '1 day','Asia/Ho_Chi_Minh',$2)`,
          [tripId, userId],
        );
        await client.query(
          `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at) VALUES($1,$2,$3,'OWNER',clock_timestamp())`,
          [memberId, tripId, userId],
        );
        await client.query(
          `INSERT INTO dresscode_v11_proposals(id,trip_id,scope_type,scope_key,title,required_attributes,created_by)
      VALUES($1,$2,'TRIP','TRIP','Historical independent ballot',ARRAY['COLOR','GARMENT'],$3)`,
          [proposalId, tripId, userId],
        );
        await client.query(
          `INSERT INTO dresscode_v11_rounds(id,trip_id,proposal_id,round_number,attributes,closes_at,opened_by)
      VALUES($1,$2,$3,1,ARRAY['COLOR','GARMENT'],clock_timestamp()+interval '1 hour',$4)`,
          [roundId, tripId, proposalId, userId],
        );
        const optionIds = {};
        for (const attribute of ['COLOR', 'GARMENT']) {
          optionIds[attribute] = (
            await client.query(
              `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,label,value,position,created_by)
        VALUES($1,$2,$3,$4,'Historical free','{"mode":"FREE"}',0,$5) RETURNING id`,
              [tripId, proposalId, roundId, attribute, userId],
            )
          ).rows[0].id;
        }
        await client.query(
          `INSERT INTO dresscode_v11_votes(poll_id,trip_id,proposal_id,attribute,member_id,option_id)
      VALUES($1,$2,$3,'COLOR',$4,$5)`,
          [roundId, tripId, proposalId, memberId, optionIds.COLOR],
        );
        async function snapshot() {
          const result = [];
          for (const table of [
            'dresscode_v11_proposals',
            'dresscode_v11_rounds',
            'dresscode_v11_options',
            'dresscode_v11_votes',
            'dresscode_v11_decisions',
          ])
            result.push(
              (
                await client.query(
                  `SELECT to_jsonb(row)-'combination_id' AS value FROM ${table} row ORDER BY to_jsonb(row)::text`,
                )
              ).rows,
            );
          return result;
        }
        await t.test(
          'upgrade and replay retain old options, partial answers, first-vote lock and results',
          async () => {
            const before = await snapshot();
            // V024 adds nullable deletion metadata. The existing proposal must remain active
            // and every field present before upgrading must survive unchanged.
            assert.equal(before[0].length, 1);
            Object.assign(before[0][0].value, { deleted_at: null, deleted_by: null });
            const expected = files.map((file) => file.version);
            assert.ok(expected.includes('V020'));
            assert.deepEqual(await migrate('trip', connectionString, files), expected);
            assert.deepEqual(await snapshot(), before);
            assert.deepEqual(await migrate('trip', connectionString, files), expected);
            assert.deepEqual(await snapshot(), before);
            assert.equal(
              (await client.query('SELECT combination_id FROM dresscode_v11_options')).rows.every(
                (row) => row.combination_id === null,
              ),
              true,
            );
          },
        );
        await t.test(
          'historical independent ballots can still complete a partial answer',
          async () => {
            const beforeLock = (
              await client.query('SELECT first_vote_at FROM dresscode_v11_rounds WHERE id=$1', [
                roundId,
              ])
            ).rows[0].first_vote_at;
            await client.query(
              `INSERT INTO dresscode_v11_votes(poll_id,trip_id,proposal_id,attribute,member_id,option_id)
        VALUES($1,$2,$3,'GARMENT',$4,$5)`,
              [roundId, tripId, proposalId, memberId, optionIds.GARMENT],
            );
            assert.equal(
              (await client.query('SELECT * FROM dresscode_v11_votes WHERE poll_id=$1', [roundId]))
                .rowCount,
              2,
            );
            assert.deepEqual(
              (
                await client.query('SELECT first_vote_at FROM dresscode_v11_rounds WHERE id=$1', [
                  roundId,
                ])
              ).rows[0].first_vote_at,
              beforeLock,
            );
          },
        );
        await t.test('a new half-pair rolls back and a complete pair commits', async () => {
          const pairedProposal = randomUUID(),
            combinationId = randomUUID();
          await client.query(
            `INSERT INTO dresscode_v11_proposals(id,trip_id,scope_type,scope_key,plan_date,title,required_attributes,created_by)
        VALUES($1,$2,'DAY','DAY:2026-12-10','2026-12-10','New paired draft',ARRAY['COLOR','GARMENT'],$3)`,
            [pairedProposal, tripId, userId],
          );
          async function insert(attribute) {
            await client.query(
              `INSERT INTO dresscode_v11_options(trip_id,proposal_id,attribute,label,value,position,created_by,combination_id)
          VALUES($1,$2,$3,'Free','{"mode":"FREE"}',0,$4,$5)`,
              [tripId, pairedProposal, attribute, userId, combinationId],
            );
          }
          await client.query('BEGIN');
          await insert('COLOR');
          await assert.rejects(client.query('COMMIT'), { code: '23514' });
          await client.query('ROLLBACK');
          assert.equal(
            (
              await client.query('SELECT * FROM dresscode_v11_options WHERE proposal_id=$1', [
                pairedProposal,
              ])
            ).rowCount,
            0,
          );
          await client.query('BEGIN');
          await insert('COLOR');
          await insert('GARMENT');
          await client.query('COMMIT');
          assert.equal(
            (
              await client.query('SELECT * FROM dresscode_v11_options WHERE combination_id=$1', [
                combinationId,
              ])
            ).rowCount,
            2,
          );
        });
      },
      { throughVersion: 'V018' },
    );
  },
);
