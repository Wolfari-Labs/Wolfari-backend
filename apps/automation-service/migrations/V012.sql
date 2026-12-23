-- Operator console: the flight price switch, and who changed it and why. Adds two tables.
BEGIN;
DO $$ BEGIN IF current_database() <> 'automation_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
SET LOCAL search_path = public;

CREATE TABLE provider_configs (
  provider varchar(50) NOT NULL,
  module varchar(30) NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  config jsonb NOT NULL DEFAULT '{}',
  updated_by_user_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT pk_provider_configs PRIMARY KEY (provider, module),
  CONSTRAINT ck_provider_configs_1 CHECK (version > 0)
);
COMMENT ON COLUMN provider_configs.updated_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE admin_audit_logs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_user_id uuid NOT NULL,
  action varchar(80) NOT NULL,
  target_type varchar(50) NOT NULL,
  target_id varchar(100) NOT NULL,
  reason text NOT NULL,
  correlation_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}',
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_admin_audit_logs PRIMARY KEY (id)
);
CREATE INDEX ix_admin_audit_logs_1 ON admin_audit_logs (occurred_at DESC, id DESC);
COMMENT ON COLUMN admin_audit_logs.actor_user_id IS 'Logical reference to Identity.users; no cross-service FK';

INSERT INTO provider_configs(provider, module) VALUES
  ('FLIGHT_PRICE', 'PRICE')
ON CONFLICT (provider, module) DO NOTHING;

INSERT INTO schema_migrations(version) VALUES ('V012');
COMMIT;
