import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { withIsolatedTripDatabase } from './dresscode-v11-test-database.mjs';
import { migrate } from './migrations.mjs';

// Snapshot before the v4 catalog import; names are part of historical option evidence.
const legacyReferences = [
  ['ao-dai', 'Áo dài'],
  ['ao-ngu-than', 'Áo ngũ thân'],
  ['ao-ba-ba', 'Áo bà ba'],
  ['ao-tu-than', 'Áo tứ thân'],
  ['ao-nhat-binh', 'Áo Nhật Bình'],
  ['thai-traditional', 'Trang phục người Thái'],
  ['red-dao-traditional', 'Trang phục Dao Đỏ'],
  ['trekking', 'Trang phục trekking'],
  ['ao-tac', 'Việt phục áo tấc'],
  ['tay-traditional', 'Áo chàm Tày'],
  ['ede-traditional', 'Trang phục Ê Đê'],
  ['co-ba-sai-gon', 'Cô Ba Sài Gòn'],
  ['european-debay', 'Quý tộc châu Âu'],
  ['breton-navy', 'Trắng–xanh navy'],
  ['vintage', 'Vintage nâu–kem'],
  ['linen', 'Linen trắng–be'],
  ['boho', 'Boho tông cát'],
  ['tropical', 'Sơ mi họa tiết nhiệt đới'],
  ['denim', 'Denim nhóm'],
  ['pastel-picnic', 'Picnic pastel'],
];
const conceptReferences = [
  ['linen_casual', 'Linen Casual'],
  ['retro_vintage', 'Retro Vintage'],
  ['minimal_casual', 'Minimalist Casual'],
  ['modern_preppy', 'Modern Preppy'],
  ['parisian_chic', 'Parisian Chic'],
  ['smart_casual', 'Smart Casual'],
  ['korean_casual', 'Korean Casual'],
  ['retro_street', 'Retro Street'],
  ['city_streetwear', 'Modern Streetwear'],
  ['casual_denim', 'Denim Casual'],
  ['normcore', 'Normcore Everyday'],
  ['athleisure', 'Athleisure'],
  ['traditional_ao_dai', 'Áo dài truyền thống'],
  ['modern_ao_dai', 'Áo dài cách tân'],
  ['heritage_modest', 'Heritage Smart'],
  ['cottagecore', 'Cottagecore'],
  ['romantic_vintage', 'Romantic Vintage'],
  ['soft_casual', 'Soft Casual'],
  ['cozy_knit', 'Cozy Knit'],
  ['layered_autumn', 'Autumn Layering'],
  ['academia_vintage', 'Academia Vintage'],
  ['outdoor_gorpcore', 'Gorpcore'],
  ['functional_trekking', 'Functional Trekking'],
  ['camping_utility', 'Camping Utility'],
  ['rustic_outdoor', 'Rustic Outdoor'],
  ['coastal_chic', 'Coastal Chic'],
  ['mediterranean_linen', 'Mediterranean Linen'],
  ['resort_tropical', 'Tropical Resort'],
  ['boho_resort', 'Boho Resort'],
  ['nautical_casual', 'Nautical Casual'],
  ['crochet_resort', 'Crochet Resort'],
  ['surf_casual', 'Surf Casual'],
  ['resort_evening', 'Resort Evening'],
  ['sand_dune_explorer', 'Desert Explorer'],
  ['elegant_evening', 'Evening Elegant'],
  ['festival_casual', 'Festival Casual'],
  ['european_royalty', 'European Royalty (minh họa)'],
  ['ngu_than_hue', 'Áo ngũ thân Huế'],
];
const references = [...legacyReferences, ...conceptReferences];
const garmentRule = (name, mode = 'REQUIRED') => ({
  mode,
  name,
  accepted_variants: [],
});
const rejected = (promise) => assert.rejects(promise, (error) => error.code === '23514');

test('V017 only expands exact outfit references without table rewrites', async () => {
  const sql = await readFile(
    new URL('../apps/trip-workspace-service/migrations/V017.sql', import.meta.url),
    'utf8',
  );
  const actual = [...sql.matchAll(/WHEN '([^']+)' THEN '([^']+)'/g)].map((match) => [
    match[1],
    match[2],
  ]);
  assert.deepEqual(actual, references);
  assert.equal(new Set(actual.map(([id]) => id)).size, 58);
  const statements = sql.replace(/--[^\n]*/g, '');
  assert.doesNotMatch(statements, /\b(?:UPDATE|DELETE|ALTER\s+TABLE|DROP\s+TABLE)\b/i);
  assert.match(statements, /CREATE OR REPLACE FUNCTION dresscode_v11_valid_outfit_reference/);
});

test(
  'V017 concept references preserve historical evidence on isolated PostgreSQL',
  { timeout: 120_000 },
  async (t) => {
    await withIsolatedTripDatabase(
      async ({ client, connectionString, files: allFiles }) => {
        const files = allFiles.slice(0, allFiles.findIndex((file) => file.version === 'V017') + 1);
        assert.equal(files.at(-1).version, 'V017');

        async function workspace(title) {
          const tripId = randomUUID(),
            ownerId = randomUUID(),
            memberId = randomUUID();
          await client.query(
            `INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id)
             VALUES($1,$2,clock_timestamp(),clock_timestamp()+interval '3 days',
               'Asia/Ho_Chi_Minh',$3)`,
            [tripId, title, ownerId],
          );
          await client.query(
            `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at)
             VALUES($1,$2,$3,'OWNER',clock_timestamp())`,
            [memberId, tripId, ownerId],
          );
          const proposalId = (
            await client.query(
              `INSERT INTO dresscode_v11_proposals(trip_id,scope_type,scope_key,title,
                required_attributes,created_by)
               VALUES($1,'TRIP','TRIP',$2,ARRAY['GARMENT'],$3) RETURNING id`,
              [tripId, title, ownerId],
            )
          ).rows[0].id;
          return { tripId, ownerId, memberId, proposalId };
        }

        async function option(work, outfitId, value, roundId = null, position = 0) {
          return (
            await client.query(
              `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,
                label,value,position,created_by,outfit_id)
               VALUES($1,$2,$3,'GARMENT',$4,$5::jsonb,$6,$7,$8) RETURNING id`,
              [
                work.tripId,
                work.proposalId,
                roundId,
                value.name ?? 'Custom garment',
                JSON.stringify(value),
                position,
                work.ownerId,
                outfitId,
              ],
            )
          ).rows[0].id;
        }

        async function storedHistory() {
          const snapshots = [];
          for (const table of [
            'dresscode_v11_proposals',
            'dresscode_v11_rounds',
            'dresscode_v11_options',
            'dresscode_v11_votes',
            'dresscode_v11_decisions',
          ]) {
            const result = await client.query(
              `SELECT to_jsonb(item) AS item FROM ${table} item ORDER BY to_jsonb(item)::text`,
            );
            snapshots.push(result.rows.map((row) => row.item));
          }
          return snapshots;
        }

        const historical = await workspace('Historical V016 garments');
        const roundId = (
          await client.query(
            `INSERT INTO dresscode_v11_rounds(trip_id,proposal_id,round_number,attributes,
              closes_at,opened_by)
             VALUES($1,$2,1,ARRAY['GARMENT'],clock_timestamp()+interval '1 hour',$3)
             RETURNING id`,
            [historical.tripId, historical.proposalId, historical.ownerId],
          )
        ).rows[0].id;
        const historicalOptionIds = [];
        // The first eight references were accepted by the unchanged V016 constraint.
        for (const [position, [id, name]] of legacyReferences.slice(0, 8).entries()) {
          historicalOptionIds.push(
            await option(historical, id, garmentRule(name), roundId, position),
          );
        }
        const votedOptionId = historicalOptionIds[0];
        await client.query(
          `INSERT INTO dresscode_v11_votes(poll_id,trip_id,proposal_id,attribute,member_id,option_id)
           VALUES($1,$2,$3,'GARMENT',$4,$5)`,
          [roundId, historical.tripId, historical.proposalId, historical.memberId, votedOptionId],
        );
        const results = {
          GARMENT: { poll_id: roundId, total_votes: 1, winning_option_ids: [votedOptionId] },
        };
        await client.query(
          `UPDATE dresscode_v11_rounds SET status='CLOSED',cutoff_at=clock_timestamp(),
            results=$2::jsonb WHERE id=$1`,
          [roundId, JSON.stringify(results)],
        );
        await client.query(
          `UPDATE dresscode_v11_proposals SET status='CLOSED',ready_results=$2::jsonb WHERE id=$1`,
          [historical.proposalId, JSON.stringify(results)],
        );
        const decisionId = randomUUID();
        const attributes = {
          GARMENT: {
            rule: garmentRule('Áo dài'),
            provenance: {
              origin: 'POLL',
              confirmed_by: historical.ownerId,
              confirmed_at: new Date().toISOString(),
              source_decision_id: decisionId,
              poll_id: roundId,
              option_id: votedOptionId,
            },
          },
        };
        await client.query(
          `INSERT INTO dresscode_v11_decisions(id,trip_id,proposal_id,scope_key,scope_version,
            attributes,snapshot,decided_by)
           VALUES($1,$2,$3,'TRIP',1,$4::jsonb,$5::jsonb,$6)`,
          [
            decisionId,
            historical.tripId,
            historical.proposalId,
            JSON.stringify(attributes),
            JSON.stringify({
              scope_type: 'TRIP',
              scope_key: 'TRIP',
              target_id: null,
              plan_date: null,
              session: null,
              selection_mode: 'ALL',
              activity_ids: [],
            }),
            historical.ownerId,
          ],
        );
        await client.query(`UPDATE dresscode_v11_proposals SET status='CONFIRMED' WHERE id=$1`, [
          historical.proposalId,
        ]);
        const custom = await workspace('Historical custom draft');
        const customOptionId = await option(custom, null, garmentRule('Kiểu nhập riêng'));

        await t.test(
          'upgrade and replay retain options, votes, decisions and timestamps',
          async () => {
            const before = await storedHistory();
            assert.equal((await migrate('trip', connectionString, files)).at(-1), 'V017');
            assert.deepEqual(await storedHistory(), before);
            assert.equal((await migrate('trip', connectionString, files)).at(-1), 'V017');
            assert.deepEqual(await storedHistory(), before);
            assert.equal(
              (
                await client.query('SELECT outfit_id FROM dresscode_v11_options WHERE id=$1', [
                  customOptionId,
                ])
              ).rows[0].outfit_id,
              null,
            );
          },
        );

        await t.test('all 38 concept and 20 legacy names accept both garment modes', async () => {
          const result = await client.query(
            `SELECT reference.id, reference.name, mode,
              dresscode_v11_valid_outfit_reference('GARMENT',
                jsonb_build_object('mode',mode,'name',reference.name), reference.id) AS valid
             FROM jsonb_to_recordset($1::jsonb) AS reference(id text,name text)
             CROSS JOIN unnest(ARRAY['REQUIRED','RECOMMENDED']) AS mode`,
            [JSON.stringify(references.map(([id, name]) => ({ id, name })))],
          );
          assert.equal(result.rows.length, 116);
          assert.ok(result.rows.every((row) => row.valid === true));
        });

        await t.test('new references use the existing option CHECK constraint', async () => {
          for (const [id, name, mode] of [
            ['linen_casual', 'Linen Casual', 'REQUIRED'],
            ['ngu_than_hue', 'Áo ngũ thân Huế', 'RECOMMENDED'],
            ['european-debay', 'Quý tộc châu Âu', 'REQUIRED'],
          ]) {
            const work = await workspace(`New reference ${id}`);
            const optionId = await option(work, id, garmentRule(name, mode));
            const stored = (
              await client.query('SELECT outfit_id,value FROM dresscode_v11_options WHERE id=$1', [
                optionId,
              ])
            ).rows[0];
            assert.deepEqual(stored, { outfit_id: id, value: garmentRule(name, mode) });
          }
          const work = await workspace('Reject invalid references');
          for (const [id, rule] of [
            ['unknown', garmentRule('Áo dài')],
            ['ngu_than_hue', garmentRule('Áo ngũ thân')],
            ['ao-ngu-than', garmentRule('Áo ngũ thân Huế')],
            ['traditional_ao_dai', garmentRule('Áo dài truyền thống ')],
            ['linen_casual', { mode: 'FREE' }],
            ['linen_casual', { mode: 'INHERIT' }],
          ]) {
            await rejected(option(work, id, rule));
          }
        });

        await t.test(
          'references remain GARMENT-only and allow unreferenced custom values',
          async () => {
            const checks = await client.query(
              `SELECT
              dresscode_v11_valid_outfit_reference('COLOR',$1::jsonb,'linen_casual') AS color,
              dresscode_v11_valid_outfit_reference('GARMENT',NULL,'linen_casual') AS missing_rule,
              dresscode_v11_valid_outfit_reference('GARMENT',$1::jsonb,'unknown') AS unknown,
              dresscode_v11_valid_outfit_reference('GARMENT',$1::jsonb,NULL) AS custom`,
              [JSON.stringify(garmentRule('Linen Casual'))],
            );
            assert.deepEqual(checks.rows[0], {
              color: false,
              missing_rule: false,
              unknown: false,
              custom: true,
            });
          },
        );

        await t.test('expanding the catalog does not unlock voted option evidence', async () => {
          await rejected(
            client.query(
              'UPDATE dresscode_v11_options SET outfit_id=$2,value=$3::jsonb WHERE id=$1',
              [votedOptionId, 'linen_casual', JSON.stringify(garmentRule('Linen Casual'))],
            ),
          );
          assert.deepEqual(
            (
              await client.query('SELECT outfit_id,value FROM dresscode_v11_options WHERE id=$1', [
                votedOptionId,
              ])
            ).rows[0],
            { outfit_id: 'ao-dai', value: garmentRule('Áo dài') },
          );
        });
      },
      { throughVersion: 'V016' },
    );
  },
);
