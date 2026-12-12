-- Optional explanatory text belongs to a typed option and follows its first-vote lock.
BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
ALTER TABLE dresscode_v11_options ADD COLUMN description text
  CHECK(description IS NULL OR length(description)<=1000);
INSERT INTO schema_migrations(version) VALUES('V012');
COMMIT;
