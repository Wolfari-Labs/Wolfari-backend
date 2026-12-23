-- Operator console: who changed a provider setting and why. Adds one table and three default rows.
BEGIN;
DO $$ BEGIN IF current_database() <> 'travel_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
SET LOCAL search_path = public;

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
  ('OPEN_METEO', 'WEATHER'),
  ('GEOAPIFY', 'PLACES'),
  ('OSRM', 'ROUTE')
ON CONFLICT (provider, module) DO NOTHING;

INSERT INTO schema_migrations(version) VALUES ('V013');
COMMIT;
