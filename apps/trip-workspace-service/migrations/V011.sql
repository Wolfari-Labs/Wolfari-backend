-- Typed Dresscode V1.1 uses additive tables. Published legacy decisions and votes remain intact.
BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;

CREATE FUNCTION dresscode_v11_valid_rule(attribute_name text, rule jsonb)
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
    IF jsonb_array_length(rule->'accepted_variants') NOT BETWEEN 1 AND 20 THEN RETURN false; END IF;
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

CREATE FUNCTION dresscode_v11_valid_attributes(value jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE item record;
BEGIN
  IF jsonb_typeof(value) IS DISTINCT FROM 'object' OR value='{}'::jsonb THEN
    RETURN false;
  END IF;
  FOR item IN SELECT key, val FROM jsonb_each(value) AS attrs(key,val) LOOP
    IF item.key NOT IN ('COLOR','GARMENT')
      OR jsonb_typeof(item.val) IS DISTINCT FROM 'object'
      OR NOT dresscode_v11_valid_rule(item.key,item.val->'rule')
      OR jsonb_typeof(item.val->'provenance') IS DISTINCT FROM 'object'
      OR coalesce(item.val->'provenance'->>'origin','') NOT IN ('DIRECT','POLL','LEGACY_UNKNOWN')
    THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END $$;

CREATE TABLE dresscode_v11_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES trips(id),
  scope_type text NOT NULL CHECK(scope_type IN ('TRIP','DAY','SESSION','ACTIVITY')),
  scope_key text NOT NULL,
  target_id text,
  plan_date date,
  session text,
  title varchar(100) NOT NULL CHECK(length(btrim(title))>0),
  instruction text CHECK(length(instruction)<=10000),
  status text NOT NULL DEFAULT 'DRAFT'
    CHECK(status IN ('DRAFT','VOTING','CLOSED','CONFIRMED','CANCELLED')),
  version integer NOT NULL DEFAULT 1 CHECK(version>0),
  required_attributes text[] NOT NULL,
  selection_mode text NOT NULL DEFAULT 'ALL' CHECK(selection_mode IN ('ALL','SELECTED')),
  activity_ids uuid[] NOT NULL DEFAULT '{}',
  base_fingerprint text NOT NULL DEFAULT '',
  ready_results jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(ready_results)='object'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(id,trip_id),
  UNIQUE(id,trip_id,scope_key),
  CHECK (
    required_attributes <@ ARRAY['COLOR','GARMENT']::text[]
    AND cardinality(required_attributes) BETWEEN 1 AND 2
    AND array_position(required_attributes,NULL) IS NULL
    AND (cardinality(required_attributes)=1 OR required_attributes[1]<>required_attributes[2])
  ),
  CHECK(cardinality(activity_ids)<=200 AND array_position(activity_ids,NULL) IS NULL),
  CHECK(
    (selection_mode='ALL' AND cardinality(activity_ids)=0) OR
    (selection_mode='SELECTED' AND cardinality(activity_ids)>0 AND scope_type<>'ACTIVITY')
  ),
  CHECK(
    (scope_type='TRIP' AND scope_key='TRIP' AND target_id IS NULL AND plan_date IS NULL AND session IS NULL) OR
    (scope_type='ACTIVITY' AND target_id ~ '^[0-9a-f-]{36}$' AND scope_key='ACTIVITY:'||target_id
      AND plan_date IS NULL AND session IS NULL) OR
    (scope_type='DAY' AND plan_date IS NOT NULL
      AND (target_id IS NULL OR target_id=to_char(plan_date,'YYYY-MM-DD'))
      AND scope_key='DAY:'||to_char(plan_date,'YYYY-MM-DD') AND session IS NULL) OR
    (scope_type='SESSION' AND plan_date IS NOT NULL AND target_id IS NULL
      AND session IN ('MORNING','AFTERNOON','EVENING')
      AND scope_key='SESSION:'||to_char(plan_date,'YYYY-MM-DD')||':'||session)
  )
);
CREATE UNIQUE INDEX uq_dresscode_v11_pending_scope
  ON dresscode_v11_proposals(trip_id,scope_key) WHERE status IN ('DRAFT','VOTING','CLOSED');
CREATE INDEX ix_dresscode_v11_proposals_trip ON dresscode_v11_proposals(trip_id,created_at,id);

CREATE TABLE dresscode_v11_rounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  round_number integer NOT NULL CHECK(round_number>0),
  attributes text[] NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','CLOSED','CANCELLED')),
  version integer NOT NULL DEFAULT 1 CHECK(version>0),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closes_at timestamptz NOT NULL,
  cutoff_at timestamptz,
  first_vote_at timestamptz,
  results jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(results)='object'),
  opened_by uuid NOT NULL,
  UNIQUE(id,trip_id,proposal_id),
  UNIQUE(id,trip_id),
  UNIQUE(proposal_id,round_number),
  FOREIGN KEY(proposal_id,trip_id) REFERENCES dresscode_v11_proposals(id,trip_id),
  CHECK(
    attributes <@ ARRAY['COLOR','GARMENT']::text[]
    AND cardinality(attributes) BETWEEN 1 AND 2
    AND array_position(attributes,NULL) IS NULL
    AND (cardinality(attributes)=1 OR attributes[1]<>attributes[2])
  ),
  CHECK(closes_at>opened_at),
  CHECK(first_vote_at IS NULL OR first_vote_at>=opened_at),
  CHECK(
    (status='OPEN' AND cutoff_at IS NULL) OR
    (status='CLOSED' AND cutoff_at IS NOT NULL AND cutoff_at>=opened_at AND cutoff_at<=closes_at) OR
    (status='CANCELLED' AND (cutoff_at IS NULL OR cutoff_at>=opened_at))
  )
);
CREATE UNIQUE INDEX uq_dresscode_v11_open_round ON dresscode_v11_rounds(proposal_id) WHERE status='OPEN';
CREATE INDEX ix_dresscode_v11_rounds_due ON dresscode_v11_rounds(closes_at) WHERE status='OPEN';

CREATE TABLE dresscode_v11_media_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES trips(id),
  uploader_id uuid NOT NULL,
  storage_key text NOT NULL UNIQUE,
  source text NOT NULL DEFAULT 'UPLOAD' CHECK(source IN ('UPLOAD','LIBRARY')),
  library_asset_id text,
  status text NOT NULL DEFAULT 'STAGED' CHECK(status IN ('STAGED','AVAILABLE','HIDDEN')),
  mime_type text NOT NULL DEFAULT 'image/jpeg' CHECK(mime_type='image/jpeg'),
  size_bytes integer NOT NULL CHECK(size_bytes BETWEEN 1 AND 2097152),
  caption varchar(1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  hidden_at timestamptz,
  hidden_by uuid,
  UNIQUE(id,trip_id),
  CHECK(storage_key LIKE 'trips/'||trip_id::text||'/dress-images/%'),
  CHECK((status='HIDDEN' AND hidden_at IS NOT NULL AND hidden_by IS NOT NULL)
    OR (status<>'HIDDEN' AND hidden_at IS NULL AND hidden_by IS NULL))
);

CREATE TABLE dresscode_v11_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  round_id uuid,
  attribute text NOT NULL CHECK(attribute IN ('COLOR','GARMENT')),
  label varchar(100) NOT NULL CHECK(length(btrim(label))>0),
  value jsonb NOT NULL,
  position integer NOT NULL CHECK(position BETWEEN 0 AND 9),
  media_ids uuid[] NOT NULL DEFAULT '{}',
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(id,round_id,attribute,proposal_id,trip_id),
  UNIQUE(proposal_id,round_id,attribute,position),
  FOREIGN KEY(proposal_id,trip_id) REFERENCES dresscode_v11_proposals(id,trip_id),
  FOREIGN KEY(round_id,trip_id,proposal_id) REFERENCES dresscode_v11_rounds(id,trip_id,proposal_id),
  CHECK(dresscode_v11_valid_rule(attribute,value)),
  CHECK(cardinality(media_ids)<=6 AND array_position(media_ids,NULL) IS NULL)
);
CREATE UNIQUE INDEX uq_dresscode_v11_draft_option_position
  ON dresscode_v11_options(proposal_id,attribute,position) WHERE round_id IS NULL;
CREATE INDEX ix_dresscode_v11_options_proposal ON dresscode_v11_options(proposal_id,round_id,attribute,position);

CREATE TABLE dresscode_v11_votes (
  poll_id uuid NOT NULL,
  trip_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  attribute text NOT NULL CHECK(attribute IN ('COLOR','GARMENT')),
  member_id uuid NOT NULL,
  option_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(poll_id,attribute,member_id),
  FOREIGN KEY(poll_id,trip_id,proposal_id) REFERENCES dresscode_v11_rounds(id,trip_id,proposal_id),
  FOREIGN KEY(member_id,trip_id) REFERENCES trip_members(id,trip_id),
  FOREIGN KEY(option_id,poll_id,attribute,proposal_id,trip_id)
    REFERENCES dresscode_v11_options(id,round_id,attribute,proposal_id,trip_id)
);

CREATE TABLE dresscode_v11_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  scope_key text NOT NULL,
  scope_version integer NOT NULL CHECK(scope_version>0),
  active boolean NOT NULL DEFAULT true,
  attributes jsonb NOT NULL CHECK(dresscode_v11_valid_attributes(attributes)),
  snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'),
  coverage uuid[] NOT NULL DEFAULT '{}',
  superseded_id uuid,
  decided_by uuid NOT NULL,
  effective_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  UNIQUE(id,trip_id,scope_key),
  UNIQUE(trip_id,scope_key,scope_version),
  FOREIGN KEY(proposal_id,trip_id,scope_key) REFERENCES dresscode_v11_proposals(id,trip_id,scope_key),
  FOREIGN KEY(superseded_id,trip_id,scope_key) REFERENCES dresscode_v11_decisions(id,trip_id,scope_key),
  CHECK(array_position(coverage,NULL) IS NULL),
  CHECK((active AND ended_at IS NULL) OR (NOT active AND ended_at IS NOT NULL))
);
CREATE UNIQUE INDEX uq_dresscode_v11_active_scope
  ON dresscode_v11_decisions(trip_id,scope_key) WHERE active;

CREATE TABLE dresscode_v11_session_assignments (
  activity_id uuid PRIMARY KEY,
  trip_id uuid NOT NULL,
  session text NOT NULL CHECK(session IN ('MORNING','AFTERNOON','EVENING')),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY(activity_id,trip_id) REFERENCES activities(id,trip_id) ON DELETE CASCADE
);

CREATE FUNCTION dresscode_v11_proposal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM trips WHERE id=OLD.trip_id FOR UPDATE;
  IF NEW.id<>OLD.id OR NEW.trip_id<>OLD.trip_id THEN
    RAISE EXCEPTION 'Dresscode proposal identity is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.required_attributes IS DISTINCT FROM OLD.required_attributes
    AND EXISTS(SELECT 1 FROM dresscode_v11_rounds WHERE proposal_id=OLD.id) THEN
    RAISE EXCEPTION 'Required attributes cannot be reduced after a round opens' USING ERRCODE='23514';
  END IF;
  IF ROW(NEW.scope_type,NEW.scope_key,NEW.target_id,NEW.plan_date,NEW.session,NEW.title,
      NEW.instruction,NEW.selection_mode,NEW.activity_ids,NEW.base_fingerprint)
      IS DISTINCT FROM
     ROW(OLD.scope_type,OLD.scope_key,OLD.target_id,OLD.plan_date,OLD.session,OLD.title,
      OLD.instruction,OLD.selection_mode,OLD.activity_ids,OLD.base_fingerprint)
    AND EXISTS(SELECT 1 FROM dresscode_v11_rounds
      WHERE proposal_id=OLD.id AND first_vote_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Dresscode proposal content is locked after the first vote' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dresscode_v11_proposal_content
  BEFORE UPDATE ON dresscode_v11_proposals FOR EACH ROW EXECUTE FUNCTION dresscode_v11_proposal_guard();

CREATE FUNCTION dresscode_v11_round_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE eligible_count integer; completed_count integer;
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Dresscode rounds are retained as history' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM trips WHERE id=NEW.trip_id FOR UPDATE;
  IF TG_OP='INSERT' THEN
    IF NOT EXISTS(SELECT 1 FROM dresscode_v11_proposals
      WHERE id=NEW.proposal_id AND trip_id=NEW.trip_id AND required_attributes @> NEW.attributes
        AND status NOT IN ('CONFIRMED','CANCELLED')) THEN
      RAISE EXCEPTION 'Round questions must belong to the pending proposal' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.id,NEW.trip_id,NEW.proposal_id,NEW.round_number,NEW.attributes,NEW.opened_at,NEW.closes_at,NEW.opened_by)
    IS DISTINCT FROM
     ROW(OLD.id,OLD.trip_id,OLD.proposal_id,OLD.round_number,OLD.attributes,OLD.opened_at,OLD.closes_at,OLD.opened_by) THEN
    RAISE EXCEPTION 'Published round identity, questions and deadline are immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.first_vote_at IS NOT NULL AND NEW.first_vote_at IS DISTINCT FROM OLD.first_vote_at THEN
    RAISE EXCEPTION 'The first-vote lock cannot be reset' USING ERRCODE='23514';
  END IF;
  IF OLD.status<>'OPEN' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Closed round results are frozen' USING ERRCODE='23514';
  END IF;
  IF NEW.status='CLOSED' AND OLD.status='OPEN' THEN
    IF clock_timestamp()>=OLD.closes_at THEN
      IF NEW.cutoff_at IS DISTINCT FROM OLD.closes_at THEN
        RAISE EXCEPTION 'Expired round cutoff must equal its published deadline' USING ERRCODE='23514';
      END IF;
    ELSE
      SELECT count(*) INTO eligible_count FROM trip_members
        WHERE trip_id=NEW.trip_id AND left_at IS NULL;
      SELECT count(*) INTO completed_count FROM trip_members m
        WHERE m.trip_id=NEW.trip_id AND m.left_at IS NULL
          AND NOT EXISTS(SELECT 1 FROM unnest(OLD.attributes) a(attribute)
            WHERE NOT EXISTS(SELECT 1 FROM dresscode_v11_votes v
              WHERE v.poll_id=OLD.id AND v.member_id=m.id AND v.attribute=a.attribute));
      IF eligible_count=0 OR completed_count<>eligible_count
        OR NEW.cutoff_at IS NULL OR NEW.cutoff_at>clock_timestamp() THEN
        RAISE EXCEPTION 'Early closure requires every current member to answer every question'
          USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dresscode_v11_round_lifecycle
  BEFORE INSERT OR UPDATE OR DELETE ON dresscode_v11_rounds
  FOR EACH ROW EXECUTE FUNCTION dresscode_v11_round_guard();

CREATE FUNCTION dresscode_v11_option_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE selected record; proposal record; round_row record; asset_count integer;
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
  IF TG_OP='UPDATE' AND OLD.round_id IS NOT NULL AND NEW.round_id IS DISTINCT FROM OLD.round_id THEN
    RAISE EXCEPTION 'Published options cannot move to another round' USING ERRCODE='23514';
  END IF;
  IF selected.round_id IS NOT NULL THEN
    SELECT * INTO round_row FROM dresscode_v11_rounds WHERE id=selected.round_id FOR UPDATE;
    IF NOT FOUND OR round_row.status<>'OPEN' OR round_row.closes_at<=clock_timestamp()
      OR round_row.first_vote_at IS NOT NULL OR NOT (selected.attribute=ANY(round_row.attributes)) THEN
      RAISE EXCEPTION 'Round options are locked' USING ERRCODE='23514';
    END IF;
  ELSIF EXISTS(SELECT 1 FROM dresscode_v11_rounds WHERE proposal_id=selected.proposal_id
      AND status='OPEN' AND first_vote_at IS NOT NULL) THEN
    RAISE EXCEPTION 'The first vote locks every question in the round' USING ERRCODE='23514';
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
CREATE TRIGGER dresscode_v11_option_content
  BEFORE INSERT OR UPDATE OR DELETE ON dresscode_v11_options
  FOR EACH ROW EXECUTE FUNCTION dresscode_v11_option_guard();

CREATE FUNCTION dresscode_v11_vote_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE round_row record;
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Votes are retained as history' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM trips WHERE id=NEW.trip_id FOR UPDATE;
  SELECT * INTO round_row FROM dresscode_v11_rounds
    WHERE id=NEW.poll_id AND trip_id=NEW.trip_id AND proposal_id=NEW.proposal_id FOR UPDATE;
  IF NOT FOUND OR round_row.status<>'OPEN' OR round_row.closes_at<=clock_timestamp()
    OR NOT(NEW.attribute=ANY(round_row.attributes)) THEN
    RAISE EXCEPTION 'Voting is closed or the question does not belong to this round' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM trip_members WHERE id=NEW.member_id AND trip_id=NEW.trip_id
    AND left_at IS NULL AND joined_at<=clock_timestamp()) THEN
    RAISE EXCEPTION 'Only a current trip member can vote' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' AND
    ROW(NEW.poll_id,NEW.trip_id,NEW.proposal_id,NEW.attribute,NEW.member_id)
      IS DISTINCT FROM ROW(OLD.poll_id,OLD.trip_id,OLD.proposal_id,OLD.attribute,OLD.member_id) THEN
    RAISE EXCEPTION 'Vote identity is immutable' USING ERRCODE='23514';
  END IF;
  NEW.updated_at:=clock_timestamp();
  IF round_row.first_vote_at IS NULL THEN
    UPDATE dresscode_v11_rounds SET first_vote_at=NEW.updated_at WHERE id=NEW.poll_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dresscode_v11_vote_deadline
  BEFORE INSERT OR UPDATE OR DELETE ON dresscode_v11_votes
  FOR EACH ROW EXECUTE FUNCTION dresscode_v11_vote_guard();

CREATE FUNCTION dresscode_v11_decision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE proposal record; attribute_name text; evidence jsonb; frozen jsonb; cached jsonb; option_rule jsonb;
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Official decisions are retained as history' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM trips WHERE id=NEW.trip_id FOR UPDATE;
  IF TG_OP='UPDATE' THEN
    IF (to_jsonb(NEW)-ARRAY['active','ended_at']) IS DISTINCT FROM
       (to_jsonb(OLD)-ARRAY['active','ended_at']) OR (NOT OLD.active AND NEW.active) THEN
      RAISE EXCEPTION 'Decision content is immutable; confirm a replacement instead' USING ERRCODE='23514';
    END IF;
  ELSE
    IF NOT EXISTS(
      SELECT 1 FROM trip_members m JOIN trips t ON t.id=m.trip_id
      WHERE m.trip_id=NEW.trip_id AND m.user_id=NEW.decided_by AND m.role='OWNER'
        AND m.left_at IS NULL AND t.archived_at IS NULL AND t.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'Only the current trip owner can confirm a decision' USING ERRCODE='23514';
    END IF;
    SELECT * INTO proposal FROM dresscode_v11_proposals
      WHERE id=NEW.proposal_id AND trip_id=NEW.trip_id FOR UPDATE;
    IF NOT FOUND OR proposal.status NOT IN ('DRAFT','CLOSED')
      OR NOT (NEW.attributes ?& proposal.required_attributes) THEN
      RAISE EXCEPTION 'Every required attribute must be included in the official decision'
        USING ERRCODE='23514';
    END IF;
    IF EXISTS(SELECT 1 FROM dresscode_v11_rounds WHERE proposal_id=NEW.proposal_id) THEN
      IF NOT (proposal.ready_results ?& proposal.required_attributes) THEN
        RAISE EXCEPTION 'Every question must have a frozen ready result before confirmation'
          USING ERRCODE='23514';
      END IF;
      FOREACH attribute_name IN ARRAY proposal.required_attributes LOOP
        evidence:=NEW.attributes->attribute_name->'provenance';
        cached:=proposal.ready_results->attribute_name;
        IF evidence->>'origin' IS DISTINCT FROM 'POLL'
          OR coalesce(evidence->>'poll_id','') !~ '^[0-9a-f-]{36}$'
          OR coalesce(evidence->>'option_id','') !~ '^[0-9a-f-]{36}$'
          OR cached->>'poll_id' IS DISTINCT FROM evidence->>'poll_id' THEN
          RAISE EXCEPTION 'A poll proposal cannot fall back to a direct or missing result'
            USING ERRCODE='23514';
        END IF;
        SELECT r.results->attribute_name,o.value INTO frozen,option_rule
          FROM dresscode_v11_rounds r JOIN dresscode_v11_options o
            ON o.round_id=r.id AND o.proposal_id=r.proposal_id AND o.trip_id=r.trip_id
              AND o.attribute=attribute_name AND o.id=(evidence->>'option_id')::uuid
          WHERE r.id=(evidence->>'poll_id')::uuid AND r.proposal_id=NEW.proposal_id
            AND r.trip_id=NEW.trip_id AND r.status='CLOSED';
        IF NOT FOUND OR jsonb_typeof(frozen->'winning_option_ids') IS DISTINCT FROM 'array'
          OR jsonb_typeof(cached->'winning_option_ids') IS DISTINCT FROM 'array'
          OR NOT ((frozen->'winning_option_ids') ? (evidence->>'option_id'))
          OR NOT ((cached->'winning_option_ids') ? (evidence->>'option_id'))
          OR option_rule IS DISTINCT FROM NEW.attributes->attribute_name->'rule'
          OR coalesce(frozen->>'total_votes','') !~ '^[1-9][0-9]*$' THEN
          RAISE EXCEPTION 'Only a winning option with valid frozen votes can be confirmed'
            USING ERRCODE='23514';
        END IF;
      END LOOP;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dresscode_v11_decision_history
  BEFORE INSERT OR UPDATE OR DELETE ON dresscode_v11_decisions
  FOR EACH ROW EXECUTE FUNCTION dresscode_v11_decision_guard();

-- Unconfirmed legacy polls cannot safely adopt the new question/electorate rules.
-- Keep every vote, option and tally; no automatic interpretation or typed backfill.
INSERT INTO dresscode_audit(trip_id,proposal_id,action,correlation_id,details,plan_version)
SELECT poll.trip_id,poll.proposal_id,'LEGACY_POLL_CANCELLED',gen_random_uuid(),
  jsonb_build_object('poll_id',poll.id,'previous_status',poll.status,'reason','TYPED_DRESSCODE_UPGRADE'),
  t.plan_version
FROM dresscode_polls poll
JOIN dresscode_proposals proposal ON proposal.id=poll.proposal_id
JOIN trips t ON t.id=poll.trip_id
WHERE poll.status IN ('OPEN','CLOSED') AND proposal.status<>'CONFIRMED'
  AND NOT EXISTS(SELECT 1 FROM dresscode_decisions d WHERE d.proposal_id=proposal.id);
UPDATE dresscode_polls poll SET status='CANCELLED',closed_at=coalesce(poll.closed_at,clock_timestamp())
FROM dresscode_proposals proposal
WHERE proposal.id=poll.proposal_id AND poll.status IN ('OPEN','CLOSED')
  AND proposal.status<>'CONFIRMED'
  AND NOT EXISTS(SELECT 1 FROM dresscode_decisions d WHERE d.proposal_id=proposal.id);
UPDATE dresscode_proposals proposal SET status='CANCELLED',
  version=CASE WHEN proposal.version<2147483647 THEN proposal.version+1 ELSE proposal.version END,
  updated_at=clock_timestamp()
WHERE proposal.status NOT IN ('CONFIRMED','CANCELLED')
  AND EXISTS(SELECT 1 FROM dresscode_audit a
    WHERE a.proposal_id=proposal.id AND a.action='LEGACY_POLL_CANCELLED'
      AND a.details->>'reason'='TYPED_DRESSCODE_UPGRADE');

INSERT INTO schema_migrations(version) VALUES('V011');
COMMIT;
