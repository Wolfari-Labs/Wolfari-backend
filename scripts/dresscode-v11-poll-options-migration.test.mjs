import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withIsolatedTripDatabase } from './dresscode-v11-test-database.mjs';
import { migrate } from './migrations.mjs';

const color = { mode: 'FIXED', primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' } };
const garment = { mode: 'REQUIRED', name: 'Áo dài', accepted_variants: [] };
const historicalRules = [
  ['COLOR', { mode: 'FREE' }],
  ['COLOR', { mode: 'INHERIT' }],
  ['GARMENT', { mode: 'FREE' }],
  ['GARMENT', { mode: 'INHERIT' }],
  ['GARMENT', { mode: 'RECOMMENDED', name: 'Sơ mi', accepted_variants: ['Tay dài'] }],
];
const rejected = (promise) => assert.rejects(promise, (error) => error.code === '23514');

test(
  'V014 concrete poll options and optional garment variants on isolated PostgreSQL',
  { timeout: 120_000 },
  async (t) => {
    await withIsolatedTripDatabase(
      async ({ client, connectionString, files: allFiles }) => {
        const files = allFiles.slice(0, allFiles.findIndex((file) => file.version === 'V014') + 1);
        assert.equal(files.at(-1).version, 'V014');

        async function workspace(attribute) {
          const tripId = randomUUID(),
            ownerId = randomUUID(),
            memberId = randomUUID();
          await client.query(
            `INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id)
           VALUES($1,'Isolated V014 poll choices',clock_timestamp(),
             clock_timestamp()+interval '3 days','Asia/Ho_Chi_Minh',$2)`,
            [tripId, ownerId],
          );
          await client.query(
            `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at)
           VALUES($1,$2,$3,'OWNER',clock_timestamp())`,
            [memberId, tripId, ownerId],
          );
          const proposed = (
            await client.query(
              `INSERT INTO dresscode_v11_proposals(trip_id,scope_type,scope_key,title,
              required_attributes,created_by)
             VALUES($1,'TRIP','TRIP','Poll choices',ARRAY[$2]::text[],$3) RETURNING id`,
              [tripId, attribute, ownerId],
            )
          ).rows[0].id;
          return { tripId, ownerId, memberId, proposed, attribute };
        }

        async function round(work) {
          return (
            await client.query(
              `INSERT INTO dresscode_v11_rounds(trip_id,proposal_id,round_number,attributes,
              closes_at,opened_by)
             VALUES($1,$2,1,ARRAY[$3]::text[],clock_timestamp()+interval '1 hour',$4)
             RETURNING id`,
              [work.tripId, work.proposed, work.attribute, work.ownerId],
            )
          ).rows[0].id;
        }

        async function option(work, pollId, value, position = 0) {
          return (
            await client.query(
              `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,label,
              value,position,created_by)
             VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8) RETURNING id`,
              [
                work.tripId,
                work.proposed,
                pollId,
                work.attribute,
                `Choice ${position}`,
                JSON.stringify(value),
                position,
                work.ownerId,
              ],
            )
          ).rows[0].id;
        }

        async function voteAndConfirm(work, pollId, optionId, value) {
          await client.query(
            `INSERT INTO dresscode_v11_votes(poll_id,trip_id,proposal_id,attribute,member_id,option_id)
           VALUES($1,$2,$3,$4,$5,$6)`,
            [pollId, work.tripId, work.proposed, work.attribute, work.memberId, optionId],
          );
          const results = {
            [work.attribute]: { poll_id: pollId, total_votes: 1, winning_option_ids: [optionId] },
          };
          await client.query(
            `UPDATE dresscode_v11_rounds SET status='CLOSED',cutoff_at=clock_timestamp(),
            results=$2::jsonb WHERE id=$1`,
            [pollId, JSON.stringify(results)],
          );
          await client.query(
            `UPDATE dresscode_v11_proposals SET status='CLOSED',ready_results=$2::jsonb WHERE id=$1`,
            [work.proposed, JSON.stringify(results)],
          );
          const decisionId = randomUUID();
          const attributes = {
            [work.attribute]: {
              rule: value,
              provenance: {
                origin: 'POLL',
                confirmed_by: work.ownerId,
                confirmed_at: new Date().toISOString(),
                source_decision_id: decisionId,
                poll_id: pollId,
                option_id: optionId,
              },
            },
          };
          const snapshot = {
            scope_type: 'TRIP',
            scope_key: 'TRIP',
            target_id: null,
            plan_date: null,
            session: null,
            selection_mode: 'ALL',
            activity_ids: [],
          };
          await client.query(
            `INSERT INTO dresscode_v11_decisions(id,trip_id,proposal_id,scope_key,scope_version,
            attributes,snapshot,decided_by)
           VALUES($1,$2,$3,'TRIP',1,$4::jsonb,$5::jsonb,$6)`,
            [
              decisionId,
              work.tripId,
              work.proposed,
              JSON.stringify(attributes),
              JSON.stringify(snapshot),
              work.ownerId,
            ],
          );
          await client.query(`UPDATE dresscode_v11_proposals SET status='CONFIRMED' WHERE id=$1`, [
            work.proposed,
          ]);
          return attributes;
        }

        async function storedHistory() {
          const tables = [
            'dresscode_v11_proposals',
            'dresscode_v11_rounds',
            'dresscode_v11_options',
            'dresscode_v11_votes',
            'dresscode_v11_decisions',
          ];
          const snapshots = [];
          for (const table of tables) {
            const result = await client.query(
              `SELECT to_jsonb(item) AS item FROM ${table} item ORDER BY to_jsonb(item)::text`,
            );
            snapshots.push(result.rows.map((row) => row.item));
          }
          return snapshots;
        }

        const openHistory = [];
        for (const [attribute, value] of historicalRules) {
          const work = await workspace(attribute);
          const pollId = await round(work);
          const optionId = await option(work, pollId, value);
          openHistory.push({ work, pollId, optionId, value });
        }
        const closedHistory = await workspace('GARMENT');
        const priorPollId = await round(closedHistory);
        const priorRule = historicalRules.at(-1)[1];
        const priorOptionId = await option(closedHistory, priorPollId, priorRule);
        await voteAndConfirm(closedHistory, priorPollId, priorOptionId, priorRule);

        await t.test(
          'upgrade and replay preserve published options, votes and decisions exactly',
          async () => {
            const before = await storedHistory();
            assert.equal((await migrate('trip', connectionString, files)).at(-1), 'V014');
            assert.deepEqual(await storedHistory(), before);
            assert.equal((await migrate('trip', connectionString, files)).at(-1), 'V014');
            assert.deepEqual(await storedHistory(), before);
          },
        );

        await t.test(
          'existing nonconcrete choices can still receive votes and become official',
          async () => {
            for (const { work, pollId, optionId, value } of openHistory) {
              const attributes = await voteAndConfirm(work, pollId, optionId, value);
              const stored = (
                await client.query(
                  'SELECT attributes FROM dresscode_v11_decisions WHERE proposal_id=$1',
                  [work.proposed],
                )
              ).rows[0].attributes;
              assert.deepEqual(stored, attributes);
            }
          },
        );

        await t.test(
          'new poll options reject free, inherited and recommended rules at insert and publication',
          async () => {
            for (const [attribute, value] of historicalRules) {
              const work = await workspace(attribute);
              const pollId = await round(work);
              await rejected(option(work, pollId, value));
              const draftId = await option(work, null, value);
              await rejected(
                client.query('UPDATE dresscode_v11_options SET round_id=$2 WHERE id=$1', [
                  draftId,
                  pollId,
                ]),
              );
              assert.equal(
                (
                  await client.query('SELECT round_id FROM dresscode_v11_options WHERE id=$1', [
                    draftId,
                  ])
                ).rows[0].round_id,
                null,
              );
            }
          },
        );

        await t.test(
          'new concrete poll choices accept empty variants and reject mode rewrites',
          async () => {
            for (const [attribute, value] of [
              ['COLOR', color],
              ['GARMENT', garment],
            ]) {
              const work = await workspace(attribute);
              const pollId = await round(work);
              const optionId = await option(work, pollId, value);
              await rejected(
                client.query('UPDATE dresscode_v11_options SET value=$2::jsonb WHERE id=$1', [
                  optionId,
                  JSON.stringify({ mode: 'FREE' }),
                ]),
              );
              assert.deepEqual(
                (
                  await client.query('SELECT value FROM dresscode_v11_options WHERE id=$1', [
                    optionId,
                  ])
                ).rows[0].value,
                value,
              );
            }
          },
        );

        await t.test(
          'direct rules retain their modes and require a canonical variants array',
          async () => {
            for (const [attribute, value] of historicalRules) {
              const work = await workspace(attribute);
              await option(work, null, value);
            }
            for (const mode of ['REQUIRED', 'RECOMMENDED']) {
              const work = await workspace('GARMENT');
              await option(work, null, { mode, name: 'Sơ mi', accepted_variants: [] });
              for (const variants of [
                undefined,
                null,
                [''],
                ['Tay dài', ' tay dài '],
                Array(21).fill('Áo'),
              ]) {
                await rejected(
                  option(work, null, { mode, name: 'Sơ mi', accepted_variants: variants }, 1),
                );
              }
            }
          },
        );
      },
      { throughVersion: 'V013' },
    );
  },
);
