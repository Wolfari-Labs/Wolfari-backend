// Called only from the randomly named, freshly bootstrapped db:test project.
// There are no development URLs, real snapshots, user backups or git-history dependencies.
import assert from 'node:assert/strict';
import { databaseUrl } from './config.mjs';
import {
  connectDatabase,
  doctor,
  migrate,
  migrateAll,
  migrationFiles,
  repair,
} from './migrations.mjs';

const legacy = {
  trip: `ALTER TABLE selected_locations ALTER COLUMN provider_place_id TYPE varchar(2048);
         INSERT INTO schema_migrations(version) VALUES ('V004')`,
  automation: `CREATE TABLE price_provider_limits(provider varchar(50) PRIMARY KEY,next_call_at timestamptz NOT NULL);
               INSERT INTO schema_migrations(version) VALUES ('V007')`,
};

async function signature(client) {
  const { rows } = await client.query(`
    SELECT c.relname, a.attname, format_type(a.atttypid,a.atttypmod) AS type, a.attnotnull,
      pg_get_expr(d.adbin,d.adrelid) AS default_value
    FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid
    LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
    WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped
    ORDER BY c.relname,a.attname`);
  return [
    rows,
    (
      await client.query(
        "SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY indexname",
      )
    ).rows,
    (
      await client.query(
        "SELECT conname,pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace='public'::regnamespace ORDER BY 1,2",
      )
    ).rows,
  ];
}

export async function checkMigrationCompatibility(env, project) {
  assert.match(project, /^wolfari-test-[a-f0-9]{12}$/);
  assert.notEqual(String(env.POSTGRES_PORT), '5432');
  for (const service of ['trip', 'automation']) {
    assert.match(env[service.toUpperCase() + '_DB_PASSWORD'], /^[0-9a-f]{48}$/);
    const connectionString = databaseUrl(env, service);
    const files = await migrationFiles(service);
    const client = await connectDatabase(service, connectionString);
    const target = { service, connectionString, files };
    const run = () => migrate(service, connectionString, files);
    const history = async () =>
      (await client.query('SELECT * FROM schema_migrations ORDER BY version')).rows;
    try {
      assert.deepEqual((await doctor(target)).applied, []);
      // Preserve every fixture in the disposable container. Create a new empty public
      // schema for the next run, leaving the rest of db:test its original empty baseline.
      let ordinal = 0;
      async function next() {
        await client.query(
          'ALTER SCHEMA public RENAME TO migration_case_' + ++ordinal + '; CREATE SCHEMA public',
        );
      }
      await run();
      const clean = await signature(client);
      assert.ok(
        (await history()).every(
          (r) =>
            r.checksum_source === 'executed' &&
            r.sha256 === files.find((f) => f.version === r.version).sha256,
        ),
      );
      await client.query("UPDATE schema_migrations SET sha256=repeat('0',64) WHERE version='V001'");
      await assert.rejects(run(), /STORED_CHECKSUM_MISMATCH/);
      await assert.rejects(doctor(target), /STORED_CHECKSUM_MISMATCH/);
      await next();
      for (const partial of [false, true]) {
        const isTrip = service === 'trip';
        await migrate(service, connectionString, files.slice(0, isTrip ? 3 : 6));
        await client.query(legacy[service]);
        if (isTrip) {
          await client.query(
            "INSERT INTO trips(name,start_at,end_at,timezone,created_by_user_id) VALUES ('Legacy test',now(),now()+interval '1 day','Asia/Ho_Chi_Minh',gen_random_uuid())",
          );
          if (partial) for (const file of files.slice(4, 24)) await client.query(file.sql);
        } else {
          await client.query("INSERT INTO price_provider_limits VALUES ('TEST',clock_timestamp())");
          if (partial) await client.query(files[7].sql);
          await client.query(
            "INSERT INTO device_tokens(user_id,platform,token) VALUES(gen_random_uuid(),'WEB','keep-token')",
          );
        }
        const before = await history();
        assert.equal((await repair(target)).status, 'KNOWN_LEGACY');
        await assert.rejects(run(), /REPAIR_REQUIRED/);
        await assert.rejects(migrateAll([target]), /REPAIR_REQUIRED/);
        assert.deepEqual(await history(), before);
        const malformed = isTrip
          ? 'ALTER TABLE dress_codes ADD COLUMN reference_image_key text'
          : 'ALTER TABLE price_provider_limits ADD COLUMN extra int';
        await client.query(malformed);
        await assert.rejects(repair(target, true), /SCHEMA_DRIFT/);
        assert.deepEqual(await history(), before);
        await client.query(
          isTrip
            ? 'ALTER TABLE dress_codes DROP COLUMN reference_image_key'
            : 'ALTER TABLE price_provider_limits DROP COLUMN extra',
        );
        const result = await Promise.all([repair(target, true), repair(target, true)]);
        assert.equal(result.filter((r) => r.repaired).length, 1);
        assert.ok(
          (await history())
            .slice(0, before.length)
            .every((r, i) => r.applied_at.getTime() === before[i].applied_at.getTime()),
        );
        await run();
        assert.equal((await doctor(target)).status, 'OK');
        const receipts = await history();
        assert.equal(receipts[0].checksum_source, 'baseline');
        assert.equal(receipts.at(-1).checksum_source, 'executed');
        await repair(target, true);
        await run();
        assert.deepEqual(await history(), receipts);
        assert.deepEqual(await signature(client), clean);
        if (isTrip) {
          assert.equal((await client.query('SELECT name FROM trips')).rows[0].name, 'Legacy test');
        } else {
          assert.equal(
            (await client.query('SELECT provider FROM price_provider_limits')).rows[0].provider,
            'TEST',
          );
          assert.equal(
            (await client.query("SELECT active FROM device_tokens WHERE token='keep-token'"))
              .rows[0].active,
            partial,
          );
        }
        await next();
      }
    } finally {
      await client.end();
    }
  }
}
