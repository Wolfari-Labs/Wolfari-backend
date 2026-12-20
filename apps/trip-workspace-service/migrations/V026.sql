-- Preserve legacy trips as-is. New stops sort last until an editor orders the full list.
BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
SET LOCAL search_path = public;
SET LOCAL lock_timeout = '5s';

ALTER TABLE selected_locations
  ADD COLUMN position integer,
  ADD CONSTRAINT ck_selected_locations_position CHECK (position >= 0),
  ADD CONSTRAINT uq_selected_locations_position UNIQUE (trip_id, position)
    DEFERRABLE INITIALLY DEFERRED;

INSERT INTO schema_migrations(version) VALUES ('V026');
COMMIT;
