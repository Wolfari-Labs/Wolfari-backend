-- DSS preparation. Existing snapshots retain their original values and semantics.
BEGIN;
DO $$ BEGIN IF current_database() <> 'travel_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
SET LOCAL search_path = public;
ALTER TABLE pois DROP CONSTRAINT pois_source_dataset_check;
ALTER TABLE pois ADD CONSTRAINT pois_source_dataset_check CHECK (source_dataset IN ('golden','overture','osm'));
ALTER TABLE pois
  ADD COLUMN planning_facts jsonb CHECK (planning_facts IS NULL OR
    ((planning_facts->>'version' = 'dss-facts-v1' AND
      planning_facts ?& ARRAY['coordinates','region','hours','duration_minutes']) IS TRUE)),
  ADD COLUMN operating_status text,
  ADD COLUMN discoverable boolean NOT NULL DEFAULT true;
CREATE TABLE dss_source_dispositions (
  snapshot_id uuid NOT NULL REFERENCES poi_snapshots(id) ON DELETE CASCADE,
  source text NOT NULL, source_id text NOT NULL, wolfari_key text, province_code text,
  category text, disposition text NOT NULL, reason text, license text,
  PRIMARY KEY (snapshot_id,source,source_id),
  CHECK (disposition IN ('accepted','merged','out-of-scope','excluded-by-rule','quarantined')),
  CHECK (disposition NOT IN ('accepted','merged') OR wolfari_key IS NOT NULL),
  CHECK (disposition <> 'quarantined' OR reason IS NOT NULL)
);
CREATE INDEX ix_dss_disposition_mapping ON dss_source_dispositions(snapshot_id,wolfari_key)
  WHERE wolfari_key IS NOT NULL;
CREATE TABLE dss_enrichment_jobs (
  place_key text NOT NULL, source text NOT NULL, field text NOT NULL, revision text NOT NULL,
  status text NOT NULL CHECK(status IN ('pending','leased','complete','blocked','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts >= 0), lease_token uuid, lease_until timestamptz,
  last_attempt_at timestamptz, fetched_at timestamptz, output_hash text, error_code text,
  PRIMARY KEY(place_key,source,field,revision),
  CHECK ((status='leased') = (lease_token IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE TABLE dss_snapshot_transitions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  previous_id uuid, current_id uuid NOT NULL, action text NOT NULL CHECK(action IN ('activate','rollback')),
  transitioned_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO schema_migrations(version) VALUES ('V007');
COMMIT;
