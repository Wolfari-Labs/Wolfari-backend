-- POI-CURATION: reversible decisions about one catalogue snapshot. Source rows in pois are never
-- edited or removed, so exact-name lookup, saved places and older snapshots keep working.
BEGIN;
DO $$ BEGIN IF current_database() <> 'travel_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
SET LOCAL search_path = public;

CREATE TABLE poi_curation_releases (
  id varchar(60) PRIMARY KEY,
  snapshot_id uuid NOT NULL REFERENCES poi_snapshots(id) ON DELETE CASCADE,
  manifest jsonb NOT NULL,
  is_active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz,
  CONSTRAINT ck_poi_curation_release_active CHECK (NOT is_active OR activated_at IS NOT NULL)
);
CREATE UNIQUE INDEX uq_poi_curation_releases_active ON poi_curation_releases(snapshot_id) WHERE is_active;
COMMENT ON TABLE poi_curation_releases IS 'One versioned set of entity and explore decisions for a POI snapshot; switch or roll back by moving is_active.';

-- One real-world place that several catalogue records may describe.
CREATE TABLE poi_entities (
  release_id varchar(60) NOT NULL REFERENCES poi_curation_releases(id) ON DELETE CASCADE,
  entity_id varchar(80) NOT NULL,
  canonical_key varchar(120) NOT NULL,
  name_vi varchar(255) NOT NULL,
  name_en varchar(255),
  aliases text[] NOT NULL DEFAULT '{}',
  -- Accent-folded, punctuation-free names of the entity and its SAME members.
  search_text text NOT NULL,
  PRIMARY KEY (release_id, entity_id),
  CONSTRAINT uq_poi_entities_canonical UNIQUE (release_id, canonical_key)
);

CREATE TABLE poi_entity_members (
  release_id varchar(60) NOT NULL,
  entity_id varchar(80) NOT NULL,
  wolfari_key varchar(120) NOT NULL,
  relation varchar(16) NOT NULL,
  method varchar(40) NOT NULL,
  evidence jsonb NOT NULL,
  decided_by varchar(80) NOT NULL,
  decided_at timestamptz NOT NULL,
  PRIMARY KEY (release_id, wolfari_key),
  CONSTRAINT fk_poi_entity_members_entity FOREIGN KEY (release_id, entity_id)
    REFERENCES poi_entities(release_id, entity_id) ON DELETE CASCADE,
  CONSTRAINT ck_poi_entity_members_relation CHECK (relation IN ('SAME','ACCESS_POINT','COMPONENT'))
);
CREATE INDEX ix_poi_entity_members_entity ON poi_entity_members(release_id, entity_id);
COMMENT ON COLUMN poi_entity_members.relation IS 'SAME shares one card; ACCESS_POINT serves navigation; COMPONENT keeps its own card below the parent.';

-- Sparse: a record without a row keeps the default behaviour of its category.
CREATE TABLE poi_curation (
  release_id varchar(60) NOT NULL REFERENCES poi_curation_releases(id) ON DELETE CASCADE,
  wolfari_key varchar(120) NOT NULL,
  explore_status varchar(12) NOT NULL,
  role varchar(16) NOT NULL,
  reasons text[] NOT NULL,
  method varchar(40) NOT NULL,
  evidence jsonb NOT NULL,
  decided_by varchar(80) NOT NULL,
  decided_at timestamptz NOT NULL,
  PRIMARY KEY (release_id, wolfari_key),
  CONSTRAINT ck_poi_curation_status CHECK (explore_status IN ('ELIGIBLE','REVIEW','EXCLUDED')),
  CONSTRAINT ck_poi_curation_role CHECK (role IN ('DESTINATION','SERVICE','ACCESS','UNKNOWN')),
  CONSTRAINT ck_poi_curation_reasons CHECK (cardinality(reasons) > 0)
);
COMMENT ON COLUMN poi_curation.explore_status IS 'ELIGIBLE has destination evidence; REVIEW ranks after undecided records; EXCLUDED never appears in browse lists but stays searchable by name.';

INSERT INTO schema_migrations(version) VALUES ('V011');
COMMIT;
