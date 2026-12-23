-- Destinations a traveller named but has not turned into real stops yet. One private list per
-- membership: rejoining starts empty, and only the author ever reads it.
BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
SET LOCAL search_path = public;
SET LOCAL lock_timeout = '5s';

CREATE TABLE trip_destination_drafts (
  trip_member_id uuid PRIMARY KEY,
  trip_id uuid NOT NULL,
  names text[] NOT NULL,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_trip_destination_drafts_member FOREIGN KEY (trip_member_id, trip_id)
    REFERENCES trip_members(id, trip_id),
  CONSTRAINT ck_trip_destination_drafts_names CHECK (
    cardinality(names) <= 20 AND array_position(names, NULL) IS NULL
  ),
  CONSTRAINT ck_trip_destination_drafts_version CHECK (version > 0)
);

INSERT INTO schema_migrations(version) VALUES ('V027');
COMMIT;
