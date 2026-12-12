import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withIsolatedTripDatabase } from './dresscode-v11-test-database.mjs';
import { migrate } from './migrations.mjs';

const garment = { mode: 'REQUIRED', name: 'Áo dài', accepted_variants: [] };
const rejected = (promise) => assert.rejects(promise, (error) => error.code === '23514');

test(
  'V016 stable outfit references retain historical evidence and first-vote locks',
  { timeout: 120_000 },
  async (t) => {
    await withIsolatedTripDatabase(
      async ({ client, connectionString, files: allFiles }) => {
        const files = allFiles.slice(0, allFiles.findIndex((file) => file.version === 'V016') + 1);
        assert.equal(files.at(-1).version, 'V016');
        async function workspace() {
          const tripId = randomUUID(),
            ownerId = randomUUID(),
            memberId = randomUUID();
          await client.query(
            `INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id)
         VALUES($1,'Isolated outfit reference',clock_timestamp(),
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
         VALUES($1,'TRIP','TRIP','Reference proposal',ARRAY['GARMENT'],$2) RETURNING id`,
              [tripId, ownerId],
            )
          ).rows[0].id;
          return { tripId, ownerId, memberId, proposalId };
        }
        async function round(work) {
          return (
            await client.query(
              `INSERT INTO dresscode_v11_rounds(trip_id,proposal_id,round_number,attributes,closes_at,opened_by)
         VALUES($1,$2,1,ARRAY['GARMENT'],clock_timestamp()+interval '1 hour',$3) RETURNING id`,
              [work.tripId, work.proposalId, work.ownerId],
            )
          ).rows[0].id;
        }
        async function option(work, roundId, outfitId, value = garment) {
          return (
            await client.query(
              `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,label,value,position,created_by,outfit_id)
         VALUES($1,$2,$3,'GARMENT','Áo dài',$4::jsonb,0,$5,$6) RETURNING *`,
              [
                work.tripId,
                work.proposalId,
                roundId,
                JSON.stringify(value),
                work.ownerId,
                outfitId,
              ],
            )
          ).rows[0];
        }
        async function vote(work, roundId, optionId) {
          await client.query(
            `INSERT INTO dresscode_v11_votes(poll_id,trip_id,proposal_id,attribute,member_id,option_id)
         VALUES($1,$2,$3,'GARMENT',$4,$5)`,
            [roundId, work.tripId, work.proposalId, work.memberId, optionId],
          );
        }
        async function history() {
          const snapshots = [];
          for (const table of [
            'dresscode_v11_proposals',
            'dresscode_v11_rounds',
            'dresscode_v11_options',
            'dresscode_v11_votes',
          ]) {
            const rows = await client.query(
              `SELECT to_jsonb(item)-'outfit_id' AS item FROM ${table} item ORDER BY (to_jsonb(item)-'outfit_id')::text`,
            );
            snapshots.push(rows.rows.map((row) => row.item));
          }
          return snapshots;
        }
        const prior = await workspace();
        const priorRound = await round(prior);
        const priorOption = (
          await client.query(
            `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,label,value,position,created_by)
       VALUES($1,$2,$3,'GARMENT','Historical garment',$4::jsonb,0,$5) RETURNING id`,
            [prior.tripId, prior.proposalId, priorRound, JSON.stringify(garment), prior.ownerId],
          )
        ).rows[0].id;
        await vote(prior, priorRound, priorOption);

        await t.test(
          'upgrade adds a nullable reference without rewriting old options, votes or lock timestamps',
          async () => {
            const before = await history();
            assert.equal((await migrate('trip', connectionString, files)).at(-1), 'V016');
            assert.deepEqual(await history(), before);
            assert.equal(
              (
                await client.query('SELECT outfit_id FROM dresscode_v11_options WHERE id=$1', [
                  priorOption,
                ])
              ).rows[0].outfit_id,
              null,
            );
            assert.equal((await migrate('trip', connectionString, files)).at(-1), 'V016');
            assert.deepEqual(await history(), before);
          },
        );

        await t.test(
          'known garment references survive draft publication and cannot change after the first vote',
          async () => {
            const work = await workspace();
            const selected = await option(work, null, 'ao-dai');
            const roundId = await round(work);
            await client.query('UPDATE dresscode_v11_options SET round_id=$2 WHERE id=$1', [
              selected.id,
              roundId,
            ]);
            await vote(work, roundId, selected.id);
            await rejected(
              client.query('UPDATE dresscode_v11_options SET outfit_id=NULL WHERE id=$1', [
                selected.id,
              ]),
            );
            const stored = (
              await client.query(
                'SELECT outfit_id,value,media_ids FROM dresscode_v11_options WHERE id=$1',
                [selected.id],
              )
            ).rows[0];
            assert.deepEqual(stored, { outfit_id: 'ao-dai', value: garment, media_ids: [] });
          },
        );

        await t.test(
          'the database rejects unknown IDs, name mismatches and FREE references while allowing custom options',
          async () => {
            for (const [outfitId, value] of [
              ['unknown', garment],
              ['trekking', garment],
              ['ao-dai', { mode: 'FREE' }],
            ]) {
              const work = await workspace();
              await rejected(option(work, null, outfitId, value));
            }
            const work = await workspace();
            assert.equal(
              (
                await option(work, null, null, {
                  mode: 'REQUIRED',
                  name: 'Custom garment',
                  accepted_variants: [],
                })
              ).outfit_id,
              null,
            );
          },
        );
      },
      { throughVersion: 'V015' },
    );
  },
);
