-- Open polls may accept new options; published options and their votes stay intact.
BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
CREATE OR REPLACE FUNCTION dresscode_lock_options() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE proposal_status text; proposal uuid;
BEGIN
  proposal := CASE WHEN TG_OP='DELETE' THEN OLD.proposal_id ELSE NEW.proposal_id END;
  SELECT status INTO proposal_status FROM dresscode_proposals WHERE id=proposal FOR UPDATE;
  IF proposal_status='DRAFT' THEN
    RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP='INSERT' AND proposal_status='VOTING' THEN
    PERFORM 1 FROM dresscode_polls
      WHERE proposal_id=proposal AND status='OPEN' AND closes_at>clock_timestamp()
      FOR UPDATE;
    IF FOUND THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Published dresscode choices cannot change; additions require an open poll'
    USING ERRCODE='23514';
END $$;
INSERT INTO schema_migrations(version) VALUES('V010');
COMMIT;
