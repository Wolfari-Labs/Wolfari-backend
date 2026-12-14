-- Anchor already installed versions to this release without claiming to know the bytes
-- originally executed. New inserts record the runner's verified digest in the same transaction.
BEGIN;
DO $$ BEGIN IF current_database() <> 'automation_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
SET LOCAL search_path = public;

ALTER TABLE schema_migrations ADD COLUMN sha256 text, ADD COLUMN checksum_source text;
WITH receipts AS (
  SELECT key AS version, value->>'sha256' AS digest, value->>'source' AS source
  FROM jsonb_each(current_setting('wolfari.migration_receipts')::jsonb)
)
UPDATE schema_migrations AS h
SET sha256 = r.digest, checksum_source = r.source
FROM receipts AS r WHERE h.version = r.version;

ALTER TABLE schema_migrations
  ALTER COLUMN sha256 SET NOT NULL,
  ALTER COLUMN sha256 SET DEFAULT current_setting('wolfari.migration_sha256'),
  ALTER COLUMN checksum_source SET NOT NULL,
  ALTER COLUMN checksum_source SET DEFAULT 'executed',
  ADD CONSTRAINT ck_migration_sha256 CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT ck_migration_source CHECK (checksum_source IN ('baseline','executed'));

INSERT INTO schema_migrations(version) VALUES ('V011');
COMMIT;
