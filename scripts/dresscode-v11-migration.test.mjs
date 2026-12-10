import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import { history, migrate, migrationFiles } from './migrations.mjs';

const exec = promisify(execFile);
const color = { mode: 'FIXED', primary_color: { name_vi: 'Tím', hex: '#8844AA' } };
const alternateColor = { mode: 'FIXED', primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' } };
const garment = {
  mode: 'REQUIRED',
  name: 'Áo dài',
  accepted_variants: ['Truyền thống', 'Cách tân'],
};
const alternateGarment = { mode: 'REQUIRED', name: 'Sơ mi', accepted_variants: [] };
const direct = (rule, actor) => ({
  rule,
  provenance: { origin: 'DIRECT', confirmed_by: actor, confirmed_at: new Date().toISOString() },
});
const rejectConstraint = (promise) =>
  assert.rejects(promise, (error) => ['23503', '23505', '23514'].includes(error.code));

async function docker(args) {
  try {
    return (await exec('docker', args, { timeout: 60_000, maxBuffer: 1024 * 1024 })).stdout.trim();
  } catch {
    // Docker commands contain the generated isolated-test password. Never echo them on failure.
    throw new Error(`ISOLATED_DOCKER_${args[0].toUpperCase()}_FAILED`);
  }
}

test(
  'V011 additive Dresscode migration and database guards on isolated PostgreSQL',
  { timeout: 120_000 },
  async (t) => {
    const name = `wolfari-dresscode-v11-test-${randomUUID().slice(0, 8)}`;
    const password = randomUUID();
    let client;
    let started = false;
    let connectionString;
    const connections = [];
    try {
      await docker([
        'run',
        '--detach',
        '--rm',
        '--name',
        name,
        '--publish',
        '127.0.0.1::5432',
        '--env',
        'POSTGRES_DB=trip_db',
        '--env',
        'POSTGRES_USER=trip_app',
        '--env',
        `POSTGRES_PASSWORD=${password}`,
        'postgres:17-alpine',
      ]);
      started = true;
      for (let attempt = 0; attempt < 80; attempt++) {
        try {
          await docker([
            'exec',
            name,
            'pg_isready',
            '-h',
            '127.0.0.1',
            '-U',
            'trip_app',
            '-d',
            'trip_db',
          ]);
          break;
        } catch {
          if (attempt === 79) throw new Error('ISOLATED_POSTGRES_NOT_READY');
          await delay(100);
        }
      }
      const published = await docker(['port', name, '5432/tcp']);
      const port = /127\.0\.0\.1:(\d+)/.exec(published)?.[1];
      assert.ok(port, 'The test database must use a generated loopback-only port');
      connectionString = `postgresql://trip_app:${password}@127.0.0.1:${port}/trip_db`;
      client = new pg.Client({ connectionString });
      client.on('error', () => {});
      await client.connect();
      const allFiles = await migrationFiles('trip');
      const files = allFiles.slice(0, allFiles.findIndex((file) => file.version === 'V017') + 1);
      assert.equal(files.at(-1).version, 'V017');
      const v11Index = files.findIndex((file) => file.version === 'V011');
      assert.ok(v11Index > 0);
      await migrate('trip', connectionString, files.slice(0, v11Index));
      const legacyFkCount = (
        await client.query(
          `SELECT count(*)::int n FROM pg_constraint WHERE contype='f' AND connamespace='public'::regnamespace`,
        )
      ).rows[0].n;

      async function workspace() {
        const tripId = randomUUID(),
          ownerId = randomUUID(),
          memberId = randomUUID();
        await client.query(
          `INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id)
         VALUES($1,'Isolated V011 fixture',clock_timestamp(),clock_timestamp()+interval '3 days','Asia/Ho_Chi_Minh',$2)`,
          [tripId, ownerId],
        );
        await client.query(
          `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at) VALUES($1,$2,$3,'OWNER',clock_timestamp())`,
          [memberId, tripId, ownerId],
        );
        return { tripId, ownerId, memberId };
      }
      async function proposal(work, attributes = ['COLOR', 'GARMENT']) {
        return (
          await client.query(
            `INSERT INTO dresscode_v11_proposals(trip_id,scope_type,scope_key,title,required_attributes,created_by)
         VALUES($1,'TRIP','TRIP','Typed proposal',$2,$3) RETURNING *`,
            [work.tripId, attributes, work.ownerId],
          )
        ).rows[0];
      }
      async function round(
        work,
        proposed,
        attributes = proposed.required_attributes,
        duration = '1 hour',
      ) {
        return (
          await client.query(
            `INSERT INTO dresscode_v11_rounds(trip_id,proposal_id,round_number,attributes,closes_at,opened_by)
         VALUES($1,$2,1,$3,clock_timestamp()+$4::interval,$5) RETURNING *`,
            [work.tripId, proposed.id, attributes, duration, work.ownerId],
          )
        ).rows[0];
      }
      async function option(work, proposed, poll, attribute, position, value) {
        return (
          await client.query(
            `INSERT INTO dresscode_v11_options(trip_id,proposal_id,round_id,attribute,label,value,position,created_by)
         VALUES($1,$2,$3,$4,'Option',$6::jsonb,$5,$7) RETURNING *`,
            [
              work.tripId,
              proposed.id,
              poll?.id ?? null,
              attribute,
              position,
              JSON.stringify(value),
              work.ownerId,
            ],
          )
        ).rows[0];
      }
      const vote = (work, proposed, poll, selected, memberId = work.memberId, db = client) =>
        db.query(
          `INSERT INTO dresscode_v11_votes(poll_id,trip_id,proposal_id,attribute,member_id,option_id)
         VALUES($1,$2,$3,$4,$5,$6)
         ON CONFLICT(poll_id,attribute,member_id) DO UPDATE SET option_id=EXCLUDED.option_id`,
          [poll.id, work.tripId, proposed.id, selected.attribute, memberId, selected.id],
        );

      const legacy = await workspace();
      const oldProposal = (
        await client.query(
          `INSERT INTO dresscode_proposals(trip_id,scope_type,scope_key,title,created_by)
       VALUES($1,'TRIP','TRIP','Old poll',$2) RETURNING id`,
          [legacy.tripId, legacy.ownerId],
        )
      ).rows[0].id;
      const legacyColors = [
        { name_vi: 'Tím', hex: '#8844AA' },
        { name_vi: 'Trắng', hex: '#FFFFFF' },
      ];
      const oldOption = (
        await client.query(
          `INSERT INTO dresscode_options(proposal_id,label,colors,position)
       VALUES($1,'Legacy palette',$2::jsonb,0) RETURNING id`,
          [oldProposal, JSON.stringify(legacyColors)],
        )
      ).rows[0].id;
      const oldPoll = (
        await client.query(
          `INSERT INTO dresscode_polls(trip_id,proposal_id,closes_at,opened_by)
       VALUES($1,$2,clock_timestamp()+interval '1 day',$3) RETURNING id`,
          [legacy.tripId, oldProposal, legacy.ownerId],
        )
      ).rows[0].id;
      await client.query(`UPDATE dresscode_proposals SET status='VOTING' WHERE id=$1`, [
        oldProposal,
      ]);
      await client.query(
        `INSERT INTO dresscode_poll_electorate(poll_id,trip_id,member_id) VALUES($1,$2,$3)`,
        [oldPoll, legacy.tripId, legacy.memberId],
      );
      await client.query(
        `INSERT INTO dresscode_votes(poll_id,proposal_id,member_id,option_id) VALUES($1,$2,$3,$4)`,
        [oldPoll, oldProposal, legacy.memberId, oldOption],
      );

      const official = await workspace();
      const officialProposal = (
        await client.query(
          `INSERT INTO dresscode_proposals(trip_id,scope_type,scope_key,title,created_by)
       VALUES($1,'TRIP','TRIP','Existing official',$2) RETURNING id`,
          [official.tripId, official.ownerId],
        )
      ).rows[0].id;
      const officialOption = (
        await client.query(
          `INSERT INTO dresscode_options(proposal_id,label,colors,position)
       VALUES($1,'Preserved multicolor',$2::jsonb,0) RETURNING id`,
          [officialProposal, JSON.stringify(legacyColors)],
        )
      ).rows[0].id;
      await client.query(
        `INSERT INTO dresscode_decisions(trip_id,proposal_id,option_id,scope_key,scope_version,decided_by)
       VALUES($1,$2,$3,'TRIP',1,$4)`,
        [official.tripId, officialProposal, officialOption, official.ownerId],
      );
      await client.query(`UPDATE dresscode_proposals SET status='CONFIRMED' WHERE id=$1`, [
        officialProposal,
      ]);

      await t.test(
        'upgrade cancels only unconfirmed legacy polls and preserves votes, palettes and active decisions',
        async () => {
          await migrate('trip', connectionString, files);
          await migrate('trip', connectionString, files);
          assert.equal(
            (await client.query('SELECT status FROM dresscode_polls WHERE id=$1', [oldPoll]))
              .rows[0].status,
            'CANCELLED',
          );
          assert.equal(
            (
              await client.query('SELECT status FROM dresscode_proposals WHERE id=$1', [
                oldProposal,
              ])
            ).rows[0].status,
            'CANCELLED',
          );
          assert.equal(
            (
              await client.query('SELECT count(*)::int n FROM dresscode_votes WHERE poll_id=$1', [
                oldPoll,
              ])
            ).rows[0].n,
            1,
          );
          assert.deepEqual(
            (await client.query('SELECT colors FROM dresscode_options WHERE id=$1', [oldOption]))
              .rows[0].colors,
            legacyColors,
          );
          assert.equal(
            (
              await client.query(`SELECT active FROM dresscode_decisions WHERE proposal_id=$1`, [
                officialProposal,
              ])
            ).rows[0].active,
            true,
          );
          assert.equal(
            (
              await client.query(`SELECT status FROM dresscode_proposals WHERE id=$1`, [
                officialProposal,
              ])
            ).rows[0].status,
            'CONFIRMED',
          );
          assert.equal(
            (
              await client.query(
                `SELECT count(*)::int n FROM dresscode_audit WHERE action='LEGACY_POLL_CANCELLED'`,
              )
            ).rows[0].n,
            1,
          );
          assert.equal(
            (await client.query(`SELECT count(*)::int n FROM dresscode_v11_proposals`)).rows[0].n,
            0,
          );
        },
      );

      await t.test(
        'typed rules reject multiple colors, malformed garments, duplicate pending scopes and wrong-trip media',
        async () => {
          const work = await workspace(),
            proposed = await proposal(work);
          await rejectConstraint(proposal(work));
          await rejectConstraint(
            option(work, proposed, null, 'COLOR', 0, { mode: 'FIXED', colors: legacyColors }),
          );
          await rejectConstraint(
            option(work, proposed, null, 'COLOR', 0, {
              mode: 'FIXED',
              primary_color: { name_vi: 'Tím', hex: '#ZZ44AA' },
            }),
          );
          await rejectConstraint(
            option(work, proposed, null, 'COLOR', 0, {
              mode: 'FIXED',
              primary_color: { name_vi: 'Tím', hex: '#8844AA', extra: true },
            }),
          );
          await rejectConstraint(
            option(work, proposed, null, 'GARMENT', 0, {
              mode: 'REQUIRED',
              name: 'Áo dài',
              accepted_variants: [23],
            }),
          );
          await rejectConstraint(
            option(work, proposed, null, 'GARMENT', 0, {
              mode: 'REQUIRED',
              name: 'Áo dài',
              accepted_variants: null,
            }),
          );
          await rejectConstraint(
            option(work, proposed, null, 'GARMENT', 0, {
              mode: 'REQUIRED',
              name: 'Áo dài',
              accepted_variants: ['Áo dài', 'áo dài'],
            }),
          );
          const chosen = await option(work, proposed, null, 'COLOR', 0, color);
          await client.query(`UPDATE dresscode_v11_options SET description=$2 WHERE id=$1`, [
            chosen.id,
            'x'.repeat(1000),
          ]);
          assert.equal(
            (
              await client.query(
                `SELECT length(description)::int n FROM dresscode_v11_options WHERE id=$1`,
                [chosen.id],
              )
            ).rows[0].n,
            1000,
          );
          await rejectConstraint(
            client.query(`UPDATE dresscode_v11_options SET description=$2 WHERE id=$1`, [
              chosen.id,
              'x'.repeat(1001),
            ]),
          );
          const poll = await round(work, proposed);
          await client.query('UPDATE dresscode_v11_options SET round_id=$2 WHERE id=$1', [
            chosen.id,
            poll.id,
          ]);
          const another = await workspace();
          const asset = (
            await client.query(
              `INSERT INTO dresscode_v11_media_assets(trip_id,uploader_id,storage_key,size_bytes)
         VALUES($1,$2,$3,10) RETURNING id`,
              [
                another.tripId,
                another.ownerId,
                `trips/${another.tripId}/dress-images/${randomUUID()}.jpg`,
              ],
            )
          ).rows[0].id;
          await rejectConstraint(
            client.query(`UPDATE dresscode_v11_options SET media_ids=$2 WHERE id=$1`, [
              chosen.id,
              [asset],
            ]),
          );
          await rejectConstraint(
            client.query(
              `UPDATE dresscode_v11_proposals SET required_attributes=ARRAY['COLOR'] WHERE id=$1`,
              [proposed.id],
            ),
          );
        },
      );

      await t.test(
        'first vote on COLOR locks every question and stays locked after the voter leaves',
        async () => {
          const work = await workspace(),
            proposed = await proposal(work),
            poll = await round(work, proposed);
          await client.query(`UPDATE dresscode_v11_proposals SET status='VOTING' WHERE id=$1`, [
            proposed.id,
          ]);
          const c0 = await option(work, proposed, poll, 'COLOR', 0, color);
          const c1 = await option(work, proposed, poll, 'COLOR', 1, alternateColor);
          const g0 = await option(work, proposed, poll, 'GARMENT', 0, garment);
          const contributor = randomUUID();
          await client.query(
            `INSERT INTO trip_members(id,trip_id,user_id,role,joined_at) VALUES($1,$2,$3,'MEMBER',clock_timestamp())`,
            [contributor, work.tripId, randomUUID()],
          );
          await vote(work, proposed, poll, c0, contributor);
          const first = (
            await client.query('SELECT first_vote_at FROM dresscode_v11_rounds WHERE id=$1', [
              poll.id,
            ])
          ).rows[0].first_vote_at;
          assert.ok(first);
          await rejectConstraint(option(work, proposed, poll, 'GARMENT', 1, alternateGarment));
          await rejectConstraint(
            client.query(`UPDATE dresscode_v11_options SET label='Typo correction' WHERE id=$1`, [
              g0.id,
            ]),
          );
          await rejectConstraint(
            client.query(
              `UPDATE dresscode_v11_options SET description='A new explanation' WHERE id=$1`,
              [g0.id],
            ),
          );
          await rejectConstraint(
            client.query(`UPDATE dresscode_v11_proposals SET title='Updated title' WHERE id=$1`, [
              proposed.id,
            ]),
          );
          await rejectConstraint(
            client.query(`UPDATE dresscode_v11_rounds SET first_vote_at=NULL WHERE id=$1`, [
              poll.id,
            ]),
          );
          await rejectConstraint(
            client.query(
              `UPDATE dresscode_v11_rounds SET closes_at=clock_timestamp() WHERE id=$1`,
              [poll.id],
            ),
          );
          await client.query(`UPDATE trip_members SET left_at=clock_timestamp() WHERE id=$1`, [
            contributor,
          ]);
          await rejectConstraint(option(work, proposed, poll, 'GARMENT', 1, alternateGarment));
          await rejectConstraint(option(work, proposed, null, 'GARMENT', 1, { mode: 'FREE' }));
          await vote(work, proposed, poll, c0);
          await rejectConstraint(
            client.query(
              `UPDATE dresscode_v11_rounds SET status='CLOSED',cutoff_at=clock_timestamp() WHERE id=$1`,
              [poll.id],
            ),
          );
          await vote(work, proposed, poll, g0);
          await vote(work, proposed, poll, c1);
          assert.equal(
            (
              await client.query('SELECT first_vote_at FROM dresscode_v11_rounds WHERE id=$1', [
                poll.id,
              ])
            ).rows[0].first_vote_at.getTime(),
            first.getTime(),
          );
          await client.query(
            `UPDATE dresscode_v11_rounds SET status='CLOSED',cutoff_at=clock_timestamp(),results=$2::jsonb WHERE id=$1`,
            [
              poll.id,
              JSON.stringify({
                COLOR: { winning_option_ids: [c1.id] },
                GARMENT: { winning_option_ids: [g0.id] },
              }),
            ],
          );
          await rejectConstraint(vote(work, proposed, poll, c0));
          await rejectConstraint(
            client.query(`UPDATE dresscode_v11_rounds SET results='{}' WHERE id=$1`, [poll.id]),
          );
          await rejectConstraint(
            client.query(`DELETE FROM dresscode_v11_votes WHERE poll_id=$1`, [poll.id]),
          );
        },
      );

      await t.test(
        'vote waiting for a Trip lock past the deadline is rejected by the database clock',
        async () => {
          const work = await workspace(),
            proposed = await proposal(work, ['COLOR']);
          const poll = await round(work, proposed, ['COLOR'], '400 milliseconds');
          const chosen = await option(work, proposed, poll, 'COLOR', 0, color);
          const locker = new pg.Client({ connectionString }),
            voter = new pg.Client({ connectionString });
          connections.push(locker, voter);
          locker.on('error', () => {});
          voter.on('error', () => {});
          await locker.connect();
          await voter.connect();
          await locker.query('BEGIN');
          await locker.query('SELECT id FROM trips WHERE id=$1 FOR UPDATE', [work.tripId]);
          const pending = rejectConstraint(
            vote(work, proposed, poll, chosen, work.memberId, voter),
          );
          await delay(500);
          await locker.query('COMMIT');
          await pending;
          assert.equal(
            (
              await client.query(
                'SELECT count(*)::int n FROM dresscode_v11_votes WHERE poll_id=$1',
                [poll.id],
              )
            ).rows[0].n,
            0,
          );
          await rejectConstraint(
            client.query(
              `UPDATE dresscode_v11_rounds SET status='CLOSED',cutoff_at=clock_timestamp() WHERE id=$1`,
              [poll.id],
            ),
          );
          await client.query(
            `UPDATE dresscode_v11_rounds SET status='CLOSED',cutoff_at=closes_at WHERE id=$1`,
            [poll.id],
          );
        },
      );

      await t.test(
        'decisions are owner-only, have one active head per scope and retain immutable history',
        async () => {
          const work = await workspace(),
            proposed = await proposal(work, ['COLOR']);
          const insert = (actor, attributes = { COLOR: direct(color, work.ownerId) }) =>
            client.query(
              `INSERT INTO dresscode_v11_decisions(trip_id,proposal_id,scope_key,scope_version,attributes,snapshot,decided_by)
         VALUES($1,$2,'TRIP',1,$3::jsonb,'{}',$4) RETURNING *`,
              [work.tripId, proposed.id, JSON.stringify(attributes), actor],
            );
          await rejectConstraint(insert(randomUUID()));
          await rejectConstraint(
            insert(work.ownerId, {
              COLOR: direct({ mode: 'FIXED', colors: legacyColors }, work.ownerId),
            }),
          );
          const decision = (await insert(work.ownerId)).rows[0];
          await rejectConstraint(insert(work.ownerId));
          await rejectConstraint(
            client.query(`UPDATE dresscode_v11_decisions SET attributes=$2::jsonb WHERE id=$1`, [
              decision.id,
              JSON.stringify({ COLOR: direct({ mode: 'FREE' }, work.ownerId) }),
            ]),
          );
          await client.query(
            `UPDATE dresscode_v11_decisions SET active=false,ended_at=clock_timestamp() WHERE id=$1`,
            [decision.id],
          );
          await rejectConstraint(
            client.query(
              `UPDATE dresscode_v11_decisions SET active=true,ended_at=NULL WHERE id=$1`,
              [decision.id],
            ),
          );
          await rejectConstraint(
            client.query(`DELETE FROM dresscode_v11_decisions WHERE id=$1`, [decision.id]),
          );
        },
      );

      await t.test(
        'a two-question proposal cannot apply one result or a direct fallback and accepts frozen winners from two rounds',
        async () => {
          const work = await workspace(),
            proposed = await proposal(work);
          const firstRound = await round(work, proposed, ['COLOR', 'GARMENT'], '350 milliseconds');
          const c0 = await option(work, proposed, firstRound, 'COLOR', 0, color);
          const c1 = await option(work, proposed, firstRound, 'COLOR', 1, alternateColor);
          await option(work, proposed, firstRound, 'GARMENT', 0, garment);
          await client.query(`UPDATE dresscode_v11_proposals SET status='VOTING' WHERE id=$1`, [
            proposed.id,
          ]);
          await vote(work, proposed, firstRound, c0);
          await delay(400);
          const colorResult = {
            poll_id: firstRound.id,
            total_votes: 1,
            counts: { [c0.id]: 1, [c1.id]: 0 },
            winning_option_ids: [c0.id],
            eligible_member_ids: [work.memberId],
            cutoff_at: firstRound.closes_at.toISOString(),
          };
          await client.query(
            `UPDATE dresscode_v11_rounds SET status='CLOSED',cutoff_at=closes_at,results=$2::jsonb WHERE id=$1`,
            [
              firstRound.id,
              JSON.stringify({
                COLOR: colorResult,
                GARMENT: { total_votes: 0, winning_option_ids: [] },
              }),
            ],
          );
          await client.query(
            `UPDATE dresscode_v11_proposals SET status='CLOSED',ready_results=$2::jsonb WHERE id=$1`,
            [proposed.id, JSON.stringify({ COLOR: colorResult })],
          );
          const pollEvidence = (rule, poll, selected) => ({
            rule,
            provenance: {
              origin: 'POLL',
              confirmed_by: work.ownerId,
              confirmed_at: new Date().toISOString(),
              poll_id: poll.id,
              option_id: selected.id,
            },
          });
          const insert = (attributes) =>
            client.query(
              `INSERT INTO dresscode_v11_decisions(trip_id,proposal_id,scope_key,scope_version,attributes,snapshot,decided_by)
         VALUES($1,$2,'TRIP',1,$3::jsonb,'{}',$4) RETURNING id`,
              [work.tripId, proposed.id, JSON.stringify(attributes), work.ownerId],
            );
          const selectedColor = pollEvidence(color, firstRound, c0);
          await rejectConstraint(insert({ COLOR: selectedColor }));
          await rejectConstraint(
            insert({ COLOR: selectedColor, GARMENT: direct(garment, work.ownerId) }),
          );
          assert.equal(
            (
              await client.query(
                `SELECT count(*)::int n FROM dresscode_v11_decisions WHERE proposal_id=$1`,
                [proposed.id],
              )
            ).rows[0].n,
            0,
          );
          const secondRound = (
            await client.query(
              `INSERT INTO dresscode_v11_rounds(trip_id,proposal_id,round_number,attributes,closes_at,opened_by)
         VALUES($1,$2,2,ARRAY['GARMENT'],clock_timestamp()+interval '1 hour',$3) RETURNING *`,
              [work.tripId, proposed.id, work.ownerId],
            )
          ).rows[0];
          const g0 = await option(work, proposed, secondRound, 'GARMENT', 0, garment);
          await vote(work, proposed, secondRound, g0);
          const garmentResult = {
            poll_id: secondRound.id,
            total_votes: 1,
            counts: { [g0.id]: 1 },
            winning_option_ids: [g0.id],
            eligible_member_ids: [work.memberId],
          };
          await client.query(
            `UPDATE dresscode_v11_rounds SET status='CLOSED',cutoff_at=clock_timestamp(),results=$2::jsonb WHERE id=$1`,
            [secondRound.id, JSON.stringify({ GARMENT: garmentResult })],
          );
          await client.query(
            `UPDATE dresscode_v11_proposals SET ready_results=ready_results||$2::jsonb WHERE id=$1`,
            [proposed.id, JSON.stringify({ GARMENT: garmentResult })],
          );
          const selectedGarment = pollEvidence(garment, secondRound, g0);
          await rejectConstraint(
            insert({
              COLOR: pollEvidence(alternateColor, firstRound, c1),
              GARMENT: selectedGarment,
            }),
          );
          const decided = await insert({ COLOR: selectedColor, GARMENT: selectedGarment });
          assert.equal(decided.rowCount, 1);
        },
      );

      await t.test(
        'fresh install and migration replay match the new schema inventory',
        async () => {
          assert.deepEqual(
            await history(client, files),
            files.map((file) => file.version),
          );
          assert.equal(
            (await client.query(`SELECT count(*)::int n FROM pg_tables WHERE schemaname='public'`))
              .rows[0].n,
            37,
          );
          assert.equal(
            (
              await client.query(
                `SELECT count(*)::int n FROM pg_constraint WHERE contype='f' AND connamespace='public'::regnamespace`,
              )
            ).rows[0].n,
            legacyFkCount + 11,
          );
          // This schema belongs only to the generated test container. No ambient database URL is read.
          await client.query(
            'DROP SCHEMA public CASCADE; CREATE SCHEMA public AUTHORIZATION trip_app',
          );
          await migrate('trip', connectionString, files);
          await migrate('trip', connectionString, files);
          assert.deepEqual(
            await history(client, files),
            files.map((file) => file.version),
          );
          assert.equal(
            (await client.query(`SELECT count(*)::int n FROM pg_tables WHERE schemaname='public'`))
              .rows[0].n,
            37,
          );
        },
      );
    } finally {
      for (const connection of connections) await connection.end().catch(() => {});
      await client?.end().catch(() => {});
      if (started) await docker(['rm', '--force', name]);
    }
  },
);
