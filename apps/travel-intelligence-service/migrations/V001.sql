-- Wolfari travel_db. Install once on an empty database with its application role.
-- Final schema of 90336eb, including constraints, triggers, and required reference rows.
BEGIN;
DO $$ BEGIN
    IF current_database() <> 'travel_db' OR current_user <> 'travel_app' THEN
        RAISE EXCEPTION 'Wrong database or role';
    END IF;
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO travel_app;
SET LOCAL search_path = public;
-- Trigger functions may refer to tables declared later in the same transaction.
SET LOCAL check_function_bodies = false;

CREATE EXTENSION IF NOT EXISTS btree_gin WITH SCHEMA public;

COMMENT ON EXTENSION btree_gin IS 'support for indexing common datatypes in GIN';

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

COMMENT ON EXTENSION pg_trgm IS 'text similarity measurement and index searching based on trigrams';

CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;

COMMENT ON EXTENSION unaccent IS 'text search dictionary that removes accents';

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

CREATE TABLE public.dresscode_colors (
    id character varying(60) NOT NULL,
    name_vi character varying(100) NOT NULL,
    hex character varying(7) NOT NULL,
    hex_source_url text,
    palette_version character varying(80) NOT NULL,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT dresscode_colors_hex_check CHECK (((hex)::text ~ '^#[0-9A-F]{6}$'::text)),
    CONSTRAINT dresscode_colors_id_check CHECK (((id)::text ~ '^[a-z_]+$'::text)),
    CONSTRAINT dresscode_colors_status_check CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'needs_review'::character varying, 'retired'::character varying])::text[])))
);

CREATE TABLE public.dresscode_context_evidence (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    category character varying(40) NOT NULL,
    activity_type character varying(40),
    color_id character varying(60) NOT NULL,
    priority character varying(12) NOT NULL,
    evidence_level character(1) NOT NULL,
    source_id character varying(80) NOT NULL,
    status character varying(20) DEFAULT 'needs_review'::character varying NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT dresscode_context_evidence_activity_type_check CHECK (((activity_type)::text ~ '^[A-Z_]+$'::text)),
    CONSTRAINT dresscode_context_evidence_category_check CHECK (((category)::text ~ '^[a-z_]+$'::text)),
    CONSTRAINT dresscode_context_evidence_evidence_level_check CHECK ((evidence_level = ANY (ARRAY['T'::bpchar, 'G'::bpchar, 'D'::bpchar]))),
    CONSTRAINT dresscode_context_evidence_priority_check CHECK (((priority)::text = ANY ((ARRAY['PRIMARY'::character varying, 'ALTERNATIVE'::character varying])::text[]))),
    CONSTRAINT dresscode_context_evidence_status_check CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'needs_review'::character varying, 'retired'::character varying])::text[])))
);

CREATE TABLE public.dresscode_model_approvals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    model_version character varying(80) NOT NULL,
    operator text NOT NULL,
    action character varying(20) NOT NULL,
    previous_model_version character varying(80),
    approved_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT dresscode_model_approvals_action_check CHECK (((action)::text = ANY ((ARRAY['APPROVE'::character varying, 'ACTIVATE'::character varying])::text[])))
);

CREATE TABLE public.dresscode_model_reviews (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    reviewed_at timestamp with time zone DEFAULT now() NOT NULL,
    operator text NOT NULL,
    status character varying(30) NOT NULL,
    model_version character varying(80),
    report jsonb NOT NULL
);

CREATE TABLE public.dresscode_scoring_models (
    model_version character varying(80) NOT NULL,
    beta_d double precision NOT NULL,
    beta_w double precision NOT NULL,
    method character varying(40) NOT NULL,
    status character varying(20) NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    approved_at timestamp with time zone,
    approved_by text,
    training_window jsonb,
    n_comparisons integer DEFAULT 0 NOT NULL,
    loss_validation double precision,
    evaluation jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT dresscode_scoring_models_beta_d_check CHECK (((beta_d > (0)::double precision) AND (beta_d <= (1)::double precision))),
    CONSTRAINT dresscode_scoring_models_beta_w_check CHECK (((beta_w >= (0)::double precision) AND (beta_w < (1)::double precision))),
    CONSTRAINT dresscode_scoring_models_check CHECK ((abs(((beta_d + beta_w) - (1)::double precision)) < (0.000001)::double precision)),
    CONSTRAINT dresscode_scoring_models_check1 CHECK (((NOT is_active) OR (((status)::text = 'approved'::text) AND (approved_at IS NOT NULL)))),
    CONSTRAINT dresscode_scoring_models_loss_validation_check CHECK ((loss_validation >= (0)::double precision)),
    CONSTRAINT dresscode_scoring_models_n_comparisons_check CHECK ((n_comparisons >= 0)),
    CONSTRAINT dresscode_scoring_models_status_check CHECK (((status)::text = ANY ((ARRAY['candidate'::character varying, 'approved'::character varying, 'rejected'::character varying, 'retired'::character varying])::text[])))
);

CREATE TABLE public.dresscode_sources (
    id character varying(80) NOT NULL,
    source_name text NOT NULL,
    source_url text,
    source_type character varying(30) NOT NULL,
    applicability text NOT NULL,
    reviewed_at timestamp with time zone,
    status character varying(20) DEFAULT 'needs_review'::character varying NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT dresscode_sources_check CHECK ((((status)::text <> 'active'::text) OR ((source_url IS NOT NULL) AND (reviewed_at IS NOT NULL)))),
    CONSTRAINT dresscode_sources_source_type_check CHECK (((source_type)::text = ANY ((ARRAY['empirical_research'::character varying, 'expert_guidance'::character varying, 'style_article'::character varying, 'hex_convention'::character varying])::text[]))),
    CONSTRAINT dresscode_sources_source_url_check CHECK (((source_url IS NULL) OR (source_url ~ '^https?://'::text))),
    CONSTRAINT dresscode_sources_status_check CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'needs_review'::character varying, 'retired'::character varying])::text[])))
);

CREATE TABLE public.dresscode_weather_evidence (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    weather_tag character varying(40) NOT NULL,
    purpose character varying(20) NOT NULL,
    color_id character varying(60) NOT NULL,
    priority character varying(12) NOT NULL,
    evidence_level character(1) NOT NULL,
    source_id character varying(80) NOT NULL,
    status character varying(20) DEFAULT 'needs_review'::character varying NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT dresscode_weather_evidence_evidence_level_check CHECK ((evidence_level = ANY (ARRAY['T'::bpchar, 'G'::bpchar, 'D'::bpchar]))),
    CONSTRAINT dresscode_weather_evidence_priority_check CHECK (((priority)::text = ANY ((ARRAY['PRIMARY'::character varying, 'ALTERNATIVE'::character varying])::text[]))),
    CONSTRAINT dresscode_weather_evidence_purpose_check CHECK (((purpose)::text = ANY ((ARRAY['GENERAL'::character varying, 'PHOTOGRAPHY'::character varying])::text[]))),
    CONSTRAINT dresscode_weather_evidence_status_check CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'needs_review'::character varying, 'retired'::character varying])::text[])))
);

CREATE TABLE public.dss_enrichment_jobs (
    place_key text NOT NULL,
    source text NOT NULL,
    field text NOT NULL,
    revision text NOT NULL,
    status text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    lease_token uuid,
    lease_until timestamp with time zone,
    last_attempt_at timestamp with time zone,
    fetched_at timestamp with time zone,
    output_hash text,
    error_code text,
    CONSTRAINT dss_enrichment_jobs_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT dss_enrichment_jobs_check CHECK (((status = 'leased'::text) = ((lease_token IS NOT NULL) AND (lease_until IS NOT NULL)))),
    CONSTRAINT dss_enrichment_jobs_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'leased'::text, 'complete'::text, 'blocked'::text, 'failed'::text])))
);

CREATE TABLE public.dss_snapshot_transitions (
    id bigint NOT NULL,
    previous_id uuid,
    current_id uuid NOT NULL,
    action text NOT NULL,
    transitioned_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT dss_snapshot_transitions_action_check CHECK ((action = ANY (ARRAY['activate'::text, 'rollback'::text])))
);

ALTER TABLE public.dss_snapshot_transitions ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.dss_snapshot_transitions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.dss_source_dispositions (
    snapshot_id uuid NOT NULL,
    source text NOT NULL,
    source_id text NOT NULL,
    wolfari_key text,
    province_code text,
    category text,
    disposition text NOT NULL,
    reason text,
    license text,
    CONSTRAINT dss_source_dispositions_check CHECK (((disposition <> ALL (ARRAY['accepted'::text, 'merged'::text])) OR (wolfari_key IS NOT NULL))),
    CONSTRAINT dss_source_dispositions_check1 CHECK (((disposition <> 'quarantined'::text) OR (reason IS NOT NULL))),
    CONSTRAINT dss_source_dispositions_disposition_check CHECK ((disposition = ANY (ARRAY['accepted'::text, 'merged'::text, 'out-of-scope'::text, 'excluded-by-rule'::text, 'quarantined'::text])))
);

CREATE TABLE public.poi_curation (
    release_id character varying(60) NOT NULL,
    wolfari_key character varying(120) NOT NULL,
    explore_status character varying(12) NOT NULL,
    role character varying(16) NOT NULL,
    reasons text[] NOT NULL,
    method character varying(40) NOT NULL,
    evidence jsonb NOT NULL,
    decided_by character varying(80) NOT NULL,
    decided_at timestamp with time zone NOT NULL,
    CONSTRAINT ck_poi_curation_reasons CHECK ((cardinality(reasons) > 0)),
    CONSTRAINT ck_poi_curation_role CHECK (((role)::text = ANY ((ARRAY['DESTINATION'::character varying, 'SERVICE'::character varying, 'ACCESS'::character varying, 'UNKNOWN'::character varying])::text[]))),
    CONSTRAINT ck_poi_curation_status CHECK (((explore_status)::text = ANY ((ARRAY['ELIGIBLE'::character varying, 'REVIEW'::character varying, 'EXCLUDED'::character varying])::text[])))
);

COMMENT ON COLUMN public.poi_curation.explore_status IS 'ELIGIBLE has destination evidence; REVIEW ranks after undecided records; EXCLUDED never appears in browse lists but stays searchable by name.';

CREATE TABLE public.poi_curation_releases (
    id character varying(60) NOT NULL,
    snapshot_id uuid NOT NULL,
    manifest jsonb NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    activated_at timestamp with time zone,
    CONSTRAINT ck_poi_curation_release_active CHECK (((NOT is_active) OR (activated_at IS NOT NULL)))
);

COMMENT ON TABLE public.poi_curation_releases IS 'One versioned set of entity and explore decisions for a POI snapshot; switch or roll back by moving is_active.';

CREATE TABLE public.poi_entities (
    release_id character varying(60) NOT NULL,
    entity_id character varying(80) NOT NULL,
    canonical_key character varying(120) NOT NULL,
    name_vi character varying(255) NOT NULL,
    name_en character varying(255),
    aliases text[] DEFAULT '{}'::text[] NOT NULL,
    search_text text NOT NULL
);

CREATE TABLE public.poi_entity_links (
    gers_id character varying(40),
    golden_key character varying(120),
    scheme character varying(20) NOT NULL,
    value text NOT NULL,
    method character varying(30),
    score numeric(4,3),
    batch_id character varying(40) NOT NULL,
    CONSTRAINT poi_entity_links_check CHECK (((gers_id IS NULL) <> (golden_key IS NULL)))
);

CREATE TABLE public.poi_entity_members (
    release_id character varying(60) NOT NULL,
    entity_id character varying(80) NOT NULL,
    wolfari_key character varying(120) NOT NULL,
    relation character varying(16) NOT NULL,
    method character varying(40) NOT NULL,
    evidence jsonb NOT NULL,
    decided_by character varying(80) NOT NULL,
    decided_at timestamp with time zone NOT NULL,
    CONSTRAINT ck_poi_entity_members_relation CHECK (((relation)::text = ANY ((ARRAY['SAME'::character varying, 'ACCESS_POINT'::character varying, 'COMPONENT'::character varying])::text[])))
);

COMMENT ON COLUMN public.poi_entity_members.relation IS 'SAME shares one card; ACCESS_POINT serves navigation; COMPONENT keeps its own card below the parent.';

CREATE TABLE public.poi_hours (
    release_id character varying(60) NOT NULL,
    wolfari_key character varying(120) NOT NULL,
    hours character varying(500) NOT NULL,
    windows jsonb NOT NULL,
    source character varying(20) NOT NULL,
    reference character varying(300) NOT NULL,
    collected_on date NOT NULL,
    CONSTRAINT ck_poi_hours_source CHECK (((source)::text = ANY ((ARRAY['website'::character varying, 'openstreetmap'::character varying, 'guide'::character varying, 'knowledge'::character varying])::text[]))),
    CONSTRAINT ck_poi_hours_windows CHECK (((jsonb_typeof(windows) = 'array'::text) AND (jsonb_array_length(windows) > 0)))
);

COMMENT ON COLUMN public.poi_hours.source IS 'website and openstreetmap cite a record of the place; guide and knowledge are planning defaults.';

CREATE TABLE public.poi_media (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    gers_id character varying(40),
    golden_key character varying(120),
    role character varying(10) NOT NULL,
    rank smallint DEFAULT 0 NOT NULL,
    source character varying(20) NOT NULL,
    source_url text NOT NULL,
    original_url text,
    storage_key text NOT NULL,
    width integer,
    height integer,
    bytes integer,
    mime character varying(40),
    sha256 character(64) NOT NULL,
    phash bigint,
    blurhash character varying(40),
    license_code character varying(40) NOT NULL,
    license_url text,
    author text,
    attribution text NOT NULL,
    match_method character varying(30),
    match_score numeric(4,3),
    quality_score numeric(4,3),
    final_score numeric(4,3),
    inherited boolean DEFAULT false NOT NULL,
    status character varying(12) DEFAULT 'accepted'::character varying NOT NULL,
    batch_id character varying(40) NOT NULL,
    fetched_at timestamp with time zone NOT NULL,
    revalidated_at timestamp with time zone,
    CONSTRAINT poi_media_check CHECK (((gers_id IS NULL) <> (golden_key IS NULL))),
    CONSTRAINT poi_media_role_check CHECK (((role)::text = ANY ((ARRAY['hero'::character varying, 'gallery'::character varying])::text[]))),
    CONSTRAINT poi_media_status_check CHECK (((status)::text = ANY ((ARRAY['accepted'::character varying, 'rejected'::character varying, 'takedown'::character varying])::text[])))
);

CREATE TABLE public.poi_media_batches (
    id character varying(40) NOT NULL,
    manifest jsonb NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.poi_snapshots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    version character varying(40) NOT NULL,
    manifest jsonb NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.poi_sources (
    poi_id uuid NOT NULL,
    source character varying(20) NOT NULL,
    source_id character varying(255) NOT NULL,
    license character varying(40) NOT NULL,
    fetched_at timestamp with time zone
);

CREATE TABLE public.pois (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    snapshot_id uuid NOT NULL,
    wolfari_key character varying(120) NOT NULL,
    tier smallint NOT NULL,
    name_vi character varying(255) NOT NULL,
    name_en character varying(255),
    aliases text[] DEFAULT '{}'::text[] NOT NULL,
    search_text text NOT NULL,
    category character varying(40) NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    latitude numeric(9,6) NOT NULL,
    longitude numeric(9,6) NOT NULL,
    coord_verified boolean DEFAULT false NOT NULL,
    province_code character varying(10),
    address text,
    opening_hours text,
    hours_verified boolean DEFAULT false NOT NULL,
    typical_duration_min integer,
    indoor boolean,
    dress_code_hint character varying(120),
    activity_type character varying(40),
    ticket_vnd_min bigint,
    ticket_vnd_max bigint,
    confidence numeric(4,3) NOT NULL,
    popularity numeric(6,3) DEFAULT 0 NOT NULL,
    license character varying(40) NOT NULL,
    attribution text,
    source_dataset character varying(20),
    source_release character varying(20),
    fetched_at timestamp with time zone,
    coord_pileup boolean DEFAULT false NOT NULL,
    planning_facts jsonb,
    operating_status text,
    discoverable boolean DEFAULT true NOT NULL,
    CONSTRAINT pois_latitude_check CHECK (((latitude >= ('-90'::integer)::numeric) AND (latitude <= (90)::numeric))),
    CONSTRAINT pois_longitude_check CHECK (((longitude >= ('-180'::integer)::numeric) AND (longitude <= (180)::numeric))),
    CONSTRAINT pois_planning_facts_check CHECK (((planning_facts IS NULL) OR ((((planning_facts ->> 'version'::text) = 'dss-facts-v1'::text) AND (planning_facts ?& ARRAY['coordinates'::text, 'region'::text, 'hours'::text, 'duration_minutes'::text])) IS TRUE))),
    CONSTRAINT pois_source_dataset_check CHECK (((source_dataset)::text = ANY ((ARRAY['golden'::character varying, 'overture'::character varying, 'osm'::character varying])::text[]))),
    CONSTRAINT pois_tier_check CHECK ((tier = ANY (ARRAY[1, 2, 3, 9]))),
    CONSTRAINT pois_typical_duration_min_check CHECK ((typical_duration_min > 0))
);

CREATE TABLE public.provider_cache (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider character varying(50) NOT NULL,
    data_type character varying(30) NOT NULL,
    canonical_key character varying(128) NOT NULL,
    payload jsonb,
    status character varying(16) NOT NULL,
    error_code character varying(60),
    fetched_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_provider_cache_1 CHECK (((status)::text = ANY ((ARRAY['SUCCESS'::character varying, 'NO_RESULT'::character varying, 'ERROR'::character varying])::text[]))),
    CONSTRAINT ck_provider_cache_2 CHECK ((expires_at > fetched_at))
);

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

CREATE TABLE public.provider_usage (
    provider character varying(50) NOT NULL,
    usage_day date NOT NULL,
    calls integer NOT NULL,
    last_call_at timestamp with time zone NOT NULL,
    CONSTRAINT provider_usage_calls_check CHECK ((calls >= 0))
);

CREATE TABLE public.public_amenity_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code character varying(60) NOT NULL,
    name character varying(120) NOT NULL,
    amenity_type character varying(40) NOT NULL,
    provider_mappings jsonb DEFAULT '{}'::jsonb NOT NULL,
    active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    CONSTRAINT ck_public_amenity_categories_1 CHECK ((version > 0))
);

CREATE TABLE public.schema_migrations (
    version character varying(30) NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL,
    sha256 text DEFAULT current_setting('wolfari.migration_sha256'::text) NOT NULL,
    checksum_source text DEFAULT 'executed'::text NOT NULL,
    CONSTRAINT ck_migration_sha256 CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT ck_migration_source CHECK ((checksum_source = ANY (ARRAY['baseline'::text, 'executed'::text])))
);

ALTER TABLE ONLY public.dresscode_colors
    ADD CONSTRAINT dresscode_colors_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_context_evidence
    ADD CONSTRAINT dresscode_context_evidence_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_model_approvals
    ADD CONSTRAINT dresscode_model_approvals_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_model_reviews
    ADD CONSTRAINT dresscode_model_reviews_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_scoring_models
    ADD CONSTRAINT dresscode_scoring_models_pkey PRIMARY KEY (model_version);

ALTER TABLE ONLY public.dresscode_sources
    ADD CONSTRAINT dresscode_sources_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_weather_evidence
    ADD CONSTRAINT dresscode_weather_evidence_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_weather_evidence
    ADD CONSTRAINT dresscode_weather_evidence_weather_tag_purpose_color_id_sou_key UNIQUE (weather_tag, purpose, color_id, source_id);

ALTER TABLE ONLY public.dss_enrichment_jobs
    ADD CONSTRAINT dss_enrichment_jobs_pkey PRIMARY KEY (place_key, source, field, revision);

ALTER TABLE ONLY public.dss_snapshot_transitions
    ADD CONSTRAINT dss_snapshot_transitions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dss_source_dispositions
    ADD CONSTRAINT dss_source_dispositions_pkey PRIMARY KEY (snapshot_id, source, source_id);

ALTER TABLE ONLY public.admin_audit_logs
    ADD CONSTRAINT pk_admin_audit_logs PRIMARY KEY (id);

ALTER TABLE ONLY public.provider_cache
    ADD CONSTRAINT pk_provider_cache PRIMARY KEY (id);

ALTER TABLE ONLY public.provider_configs
    ADD CONSTRAINT pk_provider_configs PRIMARY KEY (provider, module);

ALTER TABLE ONLY public.public_amenity_categories
    ADD CONSTRAINT pk_public_amenity_categories PRIMARY KEY (id);

ALTER TABLE ONLY public.poi_curation
    ADD CONSTRAINT poi_curation_pkey PRIMARY KEY (release_id, wolfari_key);

ALTER TABLE ONLY public.poi_curation_releases
    ADD CONSTRAINT poi_curation_releases_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.poi_entities
    ADD CONSTRAINT poi_entities_pkey PRIMARY KEY (release_id, entity_id);

ALTER TABLE ONLY public.poi_entity_members
    ADD CONSTRAINT poi_entity_members_pkey PRIMARY KEY (release_id, wolfari_key);

ALTER TABLE ONLY public.poi_hours
    ADD CONSTRAINT poi_hours_pkey PRIMARY KEY (release_id, wolfari_key);

ALTER TABLE ONLY public.poi_media_batches
    ADD CONSTRAINT poi_media_batches_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.poi_media
    ADD CONSTRAINT poi_media_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.poi_snapshots
    ADD CONSTRAINT poi_snapshots_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.poi_snapshots
    ADD CONSTRAINT poi_snapshots_version_key UNIQUE (version);

ALTER TABLE ONLY public.poi_sources
    ADD CONSTRAINT poi_sources_pkey PRIMARY KEY (poi_id, source, source_id);

ALTER TABLE ONLY public.pois
    ADD CONSTRAINT pois_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pois
    ADD CONSTRAINT pois_snapshot_id_wolfari_key_key UNIQUE (snapshot_id, wolfari_key);

ALTER TABLE ONLY public.provider_usage
    ADD CONSTRAINT provider_usage_pkey PRIMARY KEY (provider);

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);

ALTER TABLE ONLY public.poi_entities
    ADD CONSTRAINT uq_poi_entities_canonical UNIQUE (release_id, canonical_key);

ALTER TABLE ONLY public.provider_cache
    ADD CONSTRAINT uq_provider_cache_1 UNIQUE (provider, data_type, canonical_key);

ALTER TABLE ONLY public.public_amenity_categories
    ADD CONSTRAINT uq_public_amenity_categories_1 UNIQUE (code);

CREATE INDEX ix_admin_audit_logs_1 ON public.admin_audit_logs USING btree (occurred_at DESC, id DESC);

CREATE INDEX ix_dresscode_model_reviews_recent ON public.dresscode_model_reviews USING btree (reviewed_at DESC);

CREATE INDEX ix_dss_disposition_mapping ON public.dss_source_dispositions USING btree (snapshot_id, wolfari_key) WHERE (wolfari_key IS NOT NULL);

CREATE INDEX ix_poi_entity_links_key ON public.poi_entity_links USING btree (COALESCE(golden_key, gers_id), scheme);

CREATE INDEX ix_poi_entity_members_entity ON public.poi_entity_members USING btree (release_id, entity_id);

CREATE INDEX ix_poi_media_gers ON public.poi_media USING btree (gers_id, batch_id) WHERE (gers_id IS NOT NULL);

CREATE INDEX ix_poi_media_golden ON public.poi_media USING btree (golden_key, batch_id) WHERE (golden_key IS NOT NULL);

CREATE INDEX ix_poi_media_sha ON public.poi_media USING btree (sha256);

CREATE INDEX ix_pois_bbox ON public.pois USING btree (snapshot_id, latitude, longitude);

CREATE INDEX ix_pois_search ON public.pois USING gin (search_text public.gin_trgm_ops);

CREATE INDEX ix_pois_snapshot_category_geo ON public.pois USING btree (snapshot_id, category, latitude, longitude);

CREATE INDEX ix_pois_snapshot_text ON public.pois USING gin (snapshot_id, search_text public.gin_trgm_ops);

CREATE INDEX ix_provider_cache_1 ON public.provider_cache USING btree (expires_at);

CREATE UNIQUE INDEX uq_dresscode_context_evidence ON public.dresscode_context_evidence USING btree (category, COALESCE(activity_type, ''::character varying), color_id, source_id);

CREATE UNIQUE INDEX uq_dresscode_model_active ON public.dresscode_scoring_models USING btree (is_active) WHERE is_active;

CREATE UNIQUE INDEX uq_poi_curation_releases_active ON public.poi_curation_releases USING btree (snapshot_id) WHERE is_active;

CREATE UNIQUE INDEX uq_poi_media_batches_active ON public.poi_media_batches USING btree (is_active) WHERE is_active;

CREATE UNIQUE INDEX uq_poi_media_gers_sha ON public.poi_media USING btree (batch_id, gers_id, sha256) WHERE (gers_id IS NOT NULL);

CREATE UNIQUE INDEX uq_poi_media_golden_sha ON public.poi_media USING btree (batch_id, golden_key, sha256) WHERE (golden_key IS NOT NULL);

CREATE UNIQUE INDEX uq_poi_media_hero_gers ON public.poi_media USING btree (batch_id, gers_id) WHERE (((role)::text = 'hero'::text) AND ((status)::text = 'accepted'::text) AND (gers_id IS NOT NULL));

CREATE UNIQUE INDEX uq_poi_media_hero_golden ON public.poi_media USING btree (batch_id, golden_key) WHERE (((role)::text = 'hero'::text) AND ((status)::text = 'accepted'::text) AND (golden_key IS NOT NULL));

CREATE UNIQUE INDEX uq_poi_snapshots_active ON public.poi_snapshots USING btree (is_active) WHERE is_active;

ALTER TABLE ONLY public.dresscode_context_evidence
    ADD CONSTRAINT dresscode_context_evidence_color_id_fkey FOREIGN KEY (color_id) REFERENCES public.dresscode_colors(id);

ALTER TABLE ONLY public.dresscode_context_evidence
    ADD CONSTRAINT dresscode_context_evidence_source_id_fkey FOREIGN KEY (source_id) REFERENCES public.dresscode_sources(id);

ALTER TABLE ONLY public.dresscode_model_approvals
    ADD CONSTRAINT dresscode_model_approvals_model_version_fkey FOREIGN KEY (model_version) REFERENCES public.dresscode_scoring_models(model_version);

ALTER TABLE ONLY public.dresscode_model_reviews
    ADD CONSTRAINT dresscode_model_reviews_model_version_fkey FOREIGN KEY (model_version) REFERENCES public.dresscode_scoring_models(model_version);

ALTER TABLE ONLY public.dresscode_weather_evidence
    ADD CONSTRAINT dresscode_weather_evidence_color_id_fkey FOREIGN KEY (color_id) REFERENCES public.dresscode_colors(id);

ALTER TABLE ONLY public.dresscode_weather_evidence
    ADD CONSTRAINT dresscode_weather_evidence_source_id_fkey FOREIGN KEY (source_id) REFERENCES public.dresscode_sources(id);

ALTER TABLE ONLY public.dss_source_dispositions
    ADD CONSTRAINT dss_source_dispositions_snapshot_id_fkey FOREIGN KEY (snapshot_id) REFERENCES public.poi_snapshots(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.poi_entity_members
    ADD CONSTRAINT fk_poi_entity_members_entity FOREIGN KEY (release_id, entity_id) REFERENCES public.poi_entities(release_id, entity_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.poi_curation
    ADD CONSTRAINT poi_curation_release_id_fkey FOREIGN KEY (release_id) REFERENCES public.poi_curation_releases(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.poi_curation_releases
    ADD CONSTRAINT poi_curation_releases_snapshot_id_fkey FOREIGN KEY (snapshot_id) REFERENCES public.poi_snapshots(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.poi_entities
    ADD CONSTRAINT poi_entities_release_id_fkey FOREIGN KEY (release_id) REFERENCES public.poi_curation_releases(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.poi_entity_links
    ADD CONSTRAINT poi_entity_links_batch_id_fkey FOREIGN KEY (batch_id) REFERENCES public.poi_media_batches(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.poi_hours
    ADD CONSTRAINT poi_hours_release_id_fkey FOREIGN KEY (release_id) REFERENCES public.poi_curation_releases(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.poi_media
    ADD CONSTRAINT poi_media_batch_id_fkey FOREIGN KEY (batch_id) REFERENCES public.poi_media_batches(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.poi_sources
    ADD CONSTRAINT poi_sources_poi_id_fkey FOREIGN KEY (poi_id) REFERENCES public.pois(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.pois
    ADD CONSTRAINT pois_snapshot_id_fkey FOREIGN KEY (snapshot_id) REFERENCES public.poi_snapshots(id) ON DELETE CASCADE;

INSERT INTO dresscode_colors(id,name_vi,hex,hex_source_url,palette_version)
 SELECT id,name_vi,hex,hex_source_url,palette_version FROM jsonb_to_recordset('[{"id":"black","name_vi":"Đen","hex":"#111111","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"cream","name_vi":"Kem","hex":"#F5ECD7","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"camel","name_vi":"Camel","hex":"#C19A6B","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"light_gray","name_vi":"Xám nhạt","hex":"#D1D5DB","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"lavender","name_vi":"Tím lavender","hex":"#BDB2FF","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"firebrick","name_vi":"Đỏ chu sa","hex":"#B22222","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"aqua","name_vi":"Xanh ngọc","hex":"#A8DADC","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"wine","name_vi":"Đỏ rượu","hex":"#722F37","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"white","name_vi":"Trắng","hex":"#FFFFFF","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"navy","name_vi":"Navy","hex":"#1E3A5F","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"red","name_vi":"Đỏ","hex":"#DC2626","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"cobalt","name_vi":"Xanh cobalt","hex":"#2563EB","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"burgundy","name_vi":"Burgundy","hex":"#800020","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"denim","name_vi":"Xanh denim","hex":"#4A6FA5","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"coral","name_vi":"San hô","hex":"#FF7F50","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"sun_yellow","name_vi":"Vàng nắng","hex":"#F4C430","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"beige","name_vi":"Be","hex":"#D4B896","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"mustard","name_vi":"Vàng mustard","hex":"#D4A017","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"olive","name_vi":"Olive","hex":"#6B7C4A","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"sky_blue","name_vi":"Xanh thủy","hex":"#6CB4EE","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"terracotta","name_vi":"Cam đất","hex":"#C66E3A","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"gray","name_vi":"Xám","hex":"#9CA3AF","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"gold","name_vi":"Vàng ánh kim","hex":"#D4AF37","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"neon_orange","name_vi":"Cam nổi bật","hex":"#FF6C11","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"neon_yellow","name_vi":"Vàng nổi bật","hex":"#FFFF00","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"neon_pink","name_vi":"Hồng nổi bật","hex":"#EA4893","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"hot_pink","name_vi":"Hồng đậm","hex":"#FF1493","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"blush","name_vi":"Hồng phấn","hex":"#F4B8C1","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"brown","name_vi":"Nâu","hex":"#6B4226","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"sage","name_vi":"Xanh sage","hex":"#8FBC8F","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"ivory","name_vi":"Trắng kem","hex":"#FFF8DC","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"burnt_orange","name_vi":"Cam đất đậm","hex":"#C2410C","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"pale_yellow","name_vi":"Vàng nhạt","hex":"#FFD580","hex_source_url":null,"palette_version":"wolfari-report-v1"},{"id":"pale_pink","name_vi":"Hồng phấn nhạt","hex":"#F8B4C4","hex_source_url":null,"palette_version":"wolfari-report-v1"}]'::jsonb)
 AS x(id text,name_vi text,hex text,hex_source_url text,palette_version text);
INSERT INTO dresscode_sources(id,source_name,source_url,source_type,applicability,reviewed_at,status)
 SELECT id,source_name,source_url,source_type,applicability,reviewed_at,status FROM jsonb_to_recordset('[{"id":"choose_art","source_name":"ChooseMyFashion – Art Gallery","source_url":null,"source_type":"style_article","applicability":"gallery; museum by analogy","reviewed_at":null,"status":"needs_review"},{"id":"gaonau_heritage","source_name":"Gạo Nâu – Di tích Huế, Hội An","source_url":null,"source_type":"style_article","applicability":"historic, old_quarter, craft_village, bridge","reviewed_at":null,"status":"needs_review"},{"id":"organizing_travel","source_name":"Organizing.TV – Travel Color Palette","source_url":null,"source_type":"style_article","applicability":"general travel palette","reviewed_at":null,"status":"needs_review"},{"id":"holiday_scenic","source_name":"Book Holiday Photos – Scenic Photos","source_url":null,"source_type":"style_article","applicability":"scenic photographs; not clothing safety","reviewed_at":null,"status":"needs_review"},{"id":"choose_fall","source_name":"ChooseMyFashion – Fall Foliage","source_url":null,"source_type":"style_article","applicability":"autumn photographs; park by analogy","reviewed_at":null,"status":"needs_review"},{"id":"uniqlo_beach","source_name":"UNIQLO – Đi biển","source_url":null,"source_type":"style_article","applicability":"beach style","reviewed_at":null,"status":"needs_review"},{"id":"vna_temple","source_name":"Vietnam Airlines – Chùa Tam Chúc","source_url":null,"source_type":"style_article","applicability":"temple style; venue rules must be checked separately","reviewed_at":null,"status":"needs_review"},{"id":"patpat_zoo","source_name":"PatPat – Zoo Outfits","source_url":null,"source_type":"style_article","applicability":"zoo; not aquarium","reviewed_at":null,"status":"needs_review"},{"id":"macgi_park","source_name":"Macgi – Theme Park Outfits","source_url":null,"source_type":"style_article","applicability":"theme park and group photographs","reviewed_at":null,"status":"needs_review"},{"id":"cao_market","source_name":"Cáo Experiences – Market Tour","source_url":null,"source_type":"style_article","applicability":"market and food street","reviewed_at":null,"status":"needs_review"},{"id":"choose_night","source_name":"ChooseMyFashion – Concert Outfits, Night Out","source_url":null,"source_type":"style_article","applicability":"performance and nightlife","reviewed_at":null,"status":"needs_review"},{"id":"cleveland_water","source_name":"Cleveland Clinic – Swimsuit Visibility","source_url":"https://health.clevelandclinic.org/swimsuit-colors-in-water","source_type":"expert_guidance","applicability":"water visibility guidance; HEX is not certified safety equipment","reviewed_at":null,"status":"needs_review"},{"id":"ivae_cave","source_name":"IVAE Studios – Cenote Photography","source_url":null,"source_type":"style_article","applicability":"cave photography by analogy","reviewed_at":null,"status":"needs_review"},{"id":"nps_essentials","source_name":"US National Park Service – Ten Essentials","source_url":"https://www.nps.gov/articles/10essentials.htm","source_type":"expert_guidance","applicability":"outdoor visibility and protective equipment; not certified by HEX","reviewed_at":null,"status":"needs_review"},{"id":"choose_date","source_name":"ChooseMyFashion – Date Night","source_url":null,"source_type":"style_article","applicability":"restaurant style","reviewed_at":null,"status":"needs_review"},{"id":"vogue_coffee","source_name":"Vogue – Coffeecore, Coffee Date","source_url":null,"source_type":"style_article","applicability":"cafe style","reviewed_at":null,"status":"needs_review"},{"id":"choose_resort","source_name":"ChooseMyFashion – Resort Wear","source_url":null,"source_type":"style_article","applicability":"accommodation style","reviewed_at":null,"status":"needs_review"},{"id":"choose_neutral","source_name":"ChooseMyFashion – Neutral Outfits","source_url":null,"source_type":"style_article","applicability":"general style fallback","reviewed_at":null,"status":"needs_review"},{"id":"choose_spa","source_name":"ChooseMyFashion – Spa Day","source_url":null,"source_type":"style_article","applicability":"wellness style","reviewed_at":null,"status":"needs_review"},{"id":"choose_travel","source_name":"ChooseMyFashion – Travel Outfit","source_url":null,"source_type":"style_article","applicability":"transport and traveler service style","reviewed_at":null,"status":"needs_review"},{"id":"ichinose_2024","source_name":"Ichinose, Pan and Yoshida (2024)","source_url":"https://doi.org/10.1007/s00484-024-02726-1","source_type":"empirical_research","applicability":"same-design textile surface temperature under solar radiation; no UPF or body-temperature inference","reviewed_at":null,"status":"needs_review"},{"id":"choose_rain","source_name":"ChooseMyFashion – Rainy Day","source_url":null,"source_type":"style_article","applicability":"urban rain style","reviewed_at":null,"status":"needs_review"},{"id":"organizing_cold","source_name":"Organizing.TV – Cold City Travel","source_url":null,"source_type":"style_article","applicability":"cold-weather style; no color-based insulation claim","reviewed_at":null,"status":"needs_review"},{"id":"gaonau_night","source_name":"Gạo Nâu – Hội An đèn lồng đêm","source_url":null,"source_type":"style_article","applicability":"night photographs, not general weather","reviewed_at":null,"status":"needs_review"}]'::jsonb)
 AS x(id text,source_name text,source_url text,source_type text,applicability text,reviewed_at timestamptz,status text);
INSERT INTO dresscode_context_evidence(category,activity_type,color_id,priority,evidence_level,source_id,status)
 SELECT context_key,activity_type,color_id,priority,evidence_level,source_id,status FROM jsonb_to_recordset('[{"context_key":"museum","color_id":"black","source_id":"choose_art","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"museum","color_id":"cream","source_id":"choose_art","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"museum","color_id":"camel","source_id":"choose_art","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"museum","color_id":"light_gray","source_id":"choose_art","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"historic","color_id":"lavender","source_id":"gaonau_heritage","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"historic","color_id":"firebrick","source_id":"gaonau_heritage","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"historic","color_id":"aqua","source_id":"gaonau_heritage","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"historic","color_id":"wine","source_id":"gaonau_heritage","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"attraction","color_id":"cream","source_id":"organizing_travel","evidence_level":"D","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"attraction","color_id":"white","source_id":"organizing_travel","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"attraction","color_id":"navy","source_id":"organizing_travel","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"viewpoint","color_id":"white","source_id":"holiday_scenic","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"viewpoint","color_id":"red","source_id":"holiday_scenic","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"viewpoint","color_id":"cream","source_id":"holiday_scenic","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"viewpoint","color_id":"cobalt","source_id":"holiday_scenic","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"park","color_id":"cream","source_id":"choose_fall","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"park","color_id":"burgundy","source_id":"choose_fall","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"park","color_id":"navy","source_id":"choose_fall","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"park","color_id":"denim","source_id":"choose_fall","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"beach","color_id":"white","source_id":"uniqlo_beach","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"beach","color_id":"coral","source_id":"uniqlo_beach","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"beach","color_id":"sun_yellow","source_id":"uniqlo_beach","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"beach","color_id":"navy","source_id":"uniqlo_beach","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"temple","color_id":"white","source_id":"vna_temple","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"temple","color_id":"cream","source_id":"vna_temple","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"temple","color_id":"beige","source_id":"vna_temple","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"temple","color_id":"aqua","source_id":"vna_temple","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"gallery","color_id":"black","source_id":"choose_art","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"gallery","color_id":"cream","source_id":"choose_art","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"gallery","color_id":"camel","source_id":"choose_art","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"gallery","color_id":"light_gray","source_id":"choose_art","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"zoo","color_id":"white","source_id":"patpat_zoo","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"zoo","color_id":"red","source_id":"patpat_zoo","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"zoo","color_id":"mustard","source_id":"patpat_zoo","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"zoo","color_id":"coral","source_id":"patpat_zoo","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"theme_park","color_id":"coral","source_id":"macgi_park","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"theme_park","color_id":"white","source_id":"macgi_park","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"theme_park","color_id":"navy","source_id":"macgi_park","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"theme_park","color_id":"olive","source_id":"macgi_park","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"old_quarter","color_id":"aqua","source_id":"gaonau_heritage","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"old_quarter","color_id":"lavender","source_id":"gaonau_heritage","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"old_quarter","color_id":"sky_blue","source_id":"gaonau_heritage","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"old_quarter","color_id":"white","source_id":"gaonau_heritage","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"craft_village","color_id":"cream","source_id":"gaonau_heritage","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"craft_village","color_id":"aqua","source_id":"gaonau_heritage","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"craft_village","color_id":"terracotta","source_id":"gaonau_heritage","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"market","color_id":"navy","source_id":"cao_market","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"market","color_id":"black","source_id":"cao_market","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"market","color_id":"denim","source_id":"cao_market","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"market","color_id":"gray","source_id":"cao_market","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"nature_area","color_id":"white","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"nature_area","color_id":"red","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"nature_area","color_id":"cream","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"nature_area","color_id":"coral","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"performance_venue","color_id":"black","source_id":"choose_night","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"performance_venue","color_id":"burgundy","source_id":"choose_night","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"performance_venue","color_id":"white","source_id":"choose_night","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"performance_venue","color_id":"gold","source_id":"choose_night","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"water_park","color_id":"neon_orange","source_id":"cleveland_water","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"water_park","color_id":"neon_yellow","source_id":"cleveland_water","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"water_park","color_id":"neon_pink","source_id":"cleveland_water","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"playground","color_id":"coral","source_id":"macgi_park","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"playground","color_id":"white","source_id":"macgi_park","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"playground","color_id":"sun_yellow","source_id":"macgi_park","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"walking_street","color_id":"navy","source_id":"organizing_travel","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"walking_street","color_id":"white","source_id":"organizing_travel","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"walking_street","color_id":"cream","source_id":"organizing_travel","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"walking_street","color_id":"camel","source_id":"organizing_travel","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"bridge","color_id":"lavender","source_id":"gaonau_heritage","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"bridge","color_id":"hot_pink","source_id":"gaonau_heritage","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"bridge","color_id":"aqua","source_id":"gaonau_heritage","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"cave","color_id":"cream","source_id":"ivae_cave","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"cave","color_id":"white","source_id":"ivae_cave","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"cave","color_id":"blush","source_id":"ivae_cave","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"waterfall","color_id":"red","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"waterfall","color_id":"white","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"waterfall","color_id":"cream","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"waterfall","color_id":"coral","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"campground","color_id":"olive","source_id":"organizing_travel","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"campground","color_id":"cream","source_id":"organizing_travel","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"campground","color_id":"mustard","source_id":"organizing_travel","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"campground","color_id":"camel","source_id":"organizing_travel","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"trailhead","color_id":"neon_orange","source_id":"nps_essentials","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"trailhead","color_id":"neon_yellow","source_id":"nps_essentials","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"trailhead","color_id":"red","source_id":"nps_essentials","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"restaurant","color_id":"black","source_id":"choose_date","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"restaurant","color_id":"burgundy","source_id":"choose_date","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"restaurant","color_id":"navy","source_id":"choose_date","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"restaurant","color_id":"cream","source_id":"choose_date","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"food_street","color_id":"navy","source_id":"cao_market","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"food_street","color_id":"black","source_id":"cao_market","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"food_street","color_id":"gray","source_id":"cao_market","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"cafe","color_id":"beige","source_id":"vogue_coffee","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"cafe","color_id":"brown","source_id":"vogue_coffee","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"cafe","color_id":"cream","source_id":"vogue_coffee","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"cafe","color_id":"blush","source_id":"vogue_coffee","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"accommodation","color_id":"cream","source_id":"choose_resort","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"accommodation","color_id":"white","source_id":"choose_resort","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"accommodation","color_id":"camel","source_id":"choose_resort","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"accommodation","color_id":"black","source_id":"choose_resort","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"bar_nightlife","color_id":"black","source_id":"choose_night","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"bar_nightlife","color_id":"burgundy","source_id":"choose_night","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"bar_nightlife","color_id":"gold","source_id":"choose_night","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"shopping","color_id":"navy","source_id":"choose_neutral","evidence_level":"D","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"shopping","color_id":"white","source_id":"choose_neutral","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"shopping","color_id":"beige","source_id":"choose_neutral","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"shopping","color_id":"black","source_id":"choose_neutral","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"entertainment","color_id":"coral","source_id":"macgi_park","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"entertainment","color_id":"white","source_id":"macgi_park","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"entertainment","color_id":"blush","source_id":"macgi_park","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"entertainment","color_id":"navy","source_id":"macgi_park","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"sports_recreation","color_id":"navy","source_id":"choose_neutral","evidence_level":"D","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"sports_recreation","color_id":"white","source_id":"choose_neutral","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"sports_recreation","color_id":"black","source_id":"choose_neutral","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"sports_recreation","color_id":"gray","source_id":"choose_neutral","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"wellness","color_id":"cream","source_id":"choose_spa","evidence_level":"D","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"wellness","color_id":"beige","source_id":"choose_spa","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"wellness","color_id":"sage","source_id":"choose_spa","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"transport_hub","color_id":"navy","source_id":"choose_travel","evidence_level":"D","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"transport_hub","color_id":"gray","source_id":"choose_travel","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"transport_hub","color_id":"black","source_id":"choose_travel","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"transport_hub","color_id":"white","source_id":"choose_travel","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"traveler_service","color_id":"navy","source_id":"choose_travel","evidence_level":"D","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"traveler_service","color_id":"cream","source_id":"choose_travel","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"traveler_service","color_id":"white","source_id":"choose_travel","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"other","color_id":"cream","source_id":"choose_neutral","evidence_level":"D","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"other","color_id":"navy","source_id":"choose_neutral","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"other","color_id":"white","source_id":"choose_neutral","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"}]'::jsonb)
 AS x(context_key text,activity_type text,color_id text,priority text,evidence_level text,source_id text,status text);
INSERT INTO dresscode_weather_evidence(weather_tag,purpose,color_id,priority,evidence_level,source_id,status)
 SELECT context_key,purpose,color_id,priority,evidence_level,source_id,status FROM jsonb_to_recordset('[{"context_key":"HOT_SUNNY","color_id":"white","source_id":"ichinose_2024","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"HOT_SUNNY","color_id":"ivory","source_id":"ichinose_2024","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"HOT_SUNNY","color_id":"beige","source_id":"ichinose_2024","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"HOT_SUNNY","color_id":"light_gray","source_id":"ichinose_2024","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"BRIGHT_PHOTO","color_id":"coral","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"PHOTOGRAPHY","status":"needs_review"},{"context_key":"BRIGHT_PHOTO","color_id":"firebrick","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"PHOTOGRAPHY","status":"needs_review"},{"context_key":"BRIGHT_PHOTO","color_id":"sun_yellow","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"PHOTOGRAPHY","status":"needs_review"},{"context_key":"MILD","color_id":"cream","source_id":"organizing_travel","evidence_level":"D","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"MILD","color_id":"navy","source_id":"organizing_travel","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"MILD","color_id":"camel","source_id":"organizing_travel","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"MILD","color_id":"sage","source_id":"organizing_travel","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"OVERCAST_PHOTO","color_id":"cobalt","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"PHOTOGRAPHY","status":"needs_review"},{"context_key":"OVERCAST_PHOTO","color_id":"coral","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"PHOTOGRAPHY","status":"needs_review"},{"context_key":"OVERCAST_PHOTO","color_id":"mustard","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"PHOTOGRAPHY","status":"needs_review"},{"context_key":"OVERCAST_PHOTO","color_id":"red","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"PHOTOGRAPHY","status":"needs_review"},{"context_key":"URBAN_RAIN","color_id":"navy","source_id":"choose_rain","evidence_level":"D","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"URBAN_RAIN","color_id":"black","source_id":"choose_rain","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"URBAN_RAIN","color_id":"gray","source_id":"choose_rain","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"LOW_VISIBILITY","color_id":"neon_orange","source_id":"nps_essentials","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"LOW_VISIBILITY","color_id":"neon_yellow","source_id":"nps_essentials","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"LOW_VISIBILITY","color_id":"neon_pink","source_id":"nps_essentials","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"COLD","color_id":"burgundy","source_id":"organizing_cold","evidence_level":"D","activity_type":null,"priority":"PRIMARY","purpose":"GENERAL","status":"needs_review"},{"context_key":"COLD","color_id":"navy","source_id":"organizing_cold","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"COLD","color_id":"camel","source_id":"organizing_cold","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"COLD","color_id":"burnt_orange","source_id":"organizing_cold","evidence_level":"D","activity_type":null,"priority":"ALTERNATIVE","purpose":"GENERAL","status":"needs_review"},{"context_key":"SNOW_PHOTO","color_id":"red","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"PRIMARY","purpose":"PHOTOGRAPHY","status":"needs_review"},{"context_key":"SNOW_PHOTO","color_id":"cobalt","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"PHOTOGRAPHY","status":"needs_review"},{"context_key":"SNOW_PHOTO","color_id":"mustard","source_id":"holiday_scenic","evidence_level":"G","activity_type":null,"priority":"ALTERNATIVE","purpose":"PHOTOGRAPHY","status":"needs_review"},{"context_key":"NIGHT_PHOTO","color_id":"ivory","source_id":"gaonau_night","evidence_level":"T","activity_type":null,"priority":"PRIMARY","purpose":"PHOTOGRAPHY","status":"needs_review"},{"context_key":"NIGHT_PHOTO","color_id":"pale_yellow","source_id":"gaonau_night","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"PHOTOGRAPHY","status":"needs_review"},{"context_key":"NIGHT_PHOTO","color_id":"pale_pink","source_id":"gaonau_night","evidence_level":"T","activity_type":null,"priority":"ALTERNATIVE","purpose":"PHOTOGRAPHY","status":"needs_review"}]'::jsonb)
 AS x(context_key text,purpose text,color_id text,priority text,evidence_level text,source_id text,status text);
INSERT INTO dresscode_scoring_models(model_version,beta_d,beta_w,method,status,is_active,approved_at,approved_by)
 VALUES ('ahp-d2-w1-v1',2.0/3,1.0/3,'AHP_INITIAL','approved',true,now(),'Wolfari technical baseline; not empirically validated');
INSERT INTO provider_configs(provider, module) VALUES
  ('OPEN_METEO', 'WEATHER'),
  ('GEOAPIFY', 'PLACES'),
  ('OSRM', 'ROUTE')
ON CONFLICT (provider, module) DO NOTHING;

INSERT INTO public.schema_migrations(version) VALUES ('V001');
COMMIT;
