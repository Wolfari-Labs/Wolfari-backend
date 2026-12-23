-- POI-HOURS: opening hours collected for a curation release. Low confidence by design: they guide
-- trip planning and never prove that a place is open. pois.opening_hours stays untouched.
BEGIN;
DO $$ BEGIN IF current_database() <> 'travel_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
SET LOCAL search_path = public;

CREATE TABLE poi_hours (
  release_id varchar(60) NOT NULL REFERENCES poi_curation_releases(id) ON DELETE CASCADE,
  wolfari_key varchar(120) NOT NULL,
  hours varchar(500) NOT NULL,
  windows jsonb NOT NULL,
  source varchar(20) NOT NULL,
  reference varchar(300) NOT NULL,
  collected_on date NOT NULL,
  PRIMARY KEY (release_id, wolfari_key),
  CONSTRAINT ck_poi_hours_source CHECK (source IN ('website','openstreetmap','guide','knowledge')),
  CONSTRAINT ck_poi_hours_windows CHECK (jsonb_typeof(windows) = 'array' AND jsonb_array_length(windows) > 0)
);
COMMENT ON COLUMN poi_hours.source IS 'website and openstreetmap cite a record of the place; guide and knowledge are planning defaults.';

INSERT INTO schema_migrations(version) VALUES ('V012');
COMMIT;
