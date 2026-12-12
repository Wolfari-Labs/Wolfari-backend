import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withIsolatedTripDatabase } from './dresscode-v11-test-database.mjs';
import { migrate } from './migrations.mjs';

const fixed = { mode: 'FIXED', primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' } };
const free = { mode: 'FREE' };

test(
  'V018 FREE color choices preserve stored history and ballot locks',
  { timeout: 120_000 },
  async (t) => {
    await withIsolatedTripDatabase(
      async ({ client, connectionString, files: allFiles }) => {
        const files = allFiles.slice(0, allFiles.findIndex((file) => file.version === 'V018') + 1);
        async function workspace() {
          const tripId = randomUUID(),
            ownerId = randomUUID(),
            memberId = randomUUID();
          await client.query(
            `INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id)
         VALUES($1,'Isolated V018 choices',clock_timestamp(),
           clock_timestamp()+interval '3 days','Asia/Ho_Chi_Minh',$2)`,
            [tripId, ownerId],
          );
          await client.query(
            `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at)
         VALUES($1,$2,$3,'OWNER',clock_timestamp())`,
            [memberId, tripId, ownerId],
          );
          const proposalId = (
            await client.query(
              `INSERT INTO dresscode_v11_proposals(trip_id,scope_type,scope_key,title,required_attributes,created_by)
         VALUES($1,'TRIP','TRIP','Color choices',ARRAY['COLOR'],$2) RETURNING id`,
              [tripId, ownerId],
            )
          ).rows[0].id;
          return { tripId, ownerId, memberId, proposalId };
        }
        async function round(work) {
          return (
            await client.query(
              `INSERT INTO dresscode_v11_rounds(trip_id,proposal_id,round_number,attributes,closes_at,opened_by)
         VALUES($1,$2,1,ARRAY['COLOR'],clock_timestamp()+interval '1 hour',$3) RETURNING id`,
              [work.tripId, work.proposalId, work.ownerId],
            )
          ).rows[0].id;
        }
        async function option(work, roundId, value, position = 0) {
          return (
            await client.query(
              `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,label,value,position,created_by)
         VALUES($1,$2,$3,'COLOR',$4,$5::jsonb,$6,$7) RETURNING id`,
              [
                work.tripId,
                work.proposalId,
                roundId,
                value.mode,
                JSON.stringify(value),
                position,
                work.ownerId,
              ],
            )
          ).rows[0].id;
        }
        async function vote(work, roundId, optionId) {
          await client.query(
            `INSERT INTO dresscode_v11_votes(poll_id,trip_id,proposal_id,attribute,member_id,option_id)
         VALUES($1,$2,$3,'COLOR',$4,$5)`,
            [roundId, work.tripId, work.proposalId, work.memberId, optionId],
          );
        }
        async function decision(work, attributes) {
          const snapshot = {
            scope_type: 'TRIP',
            scope_key: 'TRIP',
            target_id: null,
            plan_date: null,
            session: null,
            selection_mode: 'ALL',
            activity_ids: [],
          };
          return (
            await client.query(
              `INSERT INTO dresscode_v11_decisions(trip_id,proposal_id,scope_key,scope_version,attributes,snapshot,decided_by)
         VALUES($1,$2,'TRIP',1,$3::jsonb,$4::jsonb,$5) RETURNING attributes`,
              [
                work.tripId,
                work.proposalId,
                JSON.stringify(attributes),
                JSON.stringify(snapshot),
                work.ownerId,
              ],
            )
          ).rows[0].attributes;
        }
        async function snapshot() {
          const content = [];
          for (const table of [
            'dresscode_v11_proposals',
            'dresscode_v11_rounds',
            'dresscode_v11_options',
            'dresscode_v11_votes',
            'dresscode_v11_decisions',
          ]) {
            const rows = await client.query(
              `SELECT to_jsonb(item) AS item FROM ${table} item ORDER BY to_jsonb(item)::text`,
            );
            content.push(rows.rows.map((row) => row.item));
          }
          return content;
        }
        const historic = await workspace();
        const historicRound = await round(historic);
        await vote(historic, historicRound, await option(historic, historicRound, fixed));
        const official = await workspace();
        await decision(official, {
          COLOR: { rule: fixed, provenance: { origin: 'DIRECT', confirmed_by: official.ownerId } },
        });

        await t.test('upgrade and replay preserve existing votes and decisions', async () => {
          const before = await snapshot();
          assert.equal((await migrate('trip', connectionString, files)).at(-1), 'V018');
          assert.deepEqual(await snapshot(), before);
          assert.equal((await migrate('trip', connectionString, files)).at(-1), 'V018');
          assert.deepEqual(await snapshot(), before);
        });
        await t.test(
          'publishes a draft FREE color and keeps its winning POLL provenance immutable',
          async () => {
            const work = await workspace();
            const freeOption = await option(work, null, free, 1);
            const pollId = await round(work);
            await option(work, pollId, fixed);
            await client.query('UPDATE dresscode_v11_options SET round_id=$2 WHERE id=$1', [
              freeOption,
              pollId,
            ]);
            await vote(work, pollId, freeOption);
            await assert.rejects(
              client.query('UPDATE dresscode_v11_options SET value=$2::jsonb WHERE id=$1', [
                freeOption,
                JSON.stringify(fixed),
              ]),
              (error) => error.code === '23514',
            );
            const results = {
              COLOR: { poll_id: pollId, total_votes: 1, winning_option_ids: [freeOption] },
            };
            await client.query(
              `UPDATE dresscode_v11_rounds SET status='CLOSED',cutoff_at=clock_timestamp(),results=$2::jsonb WHERE id=$1`,
              [pollId, JSON.stringify(results)],
            );
            await client.query(
              `UPDATE dresscode_v11_proposals SET status='CLOSED',ready_results=$2::jsonb WHERE id=$1`,
              [work.proposalId, JSON.stringify(results)],
            );
            const attributes = {
              COLOR: {
                rule: free,
                provenance: {
                  origin: 'POLL',
                  confirmed_by: work.ownerId,
                  poll_id: pollId,
                  option_id: freeOption,
                },
              },
            };
            assert.deepEqual(await decision(work, attributes), attributes);
          },
        );
        await t.test('still rejects inherited colors in new polls', async () => {
          const work = await workspace();
          const pollId = await round(work);
          await assert.rejects(
            option(work, pollId, { mode: 'INHERIT' }),
            (error) => error.code === '23514',
          );
        });
      },
      { throughVersion: 'V017' },
    );
  },
);
