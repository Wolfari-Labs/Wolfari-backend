-- New poll choices are concrete colors/required garments; published historical options keep their meaning.
BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;

CREATE OR REPLACE FUNCTION dresscode_v11_valid_rule(attribute_name text, rule jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE mode text;
BEGIN
  IF jsonb_typeof(rule) IS DISTINCT FROM 'object'
    OR jsonb_typeof(rule->'mode') IS DISTINCT FROM 'string' THEN RETURN false; END IF;
  mode := rule->>'mode';
  IF mode IN ('FREE','INHERIT') THEN
    RETURN rule - 'mode' = '{}'::jsonb;
  END IF;
  IF attribute_name='COLOR' AND mode='FIXED' THEN
    RETURN coalesce(rule - ARRAY['mode','primary_color']::text[] = '{}'::jsonb
      AND jsonb_typeof(rule->'primary_color')='object'
      AND ((rule->'primary_color') - ARRAY['name_vi','hex']::text[]) = '{}'::jsonb
      AND jsonb_typeof(rule->'primary_color'->'name_vi')='string'
      AND jsonb_typeof(rule->'primary_color'->'hex')='string'
      AND coalesce(length(btrim(rule->'primary_color'->>'name_vi')),0) BETWEEN 1 AND 80
      AND coalesce(rule->'primary_color'->>'hex','') ~ '^#[0-9A-Fa-f]{6}$',false);
  END IF;
  IF attribute_name='GARMENT' AND mode IN ('REQUIRED','RECOMMENDED') THEN
    IF rule - ARRAY['mode','name','accepted_variants']::text[] <> '{}'::jsonb
      OR jsonb_typeof(rule->'name') IS DISTINCT FROM 'string'
      OR coalesce(length(btrim(rule->>'name')),0) NOT BETWEEN 1 AND 100
      OR jsonb_typeof(rule->'accepted_variants') IS DISTINCT FROM 'array' THEN
      RETURN false;
    END IF;
    IF jsonb_array_length(rule->'accepted_variants') NOT BETWEEN 0 AND 20 THEN RETURN false; END IF;
    RETURN NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(rule->'accepted_variants') item
      WHERE jsonb_typeof(item)<>'string'
        OR length(btrim(item #>> '{}')) NOT BETWEEN 1 AND 100
    ) AND (
      SELECT count(DISTINCT lower(normalize(btrim(item #>> '{}'),NFKC)))
      FROM jsonb_array_elements(rule->'accepted_variants') item
    )=jsonb_array_length(rule->'accepted_variants');
  END IF;
  RETURN false;
END $$;

CREATE FUNCTION dresscode_v11_poll_option_rule_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.round_id IS NULL THEN RETURN NEW; END IF;
  -- No rewrite or restriction of reads/votes/confirmation for options published before this migration.
  IF TG_OP='UPDATE' AND NEW.round_id IS NOT DISTINCT FROM OLD.round_id
    AND NEW.attribute IS NOT DISTINCT FROM OLD.attribute
    AND NEW.value IS NOT DISTINCT FROM OLD.value THEN RETURN NEW; END IF;
  IF (NEW.attribute='COLOR' AND NEW.value->>'mode' IS DISTINCT FROM 'FIXED')
    OR (NEW.attribute='GARMENT' AND NEW.value->>'mode' IS DISTINCT FROM 'REQUIRED') THEN
    RAISE EXCEPTION 'New poll options require a fixed color or a required garment'
      USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER dresscode_v11_poll_option_rule
  BEFORE INSERT OR UPDATE ON dresscode_v11_options
  FOR EACH ROW EXECUTE FUNCTION dresscode_v11_poll_option_rule_guard();

INSERT INTO schema_migrations(version) VALUES('V014');
COMMIT;
