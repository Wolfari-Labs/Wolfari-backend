-- Wolfari identity_db. Install once on an empty database with its application role.
-- Final schema of 90336eb, including constraints, triggers, and required reference rows.
BEGIN;
DO $$ BEGIN
    IF current_database() <> 'identity_db' OR current_user <> 'identity_app' THEN
        RAISE EXCEPTION 'Wrong database or role';
    END IF;
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO identity_app;
SET LOCAL search_path = public;
-- Trigger functions may refer to tables declared later in the same transaction.
SET LOCAL check_function_bodies = false;

CREATE TABLE public.admin_audit_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    actor_user_id uuid,
    action character varying(80) NOT NULL,
    target_type character varying(50) NOT NULL,
    target_id character varying(100) NOT NULL,
    reason text NOT NULL,
    correlation_id uuid,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    system_actor character varying(60)
);

CREATE TABLE public.credentials (
    user_id uuid NOT NULL,
    password_hash text NOT NULL,
    password_changed_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.oauth_accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    provider character varying(30) NOT NULL,
    provider_user_id character varying(255) NOT NULL,
    provider_email character varying(255),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.one_time_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    purpose character varying(30) NOT NULL,
    token_hash character varying(128) NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    requested_email character varying(255),
    delivery_token_ciphertext text,
    delivery_token_expires_at timestamp with time zone,
    code_hash character varying(128),
    failed_attempts integer DEFAULT 0 NOT NULL,
    CONSTRAINT ck_one_time_tokens_1 CHECK ((expires_at > created_at)),
    CONSTRAINT ck_one_time_tokens_2 CHECK (((purpose)::text = ANY ((ARRAY['VERIFY_EMAIL'::character varying, 'RESET_PASSWORD'::character varying])::text[]))),
    CONSTRAINT ck_one_time_tokens_failed_attempts CHECK (((failed_attempts >= 0) AND (failed_attempts <= 5)))
);

CREATE TABLE public.outbox_events (
    event_id uuid NOT NULL,
    event_type character varying(100) NOT NULL,
    schema_version smallint NOT NULL,
    aggregate_id uuid NOT NULL,
    aggregate_version integer NOT NULL,
    correlation_id uuid NOT NULL,
    payload jsonb NOT NULL,
    status character varying(16) DEFAULT 'PENDING'::character varying NOT NULL,
    attempt_count integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    published_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_error text,
    aggregate_type character varying(40) NOT NULL,
    producer character varying(40) NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    causation_id uuid,
    operation_id uuid,
    trip_id uuid,
    actor_user_id uuid,
    system_actor character varying(60),
    claim_owner character varying(100),
    claim_until timestamp with time zone,
    CONSTRAINT ck_outbox_events_1 CHECK (((status)::text = ANY ((ARRAY['PENDING'::character varying, 'PUBLISHED'::character varying, 'FAILED'::character varying])::text[]))),
    CONSTRAINT ck_outbox_events_2 CHECK ((jsonb_typeof(payload) = 'object'::text)),
    CONSTRAINT ck_outbox_events_3 CHECK (((actor_user_id IS NULL) <> (system_actor IS NULL))),
    CONSTRAINT ck_outbox_events_4 CHECK ((schema_version > 0)),
    CONSTRAINT ck_outbox_events_5 CHECK ((aggregate_version > 0)),
    CONSTRAINT ck_outbox_events_6 CHECK ((attempt_count >= 0))
);

COMMENT ON COLUMN public.outbox_events.actor_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.refresh_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    family_id uuid NOT NULL,
    token_hash character varying(128) NOT NULL,
    replaced_by_session_id uuid,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone,
    CONSTRAINT ck_refresh_sessions_1 CHECK ((expires_at > created_at))
);

CREATE TABLE public.schema_migrations (
    version character varying(30) NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL,
    sha256 text DEFAULT current_setting('wolfari.migration_sha256'::text) NOT NULL,
    checksum_source text DEFAULT 'executed'::text NOT NULL,
    CONSTRAINT ck_migration_sha256 CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT ck_migration_source CHECK ((checksum_source = ANY (ARRAY['baseline'::text, 'executed'::text])))
);

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email character varying(255) NOT NULL,
    full_name character varying(150) NOT NULL,
    avatar_object_key text,
    system_role character varying(20) DEFAULT 'USER'::character varying NOT NULL,
    status character varying(24) DEFAULT 'ACTIVE'::character varying NOT NULL,
    email_verified_at timestamp with time zone,
    deletion_requested_at timestamp with time zone,
    anonymized_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    CONSTRAINT ck_users_1 CHECK ((version > 0)),
    CONSTRAINT ck_users_2 CHECK (((system_role)::text = ANY ((ARRAY['USER'::character varying, 'ADMIN'::character varying])::text[]))),
    CONSTRAINT ck_users_3 CHECK (((status)::text = ANY ((ARRAY['ACTIVE'::character varying, 'LOCKED'::character varying, 'DELETION_PENDING'::character varying, 'ANONYMIZED'::character varying])::text[])))
);

ALTER TABLE ONLY public.admin_audit_logs
    ADD CONSTRAINT pk_admin_audit_logs PRIMARY KEY (id);

ALTER TABLE ONLY public.credentials
    ADD CONSTRAINT pk_credentials PRIMARY KEY (user_id);

ALTER TABLE ONLY public.oauth_accounts
    ADD CONSTRAINT pk_oauth_accounts PRIMARY KEY (id);

ALTER TABLE ONLY public.one_time_tokens
    ADD CONSTRAINT pk_one_time_tokens PRIMARY KEY (id);

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT pk_outbox_events PRIMARY KEY (event_id);

ALTER TABLE ONLY public.refresh_sessions
    ADD CONSTRAINT pk_refresh_sessions PRIMARY KEY (id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT pk_users PRIMARY KEY (id);

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);

ALTER TABLE ONLY public.oauth_accounts
    ADD CONSTRAINT uq_oauth_accounts_1 UNIQUE (provider, provider_user_id);

ALTER TABLE ONLY public.oauth_accounts
    ADD CONSTRAINT uq_oauth_accounts_2 UNIQUE (user_id, provider);

ALTER TABLE ONLY public.one_time_tokens
    ADD CONSTRAINT uq_one_time_tokens_1 UNIQUE (token_hash);

ALTER TABLE ONLY public.refresh_sessions
    ADD CONSTRAINT uq_refresh_sessions_1 UNIQUE (token_hash);

CREATE INDEX ix_one_time_tokens_1 ON public.one_time_tokens USING btree (user_id, expires_at);

CREATE INDEX ix_one_time_tokens_active_code ON public.one_time_tokens USING btree (user_id, purpose) WHERE ((code_hash IS NOT NULL) AND (used_at IS NULL) AND (revoked_at IS NULL));

CREATE INDEX ix_outbox_events_1 ON public.outbox_events USING btree (next_attempt_at) WHERE ((status)::text = 'PENDING'::text);

CREATE INDEX ix_refresh_sessions_1 ON public.refresh_sessions USING btree (user_id, expires_at);

CREATE INDEX ix_refresh_sessions_2 ON public.refresh_sessions USING btree (family_id);

CREATE UNIQUE INDEX uq_users_1 ON public.users USING btree (lower((email)::text));

ALTER TABLE ONLY public.admin_audit_logs
    ADD CONSTRAINT fk_admin_audit_logs_1 FOREIGN KEY (actor_user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.credentials
    ADD CONSTRAINT fk_credentials_1 FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.oauth_accounts
    ADD CONSTRAINT fk_oauth_accounts_1 FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.one_time_tokens
    ADD CONSTRAINT fk_one_time_tokens_1 FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.refresh_sessions
    ADD CONSTRAINT fk_refresh_sessions_1 FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.refresh_sessions
    ADD CONSTRAINT fk_refresh_sessions_2 FOREIGN KEY (replaced_by_session_id) REFERENCES public.refresh_sessions(id);

INSERT INTO public.schema_migrations(version) VALUES ('V001');
COMMIT;
