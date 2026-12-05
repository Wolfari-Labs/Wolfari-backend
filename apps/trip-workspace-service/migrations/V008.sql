BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
SET LOCAL search_path = public;
ALTER TABLE selected_locations ADD COLUMN planning_facts jsonb CHECK (planning_facts IS NULL OR
  ((planning_facts->>'version' = 'dss-facts-v1' AND
    planning_facts ?& ARRAY['coordinates','region','hours','duration_minutes']) IS TRUE));
ALTER TABLE activities ADD COLUMN duration_minutes numeric CHECK(duration_minutes > 0),
  ADD COLUMN duration_origin text, ADD COLUMN duration_policy_version text,
  ADD CHECK ((duration_minutes IS NULL) = (duration_origin IS NULL)),
  ADD CHECK (duration_origin IS DISTINCT FROM 'POLICY_ESTIMATE' OR duration_policy_version IS NOT NULL);
ALTER TABLE recommendation_receipts ADD COLUMN evidence_hash varchar(128),
  ADD COLUMN apply_fingerprint varchar(128), ADD COLUMN apply_outcome jsonb,
  ADD COLUMN proposal_schema_version text;
CREATE TABLE dss_validation_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), trip_id uuid NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  base_plan_version integer NOT NULL, candidate_hash text NOT NULL, evidence_hash text NOT NULL,
  result_hash text NOT NULL, schema_version text NOT NULL, compact_input jsonb NOT NULL,
  leg_evidence jsonb NOT NULL, counts jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
  CHECK(expires_at > created_at)
);
CREATE INDEX ix_dss_validation_expiry ON dss_validation_snapshots(expires_at);
INSERT INTO schema_migrations(version) VALUES ('V008');
COMMIT;
