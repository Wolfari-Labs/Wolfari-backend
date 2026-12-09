-- A shared scope snapshot must not change the effect of an attribute omitted from a replacement.
BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;

CREATE FUNCTION dresscode_v11_replacement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE proposal record; prior record; preserved jsonb;
BEGIN
  -- Serialize every replacement against the latest scope history, including inactive heads.
  PERFORM 1 FROM trips WHERE id=NEW.trip_id FOR UPDATE;
  SELECT * INTO proposal FROM dresscode_v11_proposals
    WHERE id=NEW.proposal_id AND trip_id=NEW.trip_id AND scope_key=NEW.scope_key FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A decision must belong to its typed scope proposal' USING ERRCODE='23514';
  END IF;
  SELECT * INTO prior FROM dresscode_v11_decisions
    WHERE trip_id=NEW.trip_id AND scope_key=NEW.scope_key
    ORDER BY scope_version DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    IF NEW.scope_version<>1 OR NEW.superseded_id IS NOT NULL
      OR (NEW.attributes-proposal.required_attributes)<>'{}'::jsonb THEN
      RAISE EXCEPTION 'A first decision must contain only its requested attributes at scope version one'
        USING ERRCODE='23514';
    END IF;
  ELSE
    IF NEW.superseded_id IS DISTINCT FROM prior.id
      OR NEW.scope_version::bigint<>prior.scope_version::bigint+1 THEN
      RAISE EXCEPTION 'A replacement must supersede the latest scope decision at its next version'
        USING ERRCODE='23514';
    END IF;
    preserved:=prior.attributes-proposal.required_attributes;
    IF (NEW.attributes-proposal.required_attributes) IS DISTINCT FROM preserved THEN
      RAISE EXCEPTION 'An unrequested attribute and its confirmation source must be preserved exactly'
        USING ERRCODE='23514';
    END IF;
    IF preserved<>'{}'::jsonb AND (
      NEW.snapshot->'selection_mode' IS DISTINCT FROM prior.snapshot->'selection_mode'
      OR NEW.snapshot->'activity_ids' IS DISTINCT FROM prior.snapshot->'activity_ids'
    ) THEN
      RAISE EXCEPTION 'Changing shared scope selection requires replacing every existing attribute'
        USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER dresscode_v11_decision_replacement
  BEFORE INSERT ON dresscode_v11_decisions
  FOR EACH ROW EXECUTE FUNCTION dresscode_v11_replacement_guard();

INSERT INTO schema_migrations(version) VALUES('V013');
COMMIT;
