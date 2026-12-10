-- Remove cancelled Dresscode entries from listings while retaining their audit and ballot history.
BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;

ALTER TABLE dresscode_v11_proposals
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by uuid,
  ADD CONSTRAINT dresscode_v11_deleted_proposal_state CHECK (
    (deleted_at IS NULL AND deleted_by IS NULL) OR
    (deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND status='CANCELLED')
  );

CREATE FUNCTION dresscode_v11_proposal_deletion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM trips WHERE id=OLD.trip_id FOR UPDATE;
  IF OLD.deleted_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Deleted Dresscode history is immutable' USING ERRCODE='23514';
  END IF;
  IF ROW(NEW.deleted_at,NEW.deleted_by) IS DISTINCT FROM ROW(OLD.deleted_at,OLD.deleted_by) THEN
    IF OLD.status<>'CANCELLED' OR NEW.status<>'CANCELLED' OR NEW.deleted_at IS NULL
      OR NEW.deleted_by IS NULL
      OR EXISTS(SELECT 1 FROM dresscode_v11_decisions WHERE proposal_id=OLD.id AND active)
      OR EXISTS(SELECT 1 FROM dresscode_v11_rounds WHERE proposal_id=OLD.id AND status='OPEN') THEN
      RAISE EXCEPTION 'Only an inactive cancelled Dresscode can leave the listings'
        USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dresscode_v11_proposal_deletion
  BEFORE UPDATE ON dresscode_v11_proposals FOR EACH ROW
  EXECUTE FUNCTION dresscode_v11_proposal_deletion_guard();

INSERT INTO schema_migrations(version) VALUES('V024');
COMMIT;
