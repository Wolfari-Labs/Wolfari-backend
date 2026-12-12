-- Complete outfit ballots retain the two typed rules under one shared combination.
-- Existing independent ballots remain unchanged because their combination_id is NULL.
BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;

ALTER TABLE dresscode_v11_options ADD COLUMN combination_id uuid;
CREATE UNIQUE INDEX uq_dresscode_v11_combination_attribute
  ON dresscode_v11_options(proposal_id,coalesce(round_id,'00000000-0000-0000-0000-000000000000'::uuid),combination_id,attribute)
  WHERE combination_id IS NOT NULL;

CREATE FUNCTION dresscode_v11_combination_options_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bucket record;
BEGIN
  IF TG_OP='DELETE' THEN bucket:=OLD; ELSE bucket:=NEW; END IF;
    IF EXISTS(SELECT 1 FROM dresscode_v11_options WHERE proposal_id=bucket.proposal_id
      AND round_id IS NOT DISTINCT FROM bucket.round_id AND combination_id IS NOT NULL) THEN
      IF NOT EXISTS(SELECT 1 FROM dresscode_v11_proposals WHERE id=bucket.proposal_id
        AND required_attributes @> ARRAY['COLOR','GARMENT']::text[])
        OR (bucket.round_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dresscode_v11_rounds
          WHERE id=bucket.round_id AND attributes @> ARRAY['COLOR','GARMENT']::text[]))
        OR EXISTS(SELECT 1 FROM dresscode_v11_options WHERE proposal_id=bucket.proposal_id
        AND round_id IS NOT DISTINCT FROM bucket.round_id AND
        (combination_id IS NULL OR
          (attribute='COLOR' AND value->>'mode' NOT IN ('FIXED','FREE')) OR
          (attribute='GARMENT' AND value->>'mode' NOT IN ('REQUIRED','FREE'))))
        OR EXISTS(SELECT combination_id FROM dresscode_v11_options
          WHERE proposal_id=bucket.proposal_id AND round_id IS NOT DISTINCT FROM bucket.round_id
          GROUP BY combination_id HAVING count(*)<>2 OR count(DISTINCT attribute)<>2) THEN
        RAISE EXCEPTION 'Complete color and garment combinations required' USING ERRCODE='23514';
      END IF;
    END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER dresscode_v11_complete_combinations
  AFTER INSERT OR UPDATE OR DELETE ON dresscode_v11_options DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dresscode_v11_combination_options_guard();

CREATE FUNCTION dresscode_v11_combination_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.round_id IS NOT NULL AND NEW.combination_id IS DISTINCT FROM OLD.combination_id THEN
    RAISE EXCEPTION 'Published combination identity is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dresscode_v11_combination_identity
  BEFORE UPDATE ON dresscode_v11_options FOR EACH ROW EXECUTE FUNCTION dresscode_v11_combination_identity_guard();

CREATE FUNCTION dresscode_v11_combination_vote_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE answer_count integer; combination_count integer;
BEGIN
  IF EXISTS(SELECT 1 FROM dresscode_v11_options WHERE round_id=NEW.poll_id AND combination_id IS NOT NULL) THEN
    SELECT count(*),count(DISTINCT o.combination_id) INTO answer_count,combination_count
      FROM dresscode_v11_votes v JOIN dresscode_v11_options o ON o.id=v.option_id
      WHERE v.poll_id=NEW.poll_id AND v.member_id=NEW.member_id AND o.combination_id IS NOT NULL;
    IF answer_count<>2 OR combination_count<>1 THEN
      RAISE EXCEPTION 'A ballot must choose one complete combination' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER dresscode_v11_combination_ballot
  AFTER INSERT OR UPDATE ON dresscode_v11_votes DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dresscode_v11_combination_vote_guard();

CREATE FUNCTION dresscode_v11_combination_decision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE selected_count integer; combination_count integer;
BEGIN
  IF EXISTS(SELECT 1 FROM jsonb_each(NEW.attributes) a JOIN dresscode_v11_options o
    ON o.id=(a.value->'provenance'->>'option_id')::uuid
    WHERE o.proposal_id=NEW.proposal_id AND o.combination_id IS NOT NULL) THEN
    SELECT count(*),count(DISTINCT o.combination_id) INTO selected_count,combination_count
      FROM jsonb_each(NEW.attributes) a JOIN dresscode_v11_options o
      ON o.id=(a.value->'provenance'->>'option_id')::uuid
      WHERE o.proposal_id=NEW.proposal_id AND o.combination_id IS NOT NULL;
    IF selected_count<>2 OR combination_count<>1 THEN
      RAISE EXCEPTION 'A decision must choose one complete combination' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dresscode_v11_combination_decision
  BEFORE INSERT OR UPDATE ON dresscode_v11_decisions FOR EACH ROW
  EXECUTE FUNCTION dresscode_v11_combination_decision_guard();

INSERT INTO schema_migrations(version) VALUES('V019');
COMMIT;
