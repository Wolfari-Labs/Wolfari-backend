-- Archived source releases may provide a revision without a reliable acquisition time.
BEGIN;
DO $$ BEGIN IF current_database() <> 'travel_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
ALTER TABLE poi_sources ALTER COLUMN fetched_at DROP NOT NULL;
INSERT INTO schema_migrations(version) VALUES ('V008');
COMMIT;
