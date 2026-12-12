import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withIsolatedTripDatabase } from './dresscode-v11-test-database.mjs';
import { migrate } from './migrations.mjs';

const color = { mode: 'FIXED', primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' } };
const garment = { mode: 'REQUIRED', name: 'Áo dài', accepted_variants: [] };
const free = { mode: 'FREE' };
const rejected = (promise) => assert.rejects(promise, (error) => error.code === '23514');

test(
  'V015 FREE garment choices preserve history and POLL evidence',
  { timeout: 120_000 },
  async (t) => {
    await withIsolatedTripDatabase(
      async ({ client, connectionString, files: allFiles }) => {
        const files = allFiles.slice(0, allFiles.findIndex((file) => file.version === 'V015') + 1);
        assert.equal(files.at(-1).version, 'V015');
        async function workspace(attributes) {
          const tripId = randomUUID(),
            ownerId = randomUUID(),
            memberId = randomUUID();
          await client.query(
            `INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id)
         VALUES($1,'Isolated V015 choices',clock_timestamp(),
           clock_timestamp()+interval '3 days','Asia/Ho_Chi_Minh',$2)`,
            [tripId, ownerId],
          );
          await client.query(
            `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at)
         VALUES($1,$2,$3,'OWNER',clock_timestamp())`,
            [memberId, tripId, ownerId],
          );
          const proposal = (
            await client.query(
              `INSERT INTO dresscode_v11_proposals(trip_id,scope_type,scope_key,title,required_attributes,created_by)
         VALUES($1,'TRIP','TRIP','Garment choices',$2,$3) RETURNING id`,
              [tripId, attributes, ownerId],
            )
          ).rows[0].id;
          return { tripId, ownerId, memberId, proposal };
        }
        async function round(work, attributes) {
          return (
            await client.query(
              `INSERT INTO dresscode_v11_rounds(trip_id,proposal_id,round_number,attributes,closes_at,opened_by)
         VALUES($1,$2,1,$3,clock_timestamp()+interval '1 hour',$4) RETURNING id`,
              [work.tripId, work.proposal, attributes, work.ownerId],
            )
          ).rows[0].id;
        }
        async function option(work, pollId, attribute, value, position = 0) {
          return (
            await client.query(
              `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,label,value,position,created_by)
         VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8) RETURNING id`,
              [
                work.tripId,
                work.proposal,
                pollId,
                attribute,
                `${attribute} ${position}`,
                JSON.stringify(value),
                position,
                work.ownerId,
              ],
            )
          ).rows[0].id;
        }
        async function vote(work, pollId, attribute, optionId) {
          await client.query(
            `INSERT INTO dresscode_v11_votes(poll_id,trip_id,proposal_id,attribute,member_id,option_id)
         VALUES($1,$2,$3,$4,$5,$6)`,
            [pollId, work.tripId, work.proposal, attribute, work.memberId, optionId],
          );
        }
        async function snapshot() {
          const result = [];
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
            result.push(rows.rows.map((row) => row.item));
          }
          return result;
        }
        const scopeSnapshot = {
          scope_type: 'TRIP',
          scope_key: 'TRIP',
          target_id: null,
          plan_date: null,
          session: null,
          selection_mode: 'ALL',
          activity_ids: [],
        };
        async function decision(work, attributes) {
          return (
            await client.query(
              `INSERT INTO dresscode_v11_decisions(trip_id,proposal_id,scope_key,scope_version,attributes,snapshot,decided_by)
         VALUES($1,$2,'TRIP',1,$3::jsonb,$4::jsonb,$5) RETURNING attributes`,
              [
                work.tripId,
                work.proposal,
                JSON.stringify(attributes),
                JSON.stringify(scopeSnapshot),
                work.ownerId,
              ],
            )
          ).rows[0].attributes;
        }

        const historic = await workspace(['COLOR', 'GARMENT']);
        const historicPoll = await round(historic, ['COLOR', 'GARMENT']);
        const historicColor = await option(historic, historicPoll, 'COLOR', color);
        await option(historic, historicPoll, 'GARMENT', garment);
        await vote(historic, historicPoll, 'COLOR', historicColor);
        const official = await workspace(['GARMENT']);
        await decision(official, {
          GARMENT: {
            rule: garment,
            provenance: { origin: 'DIRECT', confirmed_by: official.ownerId },
          },
        });
        await client.query("UPDATE dresscode_v11_proposals SET status='CONFIRMED' WHERE id=$1", [
          official.proposal,
        ]);

        await t.test(
          'upgrade and migration replay leave old partial votes and official decisions unchanged',
          async () => {
            const before = await snapshot();
            assert.equal((await migrate('trip', connectionString, files)).at(-1), 'V015');
            assert.deepEqual(await snapshot(), before);
            assert.equal((await migrate('trip', connectionString, files)).at(-1), 'V015');
            assert.deepEqual(await snapshot(), before);
          },
        );

        await t.test(
          'FREE publishes from a draft and wins as immutable POLL evidence',
          async () => {
            const work = await workspace(['GARMENT']);
            const freeOption = await option(work, null, 'GARMENT', free, 1);
            const pollId = await round(work, ['GARMENT']);
            await option(work, pollId, 'GARMENT', garment);
            await client.query('UPDATE dresscode_v11_options SET round_id=$2 WHERE id=$1', [
              freeOption,
              pollId,
            ]);
            await vote(work, pollId, 'GARMENT', freeOption);
            await rejected(
              client.query('UPDATE dresscode_v11_options SET value=$2::jsonb WHERE id=$1', [
                freeOption,
                JSON.stringify(garment),
              ]),
            );
            const results = {
              GARMENT: { poll_id: pollId, total_votes: 1, winning_option_ids: [freeOption] },
            };
            await client.query(
              `UPDATE dresscode_v11_rounds SET status='CLOSED',cutoff_at=clock_timestamp(),results=$2::jsonb WHERE id=$1`,
              [pollId, JSON.stringify(results)],
            );
            await client.query(
              `UPDATE dresscode_v11_proposals SET status='CLOSED',ready_results=$2::jsonb WHERE id=$1`,
              [work.proposal, JSON.stringify(results)],
            );
            const attributes = {
              GARMENT: {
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

        await t.test(
          'new garment FREE is accepted while COLOR FREE, INHERIT and RECOMMENDED stay restricted',
          async () => {
            for (const [attribute, value] of [
              ['COLOR', free],
              ['COLOR', { mode: 'INHERIT' }],
              ['GARMENT', { mode: 'INHERIT' }],
              ['GARMENT', { mode: 'RECOMMENDED', name: 'Sơ mi', accepted_variants: [] }],
            ]) {
              const work = await workspace([attribute]);
              const pollId = await round(work, [attribute]);
              await rejected(option(work, pollId, attribute, value));
            }
            const work = await workspace(['GARMENT']);
            const pollId = await round(work, ['GARMENT']);
            const optionId = await option(work, pollId, 'GARMENT', free);
            assert.deepEqual(
              (
                await client.query('SELECT value FROM dresscode_v11_options WHERE id=$1', [
                  optionId,
                ])
              ).rows[0].value,
              free,
            );
          },
        );
      },
      { throughVersion: 'V014' },
    );
  },
);
