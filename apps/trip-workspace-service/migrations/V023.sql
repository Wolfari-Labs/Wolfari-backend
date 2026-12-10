-- Freeze published content immediately; members may append choices to a live round after voting.
BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;

CREATE OR REPLACE FUNCTION dresscode_v11_proposal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM trips WHERE id=OLD.trip_id FOR UPDATE;
  IF NEW.id<>OLD.id OR NEW.trip_id<>OLD.trip_id THEN
    RAISE EXCEPTION 'Dresscode proposal identity is immutable' USING ERRCODE='23514';
  END IF;
  IF ROW(NEW.scope_type,NEW.scope_key,NEW.target_id,NEW.plan_date,NEW.session,NEW.title,
      NEW.instruction,NEW.required_attributes,NEW.selection_mode,NEW.activity_ids,NEW.base_fingerprint)
      IS DISTINCT FROM
     ROW(OLD.scope_type,OLD.scope_key,OLD.target_id,OLD.plan_date,OLD.session,OLD.title,
      OLD.instruction,OLD.required_attributes,OLD.selection_mode,OLD.activity_ids,OLD.base_fingerprint)
    AND EXISTS(SELECT 1 FROM dresscode_v11_rounds WHERE proposal_id=OLD.id) THEN
    RAISE EXCEPTION 'Dresscode proposal content is immutable after publication' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION dresscode_v11_option_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE selected record; proposal record; round_row record; asset_count integer; published boolean;
BEGIN
  IF TG_OP='DELETE' THEN selected:=OLD; ELSE selected:=NEW; END IF;
  PERFORM 1 FROM trips WHERE id=selected.trip_id FOR UPDATE;
  SELECT * INTO proposal FROM dresscode_v11_proposals
    WHERE id=selected.proposal_id AND trip_id=selected.trip_id FOR UPDATE;
  IF NOT FOUND OR proposal.status IN ('CONFIRMED','CANCELLED') THEN
    RAISE EXCEPTION 'Published proposal options cannot be edited' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' AND
    ROW(NEW.id,NEW.trip_id,NEW.proposal_id,NEW.attribute)
      IS DISTINCT FROM ROW(OLD.id,OLD.trip_id,OLD.proposal_id,OLD.attribute) THEN
    RAISE EXCEPTION 'Option identity is immutable' USING ERRCODE='23514';
  END IF;
  SELECT EXISTS(SELECT 1 FROM dresscode_v11_rounds WHERE proposal_id=selected.proposal_id)
    INTO published;
  IF TG_OP IN ('UPDATE','DELETE') THEN
    IF OLD.round_id IS NOT NULL THEN
      RAISE EXCEPTION 'Published option content is immutable' USING ERRCODE='23514';
    END IF;
    IF published AND (
      TG_OP='DELETE' OR NEW.round_id IS NULL OR
      (to_jsonb(NEW)-'round_id') IS DISTINCT FROM (to_jsonb(OLD)-'round_id')
    ) THEN
      RAISE EXCEPTION 'Published proposal draft options are immutable' USING ERRCODE='23514';
    END IF;
  END IF;
  IF selected.round_id IS NOT NULL THEN
    SELECT * INTO round_row FROM dresscode_v11_rounds
      WHERE id=selected.round_id AND proposal_id=selected.proposal_id
        AND trip_id=selected.trip_id FOR UPDATE;
    IF NOT FOUND OR round_row.status<>'OPEN' OR round_row.closes_at<=clock_timestamp()
      OR NOT (selected.attribute=ANY(round_row.attributes)) THEN
      RAISE EXCEPTION 'New options require an open unexpired round' USING ERRCODE='23514';
    END IF;
  ELSIF published OR proposal.status<>'DRAFT' THEN
    RAISE EXCEPTION 'New draft options require an unpublished draft' USING ERRCODE='23514';
  END IF;
  IF TG_OP<>'DELETE' THEN
    SELECT count(DISTINCT id) INTO asset_count FROM dresscode_v11_media_assets
      WHERE id=ANY(NEW.media_ids) AND trip_id=NEW.trip_id AND status<>'HIDDEN';
    IF asset_count<>cardinality(NEW.media_ids) THEN
      RAISE EXCEPTION 'Images must be distinct assets of the same trip' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN selected;
END $$;

INSERT INTO schema_migrations(version) VALUES('V023');
COMMIT;
