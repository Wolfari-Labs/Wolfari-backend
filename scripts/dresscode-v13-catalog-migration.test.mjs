import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { withIsolatedTripDatabase } from './dresscode-v11-test-database.mjs';
import { migrate } from './migrations.mjs';

// Exact names are stored option evidence. Keep this v13 contract independent of the runtime adapter.
const v13References = [
  ['casual_nang_dong', 'Casual dạo phố'],
  ['nu_tinh_dao_pho', 'Nữ tính dạo phố'],
  ['vay_bay_bong', 'Váy bay bổng'],
  ['streetwear_phom_rong', 'Streetwear phom rộng'],
  ['y2k_duong_pho', 'Y2K đường phố'],
  ['retro_70s', 'Retro thập niên 70'],
  ['preppy_hoc_duong', 'Preppy nhẹ'],
  ['sporty_nang_dong', 'Sporty casual'],
  ['phoi_lop_troi_mat', 'Layering nhiều lớp'],
  ['thanh_lich_thanh_thi', 'Thanh lịch tối giản'],
  ['nghi_duong_bien', 'Resort casual'],
  ['do_bo_di_bien', 'Đồ bộ đi biển'],
  ['outdoor_trekking', 'Outdoor dã ngoại'],
  ['ao_dai', 'Áo dài'],
  ['ao_ngu_than', 'Áo ngũ thân tay chẽn'],
  ['ao_ba_ba', 'Áo bà ba'],
  ['ao_tu_than', 'Áo tứ thân'],
  ['co_phuc_chau_au_ba_na', 'Cổ phục châu Âu'],
  ['ao_nhat_binh', 'Áo Nhật Bình'],
  ['ao_tac_tay_thung', 'Áo tấc tay thụng'],
  ['trang_phuc_mong', 'Trang phục người Mông'],
  ['trang_phuc_dao_do', 'Trang phục Dao đỏ'],
  ['trang_phuc_lo_lo', 'Trang phục Lô Lô'],
  ['ao_com_vay_thai', 'Áo cóm & váy Thái'],
  ['ao_cham_tay', 'Trang phục người Tày'],
  ['trang_phuc_e_de', 'Trang phục Ê Đê'],
  ['trang_phuc_co_tu', 'Trang phục Cơ Tu'],
  ['trang_phuc_khmer_nam_bo', 'Trang phục Khmer Nam Bộ'],
  ['trang_phuc_cham', 'Trang phục Chăm truyền thống'],
  ['boho_doi_cat', 'Boho phóng khoáng'],
  ['old_money_co_dien', 'Old Money cổ điển'],
  ['sporty_chic', 'Sporty Chic'],
  ['blokecore_ao_dau', 'Blokecore áo đấu'],
  ['tenniscore', 'Tenniscore'],
  ['balletcore', 'Balletcore'],
  ['coquette_lang_man', 'Coquette lãng mạn'],
  ['cottagecore_dong_que', 'Cottagecore đồng quê'],
  ['gorpcore_do_thi', 'Gorpcore đường phố'],
  ['workwear_utility', 'Workwear casual'],
  ['western_cowboy', 'Western / Cowboy'],
  ['rock_chic', 'Rock Chic'],
  ['kpop_stage', 'K-pop Stage Style'],
  ['festival_chic', 'Festival Chic'],
  ['pajama_party', 'Đồ ngủ đồng bộ'],
  ['ao_nhom_du_lich', 'Áo nhóm du lịch'],
  ['suit_chic', 'Suit Chic'],
  ['anime_cosplay', 'Cosplay nhân vật'],
  ['do_boi_nhom', 'Đồ bơi nhóm'],
  ['polo_casual', 'Polo casual'],
  ['so_mi_du_lich', 'Sơ mi du lịch'],
  ['casual_khoac_ngoai', 'Casual khoác ngoài'],
  ['set_dong_bo_dao_pho', 'Set đồng bộ dạo phố'],
  ['college_casual', 'College casual'],
  ['korean_casual', 'Korean Casual'],
  ['clean_fit', 'Clean Fit'],
  ['denim_on_denim', 'Denim on Denim'],
  ['retro_tracksuit_90s', 'Retro Tracksuit 90s'],
  ['city_boy_casual', 'City Boy Casual'],
  ['skater_casual', 'Skater Casual'],
  ['tropical_casual', 'Tropical Casual'],
  ['v13:nautical_casual', 'Nautical – Thủy thủ'],
  ['rugby_casual', 'Rugby Casual'],
  ['safari_casual', 'Safari Casual'],
  ['motorsport_casual', 'Motorsport Casual'],
  ['v13:normcore', 'Normcore'],
  ['techwear_urban', 'Techwear đô thị'],
  ['dark_academia', 'Dark Academia'],
  ['light_academia', 'Light Academia'],
  ['grunge_90s', 'Grunge 90s'],
  ['soft_girl', 'Soft Girl'],
  ['soft_boy', 'Soft Boy'],
  ['acubi_korean', 'Acubi Korean'],
  ['blokette', 'Blokette'],
  ['kidcore', 'Kidcore'],
  ['j_streetwear', 'Japanese Streetwear'],
  ['smart_casual_du_lich', 'Smart Casual du lịch'],
  ['hiphop_2000s', 'Hip-hop 2000s'],
];
const migrationUrl = (version) =>
  new URL(`../apps/trip-workspace-service/migrations/${version}.sql`, import.meta.url);
const parseReferences = (sql) =>
  [...sql.matchAll(/WHEN '([^']+)' THEN '([^']+)'/g)].map((match) => [match[1], match[2]]);
const garmentRule = (name, mode = 'REQUIRED') => ({ mode, name, accepted_variants: [] });
const rejected = (promise) => assert.rejects(promise, (error) => error.code === '23514');

test('V020 adds all v13 exact references while preserving the V017 contract', async () => {
  const [prior, current] = await Promise.all(
    ['V017', 'V020'].map(async (version) =>
      parseReferences(await readFile(migrationUrl(version), 'utf8')),
    ),
  );
  const accepted = new Map(current);
  assert.equal(v13References.length, 77);
  assert.equal(prior.length, 58);
  assert.equal(current.length, 134);
  assert.equal(accepted.size, current.length);
  for (const [id, name] of [...prior, ...v13References]) assert.equal(accepted.get(id), name);
  assert.equal(accepted.get('normcore'), 'Normcore Everyday');
  assert.equal(accepted.get('nautical_casual'), 'Nautical Casual');
  const sql = (await readFile(migrationUrl('V020'), 'utf8')).replace(/--[^\n]*/g, '');
  assert.doesNotMatch(sql, /\b(?:UPDATE|DELETE|ALTER\s+TABLE|DROP\s+TABLE)\b/i);
  assert.match(sql, /CREATE OR REPLACE FUNCTION dresscode_v11_valid_outfit_reference/);
});

test(
  'V020 permits v13 writes and preserves voted historical names on isolated PostgreSQL',
  { timeout: 120_000 },
  async (t) => {
    await withIsolatedTripDatabase(
      async ({ client, connectionString, files }) => {
        const upgradeFiles = files.slice(0, files.findIndex((file) => file.version === 'V020') + 1);
        assert.equal(upgradeFiles.at(-1)?.version, 'V020');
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
            snapshots.push(
              (
                await client.query(
                  `SELECT to_jsonb(item) AS item FROM ${table} item ORDER BY to_jsonb(item)::text`,
                )
              ).rows.map((row) => row.item),
            );
          }
          return snapshots;
        }

        const historical = await workspace('Historical v4 garments');
        const roundId = (
          await client.query(
            `INSERT INTO dresscode_v11_rounds(trip_id,proposal_id,round_number,attributes,
              closes_at,opened_by)
             VALUES($1,$2,1,ARRAY['GARMENT'],clock_timestamp()+interval '1 hour',$3)
             RETURNING id`,
            [historical.tripId, historical.proposalId, historical.ownerId],
          )
        ).rows[0].id;
        const historicalReferences = [
          ['normcore', 'Normcore Everyday'],
          ['nautical_casual', 'Nautical Casual'],
          ['ao-dai', 'Áo dài'],
        ];
        const historicalOptionIds = [];
        for (const [position, [id, name]] of historicalReferences.entries())
          historicalOptionIds.push(
            await option(historical, id, garmentRule(name), roundId, position),
          );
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
            rule: garmentRule('Normcore Everyday'),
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
        const custom = await workspace('Custom draft before v13');
        await option(custom, null, garmentRule('Kiểu nhập riêng'));

        await t.test(
          'upgrade and replay do not rewrite stored option, vote or decision evidence',
          async () => {
            const before = await storedHistory();
            assert.equal((await migrate('trip', connectionString, upgradeFiles)).at(-1), 'V020');
            assert.deepEqual(await storedHistory(), before);
            assert.equal((await migrate('trip', connectionString, upgradeFiles)).at(-1), 'V020');
            assert.deepEqual(await storedHistory(), before);
          },
        );

        await t.test('all old and v13 references accept both existing garment modes', async () => {
          const prior = parseReferences(await readFile(migrationUrl('V017'), 'utf8'));
          const references = [...new Map([...prior, ...v13References])].map(([id, name]) => ({
            id,
            name,
          }));
          const result = await client.query(
            `SELECT reference.id, mode,
              dresscode_v11_valid_outfit_reference('GARMENT',
                jsonb_build_object('mode',mode,'name',reference.name), reference.id) AS valid
             FROM jsonb_to_recordset($1::jsonb) AS reference(id text,name text)
             CROSS JOIN unnest(ARRAY['REQUIRED','RECOMMENDED']) AS mode`,
            [JSON.stringify(references)],
          );
          assert.equal(result.rows.length, 268);
          assert.ok(result.rows.every((row) => row.valid === true));
        });

        await t.test(
          'new options use existing constraints and distinguish renamed versions',
          async () => {
            const work = await workspace('New v13 choices');
            for (const [position, [id, name]] of [
              ['clean_fit', 'Clean Fit'],
              ['v13:normcore', 'Normcore'],
              ['v13:nautical_casual', 'Nautical – Thủy thủ'],
            ].entries()) {
              const idWritten = await option(work, id, garmentRule(name), null, position);
              assert.deepEqual(
                (
                  await client.query(
                    'SELECT outfit_id,value FROM dresscode_v11_options WHERE id=$1',
                    [idWritten],
                  )
                ).rows[0],
                { outfit_id: id, value: garmentRule(name) },
              );
            }
            for (const [id, rule] of [
              ['normcore', garmentRule('Normcore')],
              ['v13:normcore', garmentRule('Normcore Everyday')],
              ['nautical_casual', garmentRule('Nautical – Thủy thủ')],
              ['v13:nautical_casual', garmentRule('Nautical Casual')],
              ['clean_fit', garmentRule('Clean Fit ')],
              ['unknown', garmentRule('Clean Fit')],
              ['clean_fit', { mode: 'FREE' }],
            ])
              await rejected(option(work, id, rule, null, 9));
          },
        );

        await t.test(
          'catalog references remain garment-only and keep custom values available',
          async () => {
            const checks = (
              await client.query(
                `SELECT
                dresscode_v11_valid_outfit_reference('COLOR',$1::jsonb,'clean_fit') AS color,
                dresscode_v11_valid_outfit_reference('GARMENT',NULL,'clean_fit') AS missing_rule,
                dresscode_v11_valid_outfit_reference('GARMENT',$1::jsonb,NULL) AS custom`,
                [JSON.stringify(garmentRule('Clean Fit'))],
              )
            ).rows[0];
            assert.deepEqual(checks, { color: false, missing_rule: false, custom: true });
          },
        );

        await t.test('v13 expansion cannot change a historical voted option', async () => {
          await rejected(
            client.query(
              'UPDATE dresscode_v11_options SET outfit_id=$2,value=$3::jsonb WHERE id=$1',
              [votedOptionId, 'v13:normcore', JSON.stringify(garmentRule('Normcore'))],
            ),
          );
          assert.deepEqual(
            (
              await client.query('SELECT outfit_id,value FROM dresscode_v11_options WHERE id=$1', [
                votedOptionId,
              ])
            ).rows[0],
            { outfit_id: 'normcore', value: garmentRule('Normcore Everyday') },
          );
        });
      },
      { throughVersion: 'V019' },
    );
  },
);
