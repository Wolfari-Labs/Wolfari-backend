-- FREE garment is an explicit group choice; concrete garments remain REQUIRED in new polls.
BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;

CREATE OR REPLACE FUNCTION dresscode_v11_poll_option_rule_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.round_id IS NULL THEN RETURN NEW; END IF;
  -- Preserve options published before this migration and all of their voting evidence.
  IF TG_OP='UPDATE' AND NEW.round_id IS NOT DISTINCT FROM OLD.round_id
    AND NEW.attribute IS NOT DISTINCT FROM OLD.attribute
    AND NEW.value IS NOT DISTINCT FROM OLD.value THEN RETURN NEW; END IF;
  IF (NEW.attribute='COLOR' AND NEW.value->>'mode' IS DISTINCT FROM 'FIXED')
    OR (NEW.attribute='GARMENT' AND coalesce(NEW.value->>'mode','') NOT IN ('REQUIRED','FREE')) THEN
    RAISE EXCEPTION 'New poll options require a fixed color, a required garment or free garments'
      USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

INSERT INTO schema_migrations(version) VALUES('V015');
COMMIT;
