-- POI-PLANNING: what a local knows about a place, stored per curation release so that it is switched
-- and rolled back with the other decisions. Also records who accepted a release, and lets hours come
-- from the team. pois stays untouched.
BEGIN;
DO $$ BEGIN IF current_database() <> 'travel_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
SET LOCAL search_path = public;

ALTER TABLE poi_curation_releases
  ADD COLUMN approved_by varchar(80),
  ADD COLUMN approved_on date,
  ADD CONSTRAINT ck_poi_curation_release_approval CHECK ((approved_by IS NULL) = (approved_on IS NULL));
COMMENT ON COLUMN poi_curation_releases.approved_by IS 'Who accepted every record this release does not exclude. Scope and basis are in manifest.approval; it is not an on-site survey.';

ALTER TABLE poi_hours
  DROP CONSTRAINT ck_poi_hours_source,
  ADD CONSTRAINT ck_poi_hours_source CHECK (source IN ('team','website','openstreetmap','guide','knowledge'));
COMMENT ON COLUMN poi_hours.source IS 'team was decided by the project team; website and openstreetmap cite a record of the place; guide and knowledge are planning defaults.';

CREATE TABLE poi_planning (
  release_id varchar(60) NOT NULL REFERENCES poi_curation_releases(id) ON DELETE CASCADE,
  wolfari_key varchar(120) NOT NULL,
  -- Another record of the same place, which speaks for this one. NULL for the main record.
  main_key varchar(120),
  province_code varchar(2) NOT NULL,
  priority smallint NOT NULL,
  area varchar(80),
  duration_min integer NOT NULL,
  hours varchar(500),
  windows jsonb,
  preferred jsonb NOT NULL DEFAULT '[]',
  -- Good months, 1 to 12. NULL means all year.
  season smallint[],
  meals text[] NOT NULL DEFAULT '{}',
  indoor boolean,
  ticket_vnd_min bigint,
  ticket_vnd_max bigint,
  tip varchar(90),
  source varchar(300) NOT NULL,
  decided_by varchar(80) NOT NULL,
  PRIMARY KEY (release_id, wolfari_key),
  -- Deferred, so that a release can be inserted in any order.
  CONSTRAINT fk_poi_planning_main FOREIGN KEY (release_id, main_key)
    REFERENCES poi_planning(release_id, wolfari_key) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT ck_poi_planning_main CHECK (main_key <> wolfari_key),
  CONSTRAINT ck_poi_planning_province CHECK (province_code ~ '^[0-9]{2}$'),
  CONSTRAINT ck_poi_planning_priority CHECK (priority BETWEEN 1 AND 5),
  CONSTRAINT ck_poi_planning_duration CHECK (duration_min BETWEEN 5 AND 1440),
  CONSTRAINT ck_poi_planning_hours CHECK ((hours IS NULL) = (windows IS NULL)
    AND (windows IS NULL OR (jsonb_typeof(windows) = 'array' AND jsonb_array_length(windows) > 0))),
  CONSTRAINT ck_poi_planning_preferred CHECK (jsonb_typeof(preferred) = 'array'),
  CONSTRAINT ck_poi_planning_season CHECK (cardinality(season) > 0 AND season <@ ARRAY[1,2,3,4,5,6,7,8,9,10,11,12]::smallint[]),
  CONSTRAINT ck_poi_planning_meals CHECK (meals <@ ARRAY['BREAKFAST','LUNCH','DINNER','SNACK']),
  CONSTRAINT ck_poi_planning_ticket CHECK ((ticket_vnd_min IS NULL) = (ticket_vnd_max IS NULL)
    AND ticket_vnd_min >= 0 AND ticket_vnd_max >= ticket_vnd_min)
);
CREATE INDEX ix_poi_planning_highlights ON poi_planning(release_id, province_code, priority DESC) WHERE main_key IS NULL;
COMMENT ON TABLE poi_planning IS 'Planning profile of a place: how much it matters, how long it takes and when it is best. From data/poi/curation/planning.';

INSERT INTO schema_migrations(version) VALUES ('V014');
COMMIT;
