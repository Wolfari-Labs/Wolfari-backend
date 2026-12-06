-- Dresscode proposals, immutable poll choices, versioned decisions and research feedback.
-- Activity IDs are historical logical references: removing an activity must not delete its history.
BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
CREATE TABLE dresscode_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES trips(id),
  scope_type text NOT NULL CHECK (scope_type IN ('ACTIVITY','SESSION','DAY','TRIP')),
  scope_key text NOT NULL,
  target_id text,
  plan_date date,
  session text,
  title varchar(100) NOT NULL CHECK (length(btrim(title)) > 0),
  instruction text CHECK (length(instruction) <= 10000),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','VOTING','CLOSED','CONFIRMED','CANCELLED')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  source text NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL','DSS')),
  recommendation_id uuid,
  reference_image_key text,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(id,trip_id),
  UNIQUE(id,trip_id,scope_key),
  CHECK (
    (scope_type='TRIP' AND scope_key='TRIP' AND target_id IS NULL AND plan_date IS NULL AND session IS NULL) OR
    (scope_type='ACTIVITY' AND target_id ~ '^[0-9a-f-]{36}$' AND scope_key='ACTIVITY:'||target_id AND plan_date IS NULL AND session IS NULL) OR
    (scope_type='DAY' AND plan_date IS NOT NULL AND target_id=to_char(plan_date,'YYYY-MM-DD') AND scope_key='DAY:'||target_id AND session IS NULL) OR
    (scope_type='SESSION' AND plan_date IS NOT NULL AND target_id IS NULL AND session IN ('MORNING','AFTERNOON','EVENING')
      AND scope_key='SESSION:'||to_char(plan_date,'YYYY-MM-DD')||':'||session)
  ),
  CHECK (reference_image_key IS NULL OR reference_image_key LIKE 'trips/'||trip_id::text||'/dress-images/%')
);
CREATE INDEX ix_dresscode_proposals_trip ON dresscode_proposals(trip_id,created_at,id);
CREATE TABLE dresscode_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid NOT NULL REFERENCES dresscode_proposals(id),
  label varchar(100) NOT NULL CHECK (length(btrim(label)) > 0),
  colors jsonb NOT NULL CHECK (jsonb_typeof(colors)='array' AND jsonb_array_length(colors) BETWEEN 1 AND 8),
  instruction text CHECK (length(instruction) <= 10000),
  position integer NOT NULL CHECK(position BETWEEN 0 AND 9),
  UNIQUE(id,proposal_id),
  UNIQUE(proposal_id,position)
);
-- HEX validation also applies to direct database writes.
CREATE FUNCTION dresscode_valid_colors() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND OLD.proposal_id<>NEW.proposal_id THEN
    RAISE EXCEPTION 'Dresscode option cannot change proposal' USING ERRCODE='23514';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.colors) c
    WHERE jsonb_typeof(c)<>'object' OR coalesce(c->>'hex','') !~ '^#[0-9A-Fa-f]{6}$'
      OR coalesce(length(btrim(c->>'name_vi')),0) NOT BETWEEN 1 AND 80) THEN
    RAISE EXCEPTION 'Invalid dresscode color' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dresscode_options_colors BEFORE INSERT OR UPDATE ON dresscode_options
FOR EACH ROW EXECUTE FUNCTION dresscode_valid_colors();
CREATE FUNCTION dresscode_lock_options() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE proposal_status text; proposal uuid;
BEGIN
  proposal := CASE WHEN TG_OP='DELETE' THEN OLD.proposal_id ELSE NEW.proposal_id END;
  SELECT status INTO proposal_status FROM dresscode_proposals WHERE id=proposal FOR UPDATE;
  IF proposal_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'Dresscode choices are immutable after voting opens' USING ERRCODE='23514';
  END IF;
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER dresscode_options_immutable BEFORE INSERT OR UPDATE OR DELETE ON dresscode_options
FOR EACH ROW EXECUTE FUNCTION dresscode_lock_options();
CREATE TABLE dresscode_polls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL,
  proposal_id uuid NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','CLOSED','CANCELLED')),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closes_at timestamptz NOT NULL,
  closed_at timestamptz,
  tally jsonb,
  opened_by uuid NOT NULL,
  UNIQUE(id,proposal_id),
  UNIQUE(id,trip_id),
  FOREIGN KEY(proposal_id,trip_id) REFERENCES dresscode_proposals(id,trip_id),
  CHECK(closes_at>opened_at),
  CHECK ((status='OPEN' AND closed_at IS NULL) OR (status<>'OPEN' AND closed_at IS NOT NULL))
);
CREATE INDEX ix_dresscode_polls_due ON dresscode_polls(closes_at) WHERE status='OPEN';
CREATE TABLE dresscode_poll_electorate (
  poll_id uuid NOT NULL,
  trip_id uuid NOT NULL,
  member_id uuid NOT NULL,
  PRIMARY KEY(poll_id,member_id),
  FOREIGN KEY(poll_id,trip_id) REFERENCES dresscode_polls(id,trip_id),
  FOREIGN KEY(member_id,trip_id) REFERENCES trip_members(id,trip_id)
);
CREATE TABLE dresscode_votes (
  poll_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  member_id uuid NOT NULL,
  option_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(poll_id,member_id),
  FOREIGN KEY(poll_id,proposal_id) REFERENCES dresscode_polls(id,proposal_id),
  FOREIGN KEY(poll_id,member_id) REFERENCES dresscode_poll_electorate(poll_id,member_id),
  FOREIGN KEY(option_id,proposal_id) REFERENCES dresscode_options(id,proposal_id)
);
CREATE TABLE dresscode_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  option_id uuid NOT NULL,
  scope_key text NOT NULL,
  scope_version integer NOT NULL CHECK(scope_version>0),
  active boolean NOT NULL DEFAULT true,
  superseded_id uuid REFERENCES dresscode_decisions(id),
  legacy_dress_code_id uuid,
  effective_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  decided_by uuid NOT NULL,
  UNIQUE(id,trip_id,scope_key),
  UNIQUE(trip_id,scope_key,scope_version),
  FOREIGN KEY(proposal_id,trip_id) REFERENCES dresscode_proposals(id,trip_id),
  FOREIGN KEY(proposal_id,trip_id,scope_key) REFERENCES dresscode_proposals(id,trip_id,scope_key),
  FOREIGN KEY(superseded_id,trip_id,scope_key) REFERENCES dresscode_decisions(id,trip_id,scope_key),
  FOREIGN KEY(option_id,proposal_id) REFERENCES dresscode_options(id,proposal_id),
  CHECK ((active AND ended_at IS NULL) OR (NOT active AND ended_at IS NOT NULL))
);
CREATE UNIQUE INDEX uq_dresscode_active_scope ON dresscode_decisions(trip_id,scope_key) WHERE active;
CREATE TABLE dresscode_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES trips(id),
  proposal_id uuid REFERENCES dresscode_proposals(id),
  action text NOT NULL,
  actor_user_id uuid,
  correlation_id uuid NOT NULL,
  plan_version integer CHECK(plan_version IS NULL OR plan_version>0),
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ix_dresscode_audit_trip ON dresscode_audit(trip_id,created_at,id);
CREATE INDEX ix_dresscode_audit_version ON dresscode_audit(trip_id,plan_version);
CREATE TABLE dresscode_recommendations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES trips(id),
  requested_by uuid NOT NULL,
  base_plan_version integer NOT NULL CHECK(base_plan_version>0),
  context_hash text NOT NULL CHECK(context_hash ~ '^[a-f0-9]{64}$'),
  context_snapshot jsonb NOT NULL,
  result jsonb NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '30 minutes',
  invalidated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(id,trip_id)
);
ALTER TABLE dresscode_proposals ADD CONSTRAINT fk_dresscode_recommendation
  FOREIGN KEY(recommendation_id,trip_id) REFERENCES dresscode_recommendations(id,trip_id);
CREATE TABLE dresscode_pairwise_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES trips(id),
  recommendation_id uuid NOT NULL,
  participant_hash text NOT NULL CHECK(participant_hash ~ '^[a-f0-9]{64}$'),
  color_a text NOT NULL,
  color_b text NOT NULL CHECK(color_b<>color_a),
  display_order jsonb NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '30 minutes',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(recommendation_id,participant_hash),
  FOREIGN KEY(recommendation_id,trip_id) REFERENCES dresscode_recommendations(id,trip_id)
);
CREATE TABLE dresscode_pairwise_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  challenge_id uuid NOT NULL UNIQUE REFERENCES dresscode_pairwise_challenges(id),
  trip_id uuid NOT NULL REFERENCES trips(id),
  participant_hash text NOT NULL CHECK(participant_hash ~ '^[a-f0-9]{64}$'),
  context_snapshot jsonb NOT NULL,
  model_version text NOT NULL,
  color_a text NOT NULL,
  color_b text NOT NULL,
  chosen_color_id text NOT NULL,
  display_order jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(chosen_color_id IN (color_a,color_b))
);
CREATE INDEX ix_dresscode_feedback_created ON dresscode_pairwise_feedback(created_at);
INSERT INTO schema_migrations(version) VALUES('V008');
COMMIT;
