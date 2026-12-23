-- Wolfari automation_db. Install once on an empty database with its application role.
-- Final schema of 90336eb, including constraints, triggers, and required reference rows.
BEGIN;
DO $$ BEGIN
    IF current_database() <> 'automation_db' OR current_user <> 'automation_app' THEN
        RAISE EXCEPTION 'Wrong database or role';
    END IF;
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO automation_app;
SET LOCAL search_path = public;
-- Trigger functions may refer to tables declared later in the same transaction.
SET LOCAL check_function_bodies = false;

CREATE TABLE public.admin_audit_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    actor_user_id uuid NOT NULL,
    action character varying(80) NOT NULL,
    target_type character varying(50) NOT NULL,
    target_id character varying(100) NOT NULL,
    reason text NOT NULL,
    correlation_id uuid,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL
);

COMMENT ON COLUMN public.admin_audit_logs.actor_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.automation_configs (
    module character varying(30) NOT NULL,
    config_key character varying(60) NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_by_user_id uuid,
    version integer DEFAULT 1 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_automation_configs_1 CHECK ((version > 0)),
    CONSTRAINT ck_automation_configs_2 CHECK (((module)::text = ANY ((ARRAY['PRICE'::character varying, 'PUSH'::character varying, 'EMAIL'::character varying, 'SCHEDULER'::character varying])::text[])))
);

COMMENT ON COLUMN public.automation_configs.updated_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.device_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    platform character varying(20) NOT NULL,
    token text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    last_seen_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    session_family_id uuid,
    CONSTRAINT ck_device_tokens_1 CHECK (((platform)::text = ANY ((ARRAY['IOS'::character varying, 'ANDROID'::character varying, 'WEB'::character varying])::text[])))
);

COMMENT ON COLUMN public.device_tokens.user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.finance_reminder_schedules (
    source_type character varying(24) NOT NULL,
    source_id uuid NOT NULL,
    fund_id uuid NOT NULL,
    trip_id uuid NOT NULL,
    next_at timestamp with time zone NOT NULL,
    sent_count integer DEFAULT 0 NOT NULL,
    claim_owner uuid,
    claim_until timestamp with time zone,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT ck_finance_reminder_schedules_count CHECK (((sent_count >= 0) AND (sent_count <= 60))),
    CONSTRAINT ck_finance_reminder_schedules_type CHECK (((source_type)::text = ANY ((ARRAY['CONTRIBUTION_REQUEST'::character varying, 'CLOSURE'::character varying])::text[])))
);

CREATE TABLE public.inbox_events (
    consumer_name character varying(80) NOT NULL,
    event_id uuid NOT NULL,
    event_type character varying(100) NOT NULL,
    aggregate_id uuid NOT NULL,
    aggregate_version integer,
    processed_at timestamp with time zone DEFAULT now() NOT NULL,
    result jsonb,
    CONSTRAINT ck_inbox_events_1 CHECK ((aggregate_version > 0))
);

CREATE TABLE public.notification_deliveries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    notification_id uuid NOT NULL,
    channel character varying(16) NOT NULL,
    delivery_key character varying(180) NOT NULL,
    status character varying(16) DEFAULT 'PENDING'::character varying NOT NULL,
    attempt_count integer DEFAULT 0 NOT NULL,
    provider_reference character varying(180),
    last_error text,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    claim_owner character varying(100),
    claim_until timestamp with time zone,
    private_context jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT ck_notification_deliveries_1 CHECK ((attempt_count >= 0)),
    CONSTRAINT ck_notification_deliveries_2 CHECK (((channel)::text = ANY ((ARRAY['PUSH'::character varying, 'EMAIL'::character varying])::text[]))),
    CONSTRAINT ck_notification_deliveries_3 CHECK (((status)::text = ANY ((ARRAY['PENDING'::character varying, 'SENDING'::character varying, 'SENT'::character varying, 'FAILED'::character varying])::text[])))
);

CREATE TABLE public.notification_preferences (
    user_id uuid NOT NULL,
    push_enabled boolean DEFAULT true NOT NULL,
    email_enabled boolean DEFAULT true NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    group_overrides jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT ck_notification_preferences_1 CHECK ((version > 0))
);

COMMENT ON COLUMN public.notification_preferences.user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    trip_id uuid,
    type character varying(60) NOT NULL,
    title character varying(255) NOT NULL,
    body text NOT NULL,
    source_id character varying(100),
    event_id uuid,
    status character varying(16) DEFAULT 'CREATED'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    read_at timestamp with time zone,
    recipient_email character varying(255),
    dedupe_key character varying(180) NOT NULL,
    CONSTRAINT ck_notifications_1 CHECK (((status)::text = ANY ((ARRAY['CREATED'::character varying, 'AVAILABLE'::character varying, 'CANCELLED'::character varying])::text[]))),
    CONSTRAINT ck_notifications_2 CHECK (((user_id IS NOT NULL) OR (recipient_email IS NOT NULL)))
);

COMMENT ON COLUMN public.notifications.user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.notifications.trip_id IS 'Logical reference to Trip.trips; no cross-service FK';

CREATE TABLE public.price_alert_candidates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    watch_id uuid NOT NULL,
    observation_id uuid NOT NULL,
    watch_version integer NOT NULL,
    reason character varying(24) NOT NULL,
    status character varying(16) DEFAULT 'PENDING'::character varying NOT NULL,
    attempt_count integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    claim_owner character varying(100),
    claim_until timestamp with time zone,
    last_error character varying(60),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    CONSTRAINT ck_price_alert_candidates_1 CHECK ((watch_version > 0)),
    CONSTRAINT ck_price_alert_candidates_2 CHECK ((attempt_count >= 0)),
    CONSTRAINT ck_price_alert_candidates_3 CHECK (((reason)::text = ANY ((ARRAY['FIRST'::character varying, 'REARMED'::character varying, 'DROP_5_PERCENT'::character varying])::text[]))),
    CONSTRAINT ck_price_alert_candidates_4 CHECK (((status)::text = ANY ((ARRAY['PENDING'::character varying, 'PROCESSING'::character varying, 'NOTIFIED'::character varying, 'SUPPRESSED'::character varying, 'SUPERSEDED'::character varying, 'FAILED'::character varying])::text[])))
);

CREATE TABLE public.price_observations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    query_group_id uuid NOT NULL,
    query_attempt_id uuid NOT NULL,
    price bigint NOT NULL,
    currency character(3) NOT NULL,
    provider character varying(50) NOT NULL,
    fare_metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    observed_at timestamp with time zone NOT NULL,
    fetched_at timestamp with time zone NOT NULL,
    CONSTRAINT ck_price_observations_1 CHECK ((price > 0)),
    CONSTRAINT ck_price_observations_2 CHECK ((currency = 'VND'::bpchar))
);

CREATE TABLE public.price_provider_limits (
    provider character varying(50) NOT NULL,
    next_call_at timestamp with time zone NOT NULL
);

CREATE TABLE public.price_query_attempts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    query_group_id uuid NOT NULL,
    scheduled_slot timestamp with time zone NOT NULL,
    status character varying(16) DEFAULT 'PENDING'::character varying NOT NULL,
    claim_owner character varying(100),
    claim_until timestamp with time zone,
    attempt_count integer DEFAULT 0 NOT NULL,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    error_code character varying(60),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_price_query_attempts_1 CHECK ((attempt_count >= 0)),
    CONSTRAINT ck_price_query_attempts_2 CHECK (((status)::text = ANY ((ARRAY['PENDING'::character varying, 'RUNNING'::character varying, 'SUCCEEDED'::character varying, 'NO_RESULT'::character varying, 'FAILED'::character varying])::text[])))
);

CREATE TABLE public.price_query_groups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider character varying(50) NOT NULL,
    transport_type character varying(30) NOT NULL,
    canonical_key character varying(128) NOT NULL,
    origin character varying(120) NOT NULL,
    destination character varying(120) NOT NULL,
    departure_date date NOT NULL,
    return_date date,
    passenger_count smallint NOT NULL,
    cabin_class character varying(30),
    currency character(3) DEFAULT 'VND'::bpchar NOT NULL,
    params jsonb NOT NULL,
    active boolean DEFAULT true NOT NULL,
    next_check_at timestamp with time zone,
    last_checked_at timestamp with time zone,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_price_query_groups_1 CHECK ((passenger_count > 0)),
    CONSTRAINT ck_price_query_groups_2 CHECK ((return_date >= departure_date)),
    CONSTRAINT ck_price_query_groups_3 CHECK ((currency = 'VND'::bpchar))
);

CREATE TABLE public.price_watch_trip_lifecycle (
    trip_id uuid NOT NULL,
    export_revision integer NOT NULL,
    state character varying(16) NOT NULL,
    event_id uuid NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_price_watch_trip_lifecycle_1 CHECK ((export_revision > 0)),
    CONSTRAINT ck_price_watch_trip_lifecycle_2 CHECK (((state)::text = ANY ((ARRAY['ACTIVE'::character varying, 'ARCHIVED'::character varying, 'DELETED'::character varying])::text[])))
);

COMMENT ON COLUMN public.price_watch_trip_lifecycle.trip_id IS 'Logical reference to Trip.trips; no cross-service FK';

CREATE TABLE public.price_watches (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    query_group_id uuid NOT NULL,
    user_id uuid NOT NULL,
    trip_id uuid NOT NULL,
    threshold_price bigint NOT NULL,
    currency character(3) DEFAULT 'VND'::bpchar NOT NULL,
    status character varying(16) DEFAULT 'ACTIVE'::character varying NOT NULL,
    status_reason character varying(40),
    version integer DEFAULT 1 NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    last_alert_price bigint,
    last_alert_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    alert_armed boolean DEFAULT true NOT NULL,
    client_request_id uuid NOT NULL,
    request_hash character varying(128) NOT NULL,
    owner_membership_id uuid NOT NULL,
    CONSTRAINT ck_price_watches_1 CHECK ((version > 0)),
    CONSTRAINT ck_price_watches_2 CHECK (((status)::text = ANY ((ARRAY['ACTIVE'::character varying, 'PAUSED'::character varying, 'EXPIRED'::character varying, 'STOPPED'::character varying])::text[]))),
    CONSTRAINT ck_price_watches_3 CHECK ((threshold_price > 0)),
    CONSTRAINT ck_price_watches_4 CHECK ((currency = 'VND'::bpchar))
);

COMMENT ON COLUMN public.price_watches.user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.price_watches.trip_id IS 'Logical reference to Trip.trips; no cross-service FK';

COMMENT ON COLUMN public.price_watches.owner_membership_id IS 'Logical reference to Trip.trip_members; distinguishes a departed membership from a later rejoin';

CREATE TABLE public.provider_configs (
    provider character varying(50) NOT NULL,
    module character varying(30) NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_by_user_id uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    CONSTRAINT ck_provider_configs_1 CHECK ((version > 0))
);

COMMENT ON COLUMN public.provider_configs.updated_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.reminders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    trip_id uuid NOT NULL,
    type character varying(50) NOT NULL,
    source_id character varying(100) NOT NULL,
    source_revision integer NOT NULL,
    occurrence_key character varying(100) NOT NULL,
    remind_at timestamp with time zone NOT NULL,
    status character varying(16) DEFAULT 'PENDING'::character varying NOT NULL,
    claim_owner character varying(100),
    claim_until timestamp with time zone,
    attempt_count integer DEFAULT 0 NOT NULL,
    last_error text,
    cancelled_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    private_context jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT ck_reminders_1 CHECK ((attempt_count >= 0)),
    CONSTRAINT ck_reminders_2 CHECK (((status)::text = ANY ((ARRAY['PENDING'::character varying, 'PROCESSING'::character varying, 'SENT'::character varying, 'CANCELLED'::character varying, 'FAILED'::character varying])::text[])))
);

COMMENT ON COLUMN public.reminders.user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.reminders.trip_id IS 'Logical reference to Trip.trips; no cross-service FK';

CREATE TABLE public.schema_migrations (
    version character varying(30) NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL,
    sha256 text DEFAULT current_setting('wolfari.migration_sha256'::text) NOT NULL,
    checksum_source text DEFAULT 'executed'::text NOT NULL,
    CONSTRAINT ck_migration_sha256 CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT ck_migration_source CHECK ((checksum_source = ANY (ARRAY['baseline'::text, 'executed'::text])))
);

ALTER TABLE ONLY public.admin_audit_logs
    ADD CONSTRAINT pk_admin_audit_logs PRIMARY KEY (id);

ALTER TABLE ONLY public.automation_configs
    ADD CONSTRAINT pk_automation_configs PRIMARY KEY (module, config_key);

ALTER TABLE ONLY public.device_tokens
    ADD CONSTRAINT pk_device_tokens PRIMARY KEY (id);

ALTER TABLE ONLY public.finance_reminder_schedules
    ADD CONSTRAINT pk_finance_reminder_schedules PRIMARY KEY (source_type, source_id);

ALTER TABLE ONLY public.inbox_events
    ADD CONSTRAINT pk_inbox_events PRIMARY KEY (consumer_name, event_id);

ALTER TABLE ONLY public.notification_deliveries
    ADD CONSTRAINT pk_notification_deliveries PRIMARY KEY (id);

ALTER TABLE ONLY public.notification_preferences
    ADD CONSTRAINT pk_notification_preferences PRIMARY KEY (user_id);

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT pk_notifications PRIMARY KEY (id);

ALTER TABLE ONLY public.price_alert_candidates
    ADD CONSTRAINT pk_price_alert_candidates PRIMARY KEY (id);

ALTER TABLE ONLY public.price_observations
    ADD CONSTRAINT pk_price_observations PRIMARY KEY (id);

ALTER TABLE ONLY public.price_query_attempts
    ADD CONSTRAINT pk_price_query_attempts PRIMARY KEY (id);

ALTER TABLE ONLY public.price_query_groups
    ADD CONSTRAINT pk_price_query_groups PRIMARY KEY (id);

ALTER TABLE ONLY public.price_watch_trip_lifecycle
    ADD CONSTRAINT pk_price_watch_trip_lifecycle PRIMARY KEY (trip_id);

ALTER TABLE ONLY public.price_watches
    ADD CONSTRAINT pk_price_watches PRIMARY KEY (id);

ALTER TABLE ONLY public.provider_configs
    ADD CONSTRAINT pk_provider_configs PRIMARY KEY (provider, module);

ALTER TABLE ONLY public.reminders
    ADD CONSTRAINT pk_reminders PRIMARY KEY (id);

ALTER TABLE ONLY public.price_provider_limits
    ADD CONSTRAINT price_provider_limits_pkey PRIMARY KEY (provider);

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);

ALTER TABLE ONLY public.device_tokens
    ADD CONSTRAINT uq_device_tokens_1 UNIQUE (token);

ALTER TABLE ONLY public.notification_deliveries
    ADD CONSTRAINT uq_notification_deliveries_1 UNIQUE (delivery_key);

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT uq_notifications_1 UNIQUE (dedupe_key);

ALTER TABLE ONLY public.price_alert_candidates
    ADD CONSTRAINT uq_price_alert_candidates_1 UNIQUE (watch_id, observation_id);

ALTER TABLE ONLY public.price_query_attempts
    ADD CONSTRAINT uq_price_query_attempts_1 UNIQUE (query_group_id, scheduled_slot);

ALTER TABLE ONLY public.price_query_attempts
    ADD CONSTRAINT uq_price_query_attempts_2 UNIQUE (id, query_group_id);

ALTER TABLE ONLY public.price_query_groups
    ADD CONSTRAINT uq_price_query_groups_1 UNIQUE (canonical_key);

ALTER TABLE ONLY public.price_watch_trip_lifecycle
    ADD CONSTRAINT uq_price_watch_trip_lifecycle_1 UNIQUE (event_id);

ALTER TABLE ONLY public.price_watches
    ADD CONSTRAINT uq_price_watches_1 UNIQUE (user_id, client_request_id);

ALTER TABLE ONLY public.reminders
    ADD CONSTRAINT uq_reminders_1 UNIQUE (user_id, type, source_id, source_revision, occurrence_key);

CREATE INDEX ix_admin_audit_logs_1 ON public.admin_audit_logs USING btree (occurred_at DESC, id DESC);

CREATE INDEX ix_finance_reminder_schedules_next ON public.finance_reminder_schedules USING btree (next_at);

CREATE INDEX ix_inbox_events_finance_terminal ON public.inbox_events USING btree (consumer_name, aggregate_id, event_type, ((result ->> 'closure_id'::text))) WHERE ((event_type)::text = ANY ((ARRAY['ClosureCancelled'::character varying, 'FinanceClosed'::character varying])::text[]));

CREATE INDEX ix_notification_deliveries_1 ON public.notification_deliveries USING btree (status, next_attempt_at);

CREATE INDEX ix_notification_deliveries_due ON public.notification_deliveries USING btree (next_attempt_at, id) WHERE ((status)::text = ANY ((ARRAY['PENDING'::character varying, 'SENDING'::character varying])::text[]));

CREATE INDEX ix_notifications_user_available ON public.notifications USING btree (user_id, created_at DESC, id DESC) WHERE ((user_id IS NOT NULL) AND ((status)::text = 'AVAILABLE'::text));

CREATE INDEX ix_notifications_user_unread ON public.notifications USING btree (user_id, created_at DESC, id DESC) WHERE ((user_id IS NOT NULL) AND ((status)::text = 'AVAILABLE'::text) AND (read_at IS NULL));

CREATE INDEX ix_price_alert_candidates_claim ON public.price_alert_candidates USING btree (status, next_attempt_at, claim_until, created_at) WHERE ((status)::text = ANY ((ARRAY['PENDING'::character varying, 'PROCESSING'::character varying])::text[]));

CREATE INDEX ix_price_observations_1 ON public.price_observations USING btree (query_group_id, observed_at DESC);

CREATE INDEX ix_price_query_attempts_1 ON public.price_query_attempts USING btree (status, next_attempt_at, claim_until, scheduled_slot) WHERE ((status)::text = ANY ((ARRAY['PENDING'::character varying, 'RUNNING'::character varying])::text[]));

CREATE INDEX ix_price_query_groups_1 ON public.price_query_groups USING btree (active, next_check_at);

CREATE INDEX ix_price_watches_1 ON public.price_watches USING btree (trip_id, status);

CREATE INDEX ix_price_watches_2 ON public.price_watches USING btree (trip_id, owner_membership_id, status);

CREATE INDEX ix_reminders_1 ON public.reminders USING btree (status, remind_at);

CREATE INDEX ix_reminders_due ON public.reminders USING btree (remind_at, id) WHERE ((status)::text = ANY ((ARRAY['PENDING'::character varying, 'PROCESSING'::character varying])::text[]));

CREATE INDEX ix_reminders_self_trip ON public.reminders USING btree (user_id, trip_id, created_at DESC, id DESC);

CREATE UNIQUE INDEX uq_price_alert_candidates_open_watch ON public.price_alert_candidates USING btree (watch_id) WHERE ((status)::text = ANY ((ARRAY['PENDING'::character varying, 'PROCESSING'::character varying])::text[]));

CREATE UNIQUE INDEX uq_reminders_personal_operation ON public.reminders USING btree (user_id, occurrence_key) WHERE (private_context ? 'request_hash'::text);

ALTER TABLE ONLY public.notification_deliveries
    ADD CONSTRAINT fk_notification_deliveries_1 FOREIGN KEY (notification_id) REFERENCES public.notifications(id);

ALTER TABLE ONLY public.price_alert_candidates
    ADD CONSTRAINT fk_price_alert_candidates_1 FOREIGN KEY (watch_id) REFERENCES public.price_watches(id);

ALTER TABLE ONLY public.price_alert_candidates
    ADD CONSTRAINT fk_price_alert_candidates_2 FOREIGN KEY (observation_id) REFERENCES public.price_observations(id);

ALTER TABLE ONLY public.price_observations
    ADD CONSTRAINT fk_price_observations_1 FOREIGN KEY (query_group_id) REFERENCES public.price_query_groups(id);

ALTER TABLE ONLY public.price_observations
    ADD CONSTRAINT fk_price_observations_2 FOREIGN KEY (query_attempt_id, query_group_id) REFERENCES public.price_query_attempts(id, query_group_id);

ALTER TABLE ONLY public.price_query_attempts
    ADD CONSTRAINT fk_price_query_attempts_1 FOREIGN KEY (query_group_id) REFERENCES public.price_query_groups(id);

ALTER TABLE ONLY public.price_watches
    ADD CONSTRAINT fk_price_watches_1 FOREIGN KEY (query_group_id) REFERENCES public.price_query_groups(id);

INSERT INTO provider_configs(provider, module) VALUES
  ('FLIGHT_PRICE', 'PRICE')
ON CONFLICT (provider, module) DO NOTHING;

INSERT INTO public.schema_migrations(version) VALUES ('V001');
COMMIT;
