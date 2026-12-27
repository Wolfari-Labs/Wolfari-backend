BEGIN;
DO $$ BEGIN IF current_database() <> 'identity_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
SET LOCAL search_path = public;
ALTER TABLE refresh_sessions ADD COLUMN device_label varchar(80);
INSERT INTO schema_migrations(version) VALUES ('V004');
COMMIT;
