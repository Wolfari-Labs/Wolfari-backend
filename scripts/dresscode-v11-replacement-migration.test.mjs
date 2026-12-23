import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withIsolatedTripDatabase } from './dresscode-v11-test-database.mjs';

const color = { mode: 'FIXED', primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' } };
const garment = { mode: 'REQUIRED', name: 'Áo dài', accepted_variants: ['Truyền thống'] };
const changedGarment = { mode: 'RECOMMENDED', name: 'Sơ mi', accepted_variants: ['Tay dài'] };
const direct = (rule, owner, sourceId) => ({
  rule,
  provenance: {
    origin: 'DIRECT',
    confirmed_by: owner,
    confirmed_at: new Date().toISOString(),
    source_decision_id: sourceId,
    poll_id: null,
  },
});
const snapshot = (selectionMode = 'ALL', activityIds = []) => ({
  scope_type: 'TRIP',
  scope_key: 'TRIP',
  target_id: null,
  plan_date: null,
  session: null,
  selection_mode: selectionMode,
  activity_ids: activityIds,
});
const rejected = (promise) => assert.rejects(promise, (error) => error.code === '23514');

test(
  'Baseline replacement scope and attribute guards on isolated PostgreSQL',
  { timeout: 120_000 },
  async (t) => {
    await withIsolatedTripDatabase(async ({ client, files }) => {
      const expected = files.map((file) => file.version);
      assert.ok(expected.includes('V001'));
      const applied = await client.query('SELECT version FROM schema_migrations ORDER BY version');
      assert.deepEqual(
        applied.rows.map((row) => row.version),
        expected,
      );

      async function transaction(work) {
        await client.query('BEGIN');
        try {
          const result = await work();
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }

      async function workspace() {
        const tripId = randomUUID(),
          ownerId = randomUUID(),
          memberId = randomUUID();
        const activityIds = [randomUUID(), randomUUID()].sort();
        await client.query(
          `INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id)
         VALUES($1,'Isolated V013 replacement',clock_timestamp(),
           clock_timestamp()+interval '3 days','Asia/Ho_Chi_Minh',$2)`,
          [tripId, ownerId],
        );
        await client.query(
          `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at)
         VALUES($1,$2,$3,'OWNER',clock_timestamp())`,
          [memberId, tripId, ownerId],
        );
        for (const [position, id] of activityIds.entries()) {
          await client.query(
            `INSERT INTO activities(id,trip_id,title,position,created_by_user_id)
           VALUES($1,$2,'Occurrence',$3,$4)`,
            [id, tripId, position, ownerId],
          );
        }
        return { tripId, ownerId, memberId, activityIds };
      }

      async function proposal(work, attributes, selected = snapshot()) {
        return (
          await client.query(
            `INSERT INTO dresscode_v11_proposals(trip_id,scope_type,scope_key,title,
            required_attributes,selection_mode,activity_ids,created_by)
           VALUES($1,'TRIP','TRIP','Replacement proposal',$2,$3,$4,$5) RETURNING *`,
            [work.tripId, attributes, selected.selection_mode, selected.activity_ids, work.ownerId],
          )
        ).rows[0];
      }

      async function insert(work, proposed, attributes, selected, options = {}) {
        return (
          await client.query(
            `INSERT INTO dresscode_v11_decisions(id,trip_id,proposal_id,scope_key,scope_version,
            attributes,snapshot,superseded_id,decided_by)
           VALUES($1,$2,$3,'TRIP',$4,$5::jsonb,$6::jsonb,$7,$8) RETURNING *`,
            [
              options.id ?? randomUUID(),
              work.tripId,
              proposed.id,
              options.scopeVersion ?? 1,
              JSON.stringify(attributes),
              JSON.stringify(selected),
              options.supersededId ?? null,
              work.ownerId,
            ],
          )
        ).rows[0];
      }

      async function confirmed(work, attributes = ['COLOR', 'GARMENT'], selected = snapshot()) {
        const proposed = await proposal(work, attributes, selected);
        const id = randomUUID();
        const values = Object.fromEntries(
          attributes.map((attribute) => [
            attribute,
            direct(attribute === 'COLOR' ? color : garment, work.ownerId, id),
          ]),
        );
        const decision = await insert(work, proposed, values, selected, { id });
        await client.query("UPDATE dresscode_v11_proposals SET status='CONFIRMED' WHERE id=$1", [
          proposed.id,
        ]);
        return decision;
      }

      async function replace(
        work,
        proposed,
        prior,
        attributes,
        selected = prior.snapshot,
        options = {},
      ) {
        return transaction(async () => {
          await client.query(
            'UPDATE dresscode_v11_decisions SET active=false,ended_at=clock_timestamp() WHERE id=$1',
            [prior.id],
          );
          return insert(work, proposed, attributes, selected, {
            scopeVersion: prior.scope_version + 1,
            supersededId: prior.id,
            ...options,
          });
        });
      }

      async function pollColor(work, prior) {
        const proposed = await proposal(work, ['COLOR']);
        const poll = (
          await client.query(
            `INSERT INTO dresscode_v11_rounds(trip_id,proposal_id,round_number,attributes,closes_at,opened_by)
           VALUES($1,$2,1,ARRAY['COLOR'],clock_timestamp()+interval '1 hour',$3) RETURNING *`,
            [work.tripId, proposed.id, work.ownerId],
          )
        ).rows[0];
        const option = (
          await client.query(
            `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,label,value,position,created_by)
           VALUES($1,$2,$3,'COLOR','Trắng',$4::jsonb,0,$5) RETURNING *`,
            [work.tripId, proposed.id, poll.id, JSON.stringify(color), work.ownerId],
          )
        ).rows[0];
        await client.query(
          `INSERT INTO dresscode_v11_votes(poll_id,trip_id,proposal_id,attribute,member_id,option_id)
         VALUES($1,$2,$3,'COLOR',$4,$5)`,
          [poll.id, work.tripId, proposed.id, work.memberId, option.id],
        );
        const result = { poll_id: poll.id, total_votes: 1, winning_option_ids: [option.id] };
        await client.query(
          `UPDATE dresscode_v11_rounds SET status='CLOSED',cutoff_at=clock_timestamp(),
         results=$2::jsonb WHERE id=$1`,
          [poll.id, JSON.stringify({ COLOR: result })],
        );
        await client.query(
          `UPDATE dresscode_v11_proposals SET status='CLOSED',ready_results=$2::jsonb WHERE id=$1`,
          [proposed.id, JSON.stringify({ COLOR: result })],
        );
        const id = randomUUID();
        const decision = await replace(
          work,
          proposed,
          prior,
          {
            ...prior.attributes,
            COLOR: {
              rule: color,
              provenance: {
                origin: 'POLL',
                confirmed_by: work.ownerId,
                confirmed_at: new Date().toISOString(),
                source_decision_id: id,
                poll_id: poll.id,
                option_id: option.id,
              },
            },
          },
          prior.snapshot,
          { id },
        );
        await client.query("UPDATE dresscode_v11_proposals SET status='CONFIRMED' WHERE id=$1", [
          proposed.id,
        ]);
        return decision;
      }

      await t.test(
        'first decisions reject unrequested attributes, noninitial versions and supersession',
        async () => {
          const work = await workspace(),
            proposed = await proposal(work, ['COLOR']);
          const id = randomUUID();
          const attributes = { COLOR: direct(color, work.ownerId, id) };
          await rejected(
            insert(
              work,
              proposed,
              {
                ...attributes,
                GARMENT: direct(garment, work.ownerId, id),
              },
              snapshot(),
              { id },
            ),
          );
          await rejected(insert(work, proposed, attributes, snapshot(), { id, scopeVersion: 2 }));
          await rejected(
            insert(work, proposed, attributes, snapshot(), { id, supersededId: randomUUID() }),
          );
          assert.equal(
            (await insert(work, proposed, attributes, snapshot(), { id })).scope_version,
            1,
          );
        },
      );

      await t.test(
        'replacements require the latest history ID and exactly the next scope version',
        async () => {
          const work = await workspace(),
            prior = await confirmed(work);
          const proposed = await proposal(work, ['GARMENT']);
          const id = randomUUID();
          const attributes = {
            ...prior.attributes,
            GARMENT: direct(changedGarment, work.ownerId, id),
          };
          await rejected(
            replace(work, proposed, prior, attributes, prior.snapshot, { id, scopeVersion: 3 }),
          );
          await rejected(
            replace(work, proposed, prior, attributes, prior.snapshot, { id, supersededId: null }),
          );
          const next = await replace(work, proposed, prior, attributes, prior.snapshot, { id });
          await client.query("UPDATE dresscode_v11_proposals SET status='CONFIRMED' WHERE id=$1", [
            proposed.id,
          ]);
          const third = await proposal(work, ['COLOR']);
          const thirdId = randomUUID();
          await rejected(
            replace(
              work,
              third,
              next,
              {
                ...next.attributes,
                COLOR: direct({ mode: 'FREE' }, work.ownerId, thirdId),
              },
              next.snapshot,
              { id: thirdId, supersededId: prior.id },
            ),
          );
          assert.equal(
            (
              await client.query('SELECT active FROM dresscode_v11_decisions WHERE id=$1', [
                next.id,
              ])
            ).rows[0].active,
            true,
          );
        },
      );

      await t.test(
        'omitted attributes retain the exact rule and confirmation provenance',
        async () => {
          const work = await workspace(),
            prior = await confirmed(work);
          const proposed = await proposal(work, ['GARMENT']);
          const id = randomUUID(),
            nextGarment = direct(changedGarment, work.ownerId, id);
          await rejected(replace(work, proposed, prior, { GARMENT: nextGarment }));
          await rejected(
            replace(work, proposed, prior, {
              COLOR: { ...prior.attributes.COLOR, rule: { mode: 'FREE' } },
              GARMENT: nextGarment,
            }),
          );
          await rejected(
            replace(work, proposed, prior, {
              COLOR: {
                ...prior.attributes.COLOR,
                provenance: { ...prior.attributes.COLOR.provenance, source_decision_id: id },
              },
              GARMENT: nextGarment,
            }),
          );
          const accepted = await replace(
            work,
            proposed,
            prior,
            {
              COLOR: prior.attributes.COLOR,
              GARMENT: nextGarment,
            },
            prior.snapshot,
            { id },
          );
          assert.deepEqual(accepted.attributes.COLOR, prior.attributes.COLOR);
        },
      );

      await t.test(
        'a replacement cannot introduce an unrequested attribute missing from its prior head',
        async () => {
          const work = await workspace(),
            prior = await confirmed(work, ['COLOR']);
          const proposed = await proposal(work, ['COLOR']);
          const id = randomUUID();
          await rejected(
            replace(
              work,
              proposed,
              prior,
              {
                COLOR: direct(color, work.ownerId, id),
                GARMENT: direct(garment, work.ownerId, id),
              },
              prior.snapshot,
              { id },
            ),
          );
        },
      );

      await t.test(
        'garment-only ALL to SELECTED replacement cannot shrink a preserved voted color',
        async () => {
          const work = await workspace();
          const mixed = await pollColor(work, await confirmed(work));
          assert.equal(mixed.attributes.COLOR.provenance.origin, 'POLL');
          assert.equal(mixed.attributes.GARMENT.provenance.origin, 'DIRECT');
          const selected = snapshot('SELECTED', [work.activityIds[0]]);
          const proposed = await proposal(work, ['GARMENT'], selected);
          const id = randomUUID();
          await rejected(
            replace(
              work,
              proposed,
              mixed,
              {
                ...mixed.attributes,
                GARMENT: direct(changedGarment, work.ownerId, id),
              },
              selected,
              { id },
            ),
          );
          assert.equal(
            (
              await client.query('SELECT active FROM dresscode_v11_decisions WHERE id=$1', [
                mixed.id,
              ])
            ).rows[0].active,
            true,
          );
          assert.deepEqual(
            (
              await client.query('SELECT snapshot FROM dresscode_v11_decisions WHERE id=$1', [
                mixed.id,
              ])
            ).rows[0].snapshot,
            mixed.snapshot,
          );
        },
      );

      await t.test(
        'preserved DIRECT attributes also prevent changing selected activity IDs',
        async () => {
          const work = await workspace();
          const prior = await confirmed(
            work,
            ['COLOR', 'GARMENT'],
            snapshot('SELECTED', [work.activityIds[0]]),
          );
          const selected = snapshot('SELECTED', [work.activityIds[1]]);
          const proposed = await proposal(work, ['GARMENT'], selected);
          const id = randomUUID();
          await rejected(
            replace(
              work,
              proposed,
              prior,
              {
                ...prior.attributes,
                GARMENT: direct(changedGarment, work.ownerId, id),
              },
              selected,
              { id },
            ),
          );
          await client.query('UPDATE dresscode_v11_proposals SET activity_ids=$2 WHERE id=$1', [
            proposed.id,
            prior.snapshot.activity_ids,
          ]);
          const accepted = await replace(
            work,
            proposed,
            prior,
            {
              ...prior.attributes,
              GARMENT: direct(changedGarment, work.ownerId, id),
            },
            prior.snapshot,
            { id },
          );
          assert.deepEqual(accepted.snapshot.activity_ids, prior.snapshot.activity_ids);
          assert.deepEqual(accepted.attributes.COLOR, prior.attributes.COLOR);
        },
      );

      await t.test(
        'a replacement requesting every existing attribute may change the shared selection',
        async () => {
          const work = await workspace(),
            prior = await confirmed(work);
          const selected = snapshot('SELECTED', [work.activityIds[0]]);
          const proposed = await proposal(work, ['COLOR', 'GARMENT'], selected);
          const id = randomUUID();
          const accepted = await replace(
            work,
            proposed,
            prior,
            {
              COLOR: direct(color, work.ownerId, id),
              GARMENT: direct(changedGarment, work.ownerId, id),
            },
            selected,
            { id },
          );
          assert.deepEqual(accepted.snapshot, selected);
          assert.equal(accepted.scope_version, prior.scope_version + 1);
          assert.equal(accepted.superseded_id, prior.id);
          await rejected(
            client.query('DELETE FROM dresscode_v11_decisions WHERE id=$1', [prior.id]),
          );
          await rejected(
            client.query('UPDATE dresscode_v11_decisions SET attributes=$2::jsonb WHERE id=$1', [
              accepted.id,
              JSON.stringify(prior.attributes),
            ]),
          );
        },
      );
    });
  },
);
