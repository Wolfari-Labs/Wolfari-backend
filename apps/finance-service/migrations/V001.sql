-- Wolfari finance_db. Install once on an empty database with its application role.
-- Final schema of 90336eb, including constraints, triggers, and required reference rows.
BEGIN;
DO $$ BEGIN
    IF current_database() <> 'finance_db' OR current_user <> 'finance_app' THEN
        RAISE EXCEPTION 'Wrong database or role';
    END IF;
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO finance_app;
SET LOCAL search_path = public;
-- Trigger functions may refer to tables declared later in the same transaction.
SET LOCAL check_function_bodies = false;

CREATE FUNCTION public.protect_finance_file() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'File history is retained'; END IF;
  IF ROW(NEW.object_key,NEW.fund_id,NEW.uploader_user_id,NEW.sha256,NEW.mime_type,NEW.size_bytes,NEW.created_at)
     IS DISTINCT FROM ROW(OLD.object_key,OLD.fund_id,OLD.uploader_user_id,OLD.sha256,OLD.mime_type,OLD.size_bytes,OLD.created_at)
  THEN RAISE EXCEPTION 'File identity is immutable'; END IF;
  IF OLD.bound_at IS NOT NULL AND ROW(NEW.contribution_id,NEW.expense_id,NEW.bound_at,NEW.state)
     IS DISTINCT FROM ROW(OLD.contribution_id,OLD.expense_id,OLD.bound_at,OLD.state)
  THEN RAISE EXCEPTION 'File binding is immutable'; END IF;
  IF OLD.state = 'DELETING' AND NEW.state <> 'DELETING'
  THEN RAISE EXCEPTION 'File deletion is irreversible'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.reject_ledger_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'Ledger is append-only; use a reversal'; END $$;

CREATE TABLE public.bank_transfer_receipts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider character varying(30) NOT NULL,
    provider_transaction_id character varying(150) NOT NULL,
    transfer_type character varying(8) NOT NULL,
    amount bigint NOT NULL,
    content text NOT NULL,
    account_number character varying(80) NOT NULL,
    bank_gateway character varying(80),
    reference_code character varying(150),
    sub_account character varying(80),
    transaction_at timestamp with time zone,
    payload jsonb NOT NULL,
    processing_status character varying(20) NOT NULL,
    review_reason character varying(60),
    fund_id uuid,
    contribution_id uuid,
    received_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    processed_at timestamp with time zone,
    resolution character varying(30),
    resolution_note text,
    resolved_by_user_id uuid,
    resolved_at timestamp with time zone,
    resolution_operation_id uuid,
    CONSTRAINT ck_bank_transfer_receipts_1 CHECK (((transfer_type)::text = ANY ((ARRAY['IN'::character varying, 'OUT'::character varying])::text[]))),
    CONSTRAINT ck_bank_transfer_receipts_2 CHECK ((amount > 0)),
    CONSTRAINT ck_bank_transfer_receipts_3 CHECK (((processing_status)::text = ANY ((ARRAY['MATCHED'::character varying, 'UNMATCHED'::character varying, 'NEEDS_REVIEW'::character varying, 'IGNORED'::character varying, 'RESOLVED'::character varying])::text[]))),
    CONSTRAINT ck_bank_transfer_receipts_4 CHECK ((((processing_status)::text = 'MATCHED'::text) = (contribution_id IS NOT NULL))),
    CONSTRAINT ck_bank_transfer_receipts_5 CHECK (((contribution_id IS NULL) OR (fund_id IS NOT NULL))),
    CONSTRAINT ck_bank_transfer_receipts_6 CHECK (((resolution IS NULL) OR ((resolution)::text = ANY ((ARRAY['RETURNED_TO_SENDER'::character varying, 'HANDLED_IN_APP'::character varying, 'NOT_OURS'::character varying])::text[])))),
    CONSTRAINT ck_bank_transfer_receipts_7 CHECK (((resolution_note IS NULL) OR ((char_length(resolution_note) >= 1) AND (char_length(resolution_note) <= 500)))),
    CONSTRAINT ck_bank_transfer_receipts_8 CHECK ((((processing_status)::text = 'RESOLVED'::text) = ((resolution IS NOT NULL) AND (resolution_note IS NOT NULL) AND (resolved_by_user_id IS NOT NULL) AND (resolved_at IS NOT NULL) AND (resolution_operation_id IS NOT NULL) AND (fund_id IS NOT NULL))))
);

CREATE TABLE public.closure_confirmations (
    closure_id uuid NOT NULL,
    user_id uuid NOT NULL,
    snapshot_hash character varying(128) NOT NULL,
    confirmed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

COMMENT ON COLUMN public.closure_confirmations.user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.command_receipts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    operation_id uuid,
    actor_user_id uuid,
    command_scope character varying(60) NOT NULL,
    idempotency_key character varying(120) NOT NULL,
    request_hash character varying(128) NOT NULL,
    status character varying(16) NOT NULL,
    response jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    system_actor character varying(60),
    CONSTRAINT ck_command_receipts_1 CHECK (((status)::text = ANY ((ARRAY['PROCESSING'::character varying, 'COMMITTED'::character varying, 'REJECTED'::character varying, 'CANCELLED'::character varying])::text[]))),
    CONSTRAINT ck_command_receipts_2 CHECK (((actor_user_id IS NULL) <> (system_actor IS NULL)))
);

COMMENT ON COLUMN public.command_receipts.actor_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.contribution_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    fund_id uuid NOT NULL,
    title character varying(200) NOT NULL,
    amount_per_member bigint,
    due_at timestamp with time zone,
    status character varying(16) DEFAULT 'OPEN'::character varying NOT NULL,
    created_by_user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_at timestamp with time zone,
    note text,
    version integer DEFAULT 1 NOT NULL,
    CONSTRAINT ck_contribution_requests_1 CHECK ((version > 0)),
    CONSTRAINT ck_contribution_requests_2 CHECK (((status)::text = ANY ((ARRAY['OPEN'::character varying, 'CLOSED'::character varying, 'CANCELLED'::character varying])::text[]))),
    CONSTRAINT ck_contribution_requests_3 CHECK ((amount_per_member > 0))
);

COMMENT ON COLUMN public.contribution_requests.created_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.contributions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    request_id uuid NOT NULL,
    fund_id uuid NOT NULL,
    member_user_id uuid NOT NULL,
    amount bigint NOT NULL,
    status character varying(24) DEFAULT 'PENDING'::character varying NOT NULL,
    destination_snapshot jsonb NOT NULL,
    destination_version integer NOT NULL,
    member_reported_at timestamp with time zone,
    confirmed_by_user_id uuid,
    confirmed_at timestamp with time zone,
    waived_reason text,
    cancelled_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    self_contribution boolean DEFAULT false NOT NULL,
    transfer_evidence_object_key text,
    rejected_reason text,
    waived_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    reversed_at timestamp with time zone,
    replaces_contribution_id uuid,
    CONSTRAINT ck_contributions_1 CHECK ((version > 0)),
    CONSTRAINT ck_contributions_2 CHECK (((status)::text = ANY ((ARRAY['PENDING'::character varying, 'TRANSFER_REPORTED'::character varying, 'CONFIRMED'::character varying, 'WAIVED'::character varying, 'CANCELLED'::character varying, 'REVERSED'::character varying])::text[]))),
    CONSTRAINT ck_contributions_3 CHECK ((amount > 0)),
    CONSTRAINT ck_contributions_4 CHECK (((replaces_contribution_id IS NULL) OR (replaces_contribution_id <> id)))
);

COMMENT ON COLUMN public.contributions.member_user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.contributions.confirmed_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.contributions.replaces_contribution_id IS 'The CANCELLED contribution this one was issued again for.';

CREATE TABLE public.finance_audit_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    fund_id uuid NOT NULL,
    actor_user_id uuid,
    action character varying(60) NOT NULL,
    entity_type character varying(40) NOT NULL,
    entity_id uuid,
    from_version integer,
    to_version integer,
    reason text,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    correlation_id uuid NOT NULL,
    system_actor character varying(60)
);

COMMENT ON COLUMN public.finance_audit_logs.actor_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.finance_closures (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    fund_id uuid NOT NULL,
    requested_by_user_id uuid NOT NULL,
    status character varying(24) NOT NULL,
    snapshot_finance_version integer NOT NULL,
    snapshot_schema_version smallint NOT NULL,
    snapshot_json jsonb NOT NULL,
    snapshot_hash character varying(128) NOT NULL,
    requested_at timestamp with time zone NOT NULL,
    cancelled_at timestamp with time zone,
    cancelled_reason text,
    closed_at timestamp with time zone,
    CONSTRAINT ck_finance_closures_1 CHECK ((snapshot_schema_version > 0)),
    CONSTRAINT ck_finance_closures_2 CHECK (((status)::text = ANY ((ARRAY['PENDING_CONFIRMATIONS'::character varying, 'CANCELLED'::character varying, 'COMPLETED'::character varying])::text[])))
);

COMMENT ON COLUMN public.finance_closures.requested_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.finance_files (
    object_key text NOT NULL,
    fund_id uuid NOT NULL,
    uploader_user_id uuid NOT NULL,
    sha256 text NOT NULL,
    mime_type text NOT NULL,
    size_bytes integer NOT NULL,
    state text DEFAULT 'UPLOADING'::text NOT NULL,
    contribution_id uuid,
    expense_id uuid,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    bound_at timestamp with time zone,
    cleanup_after timestamp with time zone DEFAULT (clock_timestamp() + '24:00:00'::interval) NOT NULL,
    CONSTRAINT finance_files_check CHECK ((num_nonnulls(contribution_id, expense_id) <= 1)),
    CONSTRAINT finance_files_check1 CHECK (((bound_at IS NULL) = ((contribution_id IS NULL) AND (expense_id IS NULL)))),
    CONSTRAINT finance_files_check2 CHECK (((bound_at IS NULL) OR (state = 'READY'::text))),
    CONSTRAINT finance_files_mime_type_check CHECK ((mime_type = ANY (ARRAY['image/jpeg'::text, 'image/png'::text, 'application/pdf'::text]))),
    CONSTRAINT finance_files_sha256_check CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT finance_files_size_bytes_check CHECK (((size_bytes >= 1) AND (size_bytes <= 10485760))),
    CONSTRAINT finance_files_state_check CHECK ((state = ANY (ARRAY['UPLOADING'::text, 'READY'::text, 'DELETING'::text])))
);

CREATE TABLE public.financial_notes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    fund_id uuid NOT NULL,
    payer_user_id uuid,
    amount bigint,
    description text NOT NULL,
    created_by_user_id uuid NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT ck_financial_notes_1 CHECK ((version > 0)),
    CONSTRAINT ck_financial_notes_2 CHECK ((amount >= 0))
);

COMMENT ON COLUMN public.financial_notes.payer_user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.financial_notes.created_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.fund_expenses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    fund_id uuid NOT NULL,
    title character varying(200) NOT NULL,
    description text,
    amount bigint NOT NULL,
    receipt_object_key text,
    status character varying(16) DEFAULT 'DRAFT'::character varying NOT NULL,
    created_by_user_id uuid NOT NULL,
    submitted_at timestamp with time zone,
    confirmed_by_user_id uuid,
    confirmed_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    cancelled_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    category character varying(80),
    paid_at timestamp with time zone,
    payment_method character varying(30),
    paid_by_user_id uuid,
    rejected_reason text,
    deleted_at timestamp with time zone,
    source character varying(20) DEFAULT 'MANUAL'::character varying NOT NULL,
    advanced_by_user_id uuid,
    CONSTRAINT ck_fund_expenses_1 CHECK ((version > 0)),
    CONSTRAINT ck_fund_expenses_2 CHECK (((status)::text = ANY ((ARRAY['DRAFT'::character varying, 'SUBMITTED'::character varying, 'CONFIRMED'::character varying, 'REJECTED'::character varying, 'REVERSED'::character varying])::text[]))),
    CONSTRAINT ck_fund_expenses_3 CHECK (((deleted_at IS NULL) OR ((status)::text = 'DRAFT'::text))),
    CONSTRAINT ck_fund_expenses_4 CHECK ((amount > 0))
);

COMMENT ON COLUMN public.fund_expenses.created_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.fund_expenses.confirmed_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.fund_expenses.paid_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.fund_expenses.advanced_by_user_id IS 'Member who advanced the money; informational, creates no ledger entry.';

CREATE TABLE public.fund_holder_handovers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    fund_id uuid NOT NULL,
    old_holder_user_id uuid NOT NULL,
    new_holder_user_id uuid NOT NULL,
    nominated_by_user_id uuid NOT NULL,
    status character varying(16) DEFAULT 'NOMINATED'::character varying NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    snapshot_finance_version integer,
    snapshot jsonb,
    accepted_at timestamp with time zone,
    old_holder_confirmed_at timestamp with time zone,
    new_holder_confirmed_at timestamp with time zone,
    completed_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    cancellation_reason character varying(1024),
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT fund_holder_handovers_check CHECK ((old_holder_user_id <> new_holder_user_id)),
    CONSTRAINT fund_holder_handovers_check1 CHECK (((snapshot_finance_version IS NULL) = (snapshot IS NULL))),
    CONSTRAINT fund_holder_handovers_check2 CHECK ((((status)::text <> ALL ((ARRAY['ACCEPTED'::character varying, 'COMPLETED'::character varying])::text[])) OR ((snapshot IS NOT NULL) AND (accepted_at IS NOT NULL)))),
    CONSTRAINT fund_holder_handovers_check3 CHECK ((((status)::text <> 'COMPLETED'::text) OR ((old_holder_confirmed_at IS NOT NULL) AND (new_holder_confirmed_at IS NOT NULL) AND (completed_at IS NOT NULL)))),
    CONSTRAINT fund_holder_handovers_check4 CHECK ((((status)::text <> 'CANCELLED'::text) OR ((cancelled_at IS NOT NULL) AND (cancellation_reason IS NOT NULL)))),
    CONSTRAINT fund_holder_handovers_snapshot_finance_version_check CHECK (((snapshot_finance_version IS NULL) OR (snapshot_finance_version > 0))),
    CONSTRAINT fund_holder_handovers_status_check CHECK (((status)::text = ANY ((ARRAY['NOMINATED'::character varying, 'ACCEPTED'::character varying, 'COMPLETED'::character varying, 'CANCELLED'::character varying])::text[]))),
    CONSTRAINT fund_holder_handovers_version_check CHECK ((version > 0))
);

CREATE TABLE public.fund_refunds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    fund_id uuid NOT NULL,
    member_user_id uuid NOT NULL,
    amount bigint NOT NULL,
    status character varying(24) DEFAULT 'PENDING'::character varying NOT NULL,
    reason text NOT NULL,
    requested_by_user_id uuid NOT NULL,
    holder_reported_at timestamp with time zone,
    confirmed_by_user_id uuid,
    confirmed_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    nonreceipt_confirmed_at timestamp with time zone,
    reversal_consented_at timestamp with time zone,
    reversal_requested_at timestamp with time zone,
    reversal_reason text,
    cancelled_reason text,
    holder_reported_by_user_id uuid,
    verifier_user_id uuid,
    verifier_assigned_by_user_id uuid,
    verifier_holder_user_id uuid,
    verifier_assigned_at timestamp with time zone,
    confirmation_mode text,
    independent_verification boolean,
    CONSTRAINT ck_fund_refunds_1 CHECK ((version > 0)),
    CONSTRAINT ck_fund_refunds_2 CHECK (((status)::text = ANY ((ARRAY['PENDING'::character varying, 'HOLDER_REPORTED'::character varying, 'CONFIRMED'::character varying, 'CANCELLED'::character varying, 'REVERSED'::character varying])::text[]))),
    CONSTRAINT ck_fund_refunds_3 CHECK ((amount > 0)),
    CONSTRAINT fund_refunds_confirmation_verification CHECK ((((confirmation_mode IS NULL) AND (independent_verification IS NULL)) OR ((confirmation_mode IS NOT NULL) AND (independent_verification IS NOT NULL) AND (confirmation_mode = ANY (ARRAY['RECIPIENT'::text, 'OWNER'::text, 'ASSIGNED_MEMBER'::text])) AND (independent_verification = true) AND (confirmed_by_user_id IS NOT NULL) AND (confirmed_at IS NOT NULL)) OR ((confirmation_mode IS NOT NULL) AND (independent_verification IS NOT NULL) AND (confirmation_mode = 'SELF_UNVERIFIED'::text) AND (independent_verification = false) AND (confirmed_by_user_id IS NOT NULL) AND (confirmed_at IS NOT NULL)))),
    CONSTRAINT fund_refunds_reporter_requires_report CHECK (((holder_reported_by_user_id IS NULL) OR (holder_reported_at IS NOT NULL))),
    CONSTRAINT fund_refunds_verifier_assignment_complete CHECK ((((verifier_user_id IS NULL) AND (verifier_assigned_by_user_id IS NULL) AND (verifier_holder_user_id IS NULL) AND (verifier_assigned_at IS NULL)) OR ((verifier_user_id IS NOT NULL) AND (verifier_assigned_by_user_id IS NOT NULL) AND (verifier_holder_user_id IS NOT NULL) AND (verifier_assigned_at IS NOT NULL) AND (verifier_user_id <> verifier_holder_user_id))))
);

COMMENT ON COLUMN public.fund_refunds.member_user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.fund_refunds.requested_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.fund_refunds.confirmed_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.fund_transactions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    fund_id uuid NOT NULL,
    sequence bigint NOT NULL,
    direction character(3) NOT NULL,
    transaction_type character varying(20) NOT NULL,
    amount bigint NOT NULL,
    balance_after bigint NOT NULL,
    contribution_id uuid,
    expense_id uuid,
    refund_id uuid,
    reversal_of_id uuid,
    actor_user_id uuid,
    reason text,
    business_key character varying(180) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_fund_transactions_1 CHECK ((amount > 0)),
    CONSTRAINT ck_fund_transactions_2 CHECK ((sequence > 0)),
    CONSTRAINT ck_fund_transactions_3 CHECK ((balance_after >= 0)),
    CONSTRAINT ck_fund_transactions_4 CHECK ((direction = ANY (ARRAY['IN'::bpchar, 'OUT'::bpchar]))),
    CONSTRAINT ck_fund_transactions_5 CHECK (((transaction_type)::text = ANY ((ARRAY['CONTRIBUTION'::character varying, 'EXPENSE'::character varying, 'REFUND'::character varying, 'REVERSAL'::character varying])::text[]))),
    CONSTRAINT ck_fund_transactions_6 CHECK (((((transaction_type)::text = 'CONTRIBUTION'::text) AND (direction = 'IN'::bpchar) AND (contribution_id IS NOT NULL) AND (expense_id IS NULL) AND (refund_id IS NULL) AND (reversal_of_id IS NULL)) OR (((transaction_type)::text = 'EXPENSE'::text) AND (direction = 'OUT'::bpchar) AND (expense_id IS NOT NULL) AND (contribution_id IS NULL) AND (refund_id IS NULL) AND (reversal_of_id IS NULL)) OR (((transaction_type)::text = 'REFUND'::text) AND (direction = 'OUT'::bpchar) AND (refund_id IS NOT NULL) AND (contribution_id IS NULL) AND (expense_id IS NULL) AND (reversal_of_id IS NULL)) OR (((transaction_type)::text = 'REVERSAL'::text) AND (reversal_of_id IS NOT NULL) AND (contribution_id IS NULL) AND (expense_id IS NULL) AND (refund_id IS NULL) AND (reason IS NOT NULL))))
);

COMMENT ON COLUMN public.fund_transactions.actor_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.funds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    holder_user_id uuid NOT NULL,
    currency character(3) DEFAULT 'VND'::bpchar NOT NULL,
    budget_amount bigint,
    current_balance bigint DEFAULT 0 NOT NULL,
    status character varying(16) DEFAULT 'OPEN'::character varying NOT NULL,
    finance_version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_at timestamp with time zone,
    CONSTRAINT ck_funds_1 CHECK ((finance_version > 0)),
    CONSTRAINT ck_funds_2 CHECK ((currency = 'VND'::bpchar)),
    CONSTRAINT ck_funds_3 CHECK (((status)::text = ANY ((ARRAY['OPEN'::character varying, 'CLOSING'::character varying, 'CLOSED'::character varying])::text[]))),
    CONSTRAINT ck_funds_4 CHECK ((current_balance >= 0)),
    CONSTRAINT ck_funds_5 CHECK ((budget_amount >= 0))
);

COMMENT ON COLUMN public.funds.trip_id IS 'Logical reference to Trip.trips; no cross-service FK';

COMMENT ON COLUMN public.funds.holder_user_id IS 'Logical reference to Identity.users; no cross-service FK';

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

CREATE TABLE public.payment_attempts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    contribution_id uuid NOT NULL,
    provider character varying(30) NOT NULL,
    environment character varying(16) NOT NULL,
    amount bigint NOT NULL,
    currency character(3) DEFAULT 'VND'::bpchar NOT NULL,
    client_request_id character varying(100) NOT NULL,
    provider_transaction_id character varying(150),
    status character varying(20) DEFAULT 'CREATED'::character varying NOT NULL,
    provider_payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    merchant_id character varying(100) NOT NULL,
    provider_order_id character varying(100) NOT NULL,
    destination_snapshot jsonb NOT NULL,
    needs_reconciliation boolean DEFAULT false NOT NULL,
    expires_at timestamp with time zone,
    reconciled_at timestamp with time zone,
    error_code character varying(60),
    CONSTRAINT ck_payment_attempts_1 CHECK ((currency = 'VND'::bpchar)),
    CONSTRAINT ck_payment_attempts_2 CHECK (((status)::text = ANY ((ARRAY['CREATED'::character varying, 'PENDING'::character varying, 'SUCCEEDED'::character varying, 'FAILED'::character varying, 'EXPIRED'::character varying])::text[]))),
    CONSTRAINT ck_payment_attempts_3 CHECK (((provider)::text = ANY ((ARRAY['MOMO_SANDBOX'::character varying, 'VIETQR'::character varying, 'PAYOS'::character varying])::text[]))),
    CONSTRAINT ck_payment_attempts_4 CHECK (((environment)::text = ANY ((ARRAY['SANDBOX'::character varying, 'TEST'::character varying, 'LIVE'::character varying])::text[]))),
    CONSTRAINT ck_payment_attempts_5 CHECK ((amount > 0))
);

CREATE TABLE public.payment_destinations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    fund_id uuid NOT NULL,
    destination_type character varying(20) NOT NULL,
    bank_code character varying(30),
    account_number character varying(80),
    account_name character varying(150),
    momo_phone character varying(30),
    is_default boolean DEFAULT false NOT NULL,
    active boolean DEFAULT true NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    confirmed_by_holder_at timestamp with time zone,
    CONSTRAINT ck_payment_destinations_1 CHECK ((version > 0)),
    CONSTRAINT ck_payment_destinations_2 CHECK (((destination_type)::text = ANY ((ARRAY['VIETQR'::character varying, 'MOMO_SANDBOX'::character varying])::text[]))),
    CONSTRAINT ck_payment_destinations_3 CHECK (((((destination_type)::text = 'VIETQR'::text) AND (bank_code IS NOT NULL) AND (account_number IS NOT NULL) AND (account_name IS NOT NULL)) OR (((destination_type)::text = 'MOMO_SANDBOX'::text) AND (momo_phone IS NOT NULL))))
);

CREATE TABLE public.payment_provider_configs (
    provider character varying(30) NOT NULL,
    environment character varying(16) NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_by_user_id uuid,
    version integer DEFAULT 1 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_payment_provider_configs_1 CHECK ((version > 0))
);

COMMENT ON COLUMN public.payment_provider_configs.updated_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.payment_webhook_receipts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider character varying(30) NOT NULL,
    environment character varying(16) NOT NULL,
    dedupe_key character varying(180) NOT NULL,
    payment_attempt_id uuid,
    signature_valid boolean NOT NULL,
    received_amount bigint,
    payload jsonb NOT NULL,
    processing_status character varying(20) NOT NULL,
    review_reason text,
    reviewed_by_user_id uuid,
    reviewed_at timestamp with time zone,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    processed_at timestamp with time zone,
    CONSTRAINT ck_payment_webhook_receipts_1 CHECK (((processing_status)::text = ANY ((ARRAY['RECEIVED'::character varying, 'PROCESSED'::character varying, 'IGNORED'::character varying, 'NEEDS_REVIEW'::character varying])::text[])))
);

COMMENT ON COLUMN public.payment_webhook_receipts.reviewed_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.schema_migrations (
    version character varying(30) NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL,
    sha256 text DEFAULT current_setting('wolfari.migration_sha256'::text) NOT NULL,
    checksum_source text DEFAULT 'executed'::text NOT NULL,
    CONSTRAINT ck_migration_sha256 CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT ck_migration_source CHECK ((checksum_source = ANY (ARRAY['baseline'::text, 'executed'::text])))
);

ALTER TABLE ONLY public.bank_transfer_receipts
    ADD CONSTRAINT bank_transfer_receipts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.finance_files
    ADD CONSTRAINT finance_files_pkey PRIMARY KEY (object_key);

ALTER TABLE ONLY public.fund_holder_handovers
    ADD CONSTRAINT fund_holder_handovers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.closure_confirmations
    ADD CONSTRAINT pk_closure_confirmations PRIMARY KEY (closure_id, user_id);

ALTER TABLE ONLY public.command_receipts
    ADD CONSTRAINT pk_command_receipts PRIMARY KEY (id);

ALTER TABLE ONLY public.contribution_requests
    ADD CONSTRAINT pk_contribution_requests PRIMARY KEY (id);

ALTER TABLE ONLY public.contributions
    ADD CONSTRAINT pk_contributions PRIMARY KEY (id);

ALTER TABLE ONLY public.finance_audit_logs
    ADD CONSTRAINT pk_finance_audit_logs PRIMARY KEY (id);

ALTER TABLE ONLY public.finance_closures
    ADD CONSTRAINT pk_finance_closures PRIMARY KEY (id);

ALTER TABLE ONLY public.financial_notes
    ADD CONSTRAINT pk_financial_notes PRIMARY KEY (id);

ALTER TABLE ONLY public.fund_expenses
    ADD CONSTRAINT pk_fund_expenses PRIMARY KEY (id);

ALTER TABLE ONLY public.fund_refunds
    ADD CONSTRAINT pk_fund_refunds PRIMARY KEY (id);

ALTER TABLE ONLY public.fund_transactions
    ADD CONSTRAINT pk_fund_transactions PRIMARY KEY (id);

ALTER TABLE ONLY public.funds
    ADD CONSTRAINT pk_funds PRIMARY KEY (id);

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT pk_outbox_events PRIMARY KEY (event_id);

ALTER TABLE ONLY public.payment_attempts
    ADD CONSTRAINT pk_payment_attempts PRIMARY KEY (id);

ALTER TABLE ONLY public.payment_destinations
    ADD CONSTRAINT pk_payment_destinations PRIMARY KEY (id);

ALTER TABLE ONLY public.payment_provider_configs
    ADD CONSTRAINT pk_payment_provider_configs PRIMARY KEY (provider, environment);

ALTER TABLE ONLY public.payment_webhook_receipts
    ADD CONSTRAINT pk_payment_webhook_receipts PRIMARY KEY (id);

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);

ALTER TABLE ONLY public.bank_transfer_receipts
    ADD CONSTRAINT uq_bank_transfer_receipts_1 UNIQUE (provider, provider_transaction_id);

ALTER TABLE ONLY public.command_receipts
    ADD CONSTRAINT uq_command_receipts_1 UNIQUE (operation_id);

ALTER TABLE ONLY public.contribution_requests
    ADD CONSTRAINT uq_contribution_requests_1 UNIQUE (id, fund_id);

ALTER TABLE ONLY public.contributions
    ADD CONSTRAINT uq_contributions_1 UNIQUE (id, fund_id);

ALTER TABLE ONLY public.contributions
    ADD CONSTRAINT uq_contributions_3 UNIQUE (id, request_id, member_user_id);

ALTER TABLE ONLY public.contributions
    ADD CONSTRAINT uq_contributions_4 UNIQUE (replaces_contribution_id);

ALTER TABLE ONLY public.fund_expenses
    ADD CONSTRAINT uq_fund_expenses_1 UNIQUE (id, fund_id);

ALTER TABLE ONLY public.fund_refunds
    ADD CONSTRAINT uq_fund_refunds_1 UNIQUE (id, fund_id);

ALTER TABLE ONLY public.fund_transactions
    ADD CONSTRAINT uq_fund_transactions_1 UNIQUE (business_key);

ALTER TABLE ONLY public.fund_transactions
    ADD CONSTRAINT uq_fund_transactions_2 UNIQUE (id, fund_id);

ALTER TABLE ONLY public.fund_transactions
    ADD CONSTRAINT uq_fund_transactions_3 UNIQUE (fund_id, sequence);

ALTER TABLE ONLY public.funds
    ADD CONSTRAINT uq_funds_1 UNIQUE (trip_id);

ALTER TABLE ONLY public.payment_attempts
    ADD CONSTRAINT uq_payment_attempts_1 UNIQUE (provider, environment, client_request_id);

ALTER TABLE ONLY public.payment_attempts
    ADD CONSTRAINT uq_payment_attempts_2 UNIQUE (provider, environment, provider_order_id);

ALTER TABLE ONLY public.payment_webhook_receipts
    ADD CONSTRAINT uq_payment_webhook_receipts_1 UNIQUE (provider, environment, dedupe_key);

CREATE INDEX bank_transfer_receipts_fund_idx ON public.bank_transfer_receipts USING btree (fund_id, received_at DESC, id DESC);

CREATE INDEX bank_transfer_receipts_review_idx ON public.bank_transfer_receipts USING btree (fund_id) WHERE ((processing_status)::text = 'NEEDS_REVIEW'::text);

CREATE INDEX finance_audit_history_idx ON public.finance_audit_logs USING btree (fund_id, occurred_at DESC, id DESC);

CREATE INDEX finance_files_cleanup_idx ON public.finance_files USING btree (cleanup_after, object_key) WHERE (bound_at IS NULL);

CREATE INDEX fund_holder_handovers_history_idx ON public.fund_holder_handovers USING btree (fund_id, created_at DESC, id DESC);

CREATE UNIQUE INDEX fund_holder_handovers_one_active_idx ON public.fund_holder_handovers USING btree (fund_id) WHERE ((status)::text = ANY ((ARRAY['NOMINATED'::character varying, 'ACCEPTED'::character varying])::text[]));

CREATE INDEX ix_outbox_events_1 ON public.outbox_events USING btree (next_attempt_at) WHERE ((status)::text = 'PENDING'::text);

CREATE INDEX ix_payment_attempts_1 ON public.payment_attempts USING btree (status, updated_at);

CREATE INDEX ix_payment_webhook_receipts_1 ON public.payment_webhook_receipts USING btree (processing_status, received_at);

CREATE UNIQUE INDEX uq_command_receipts_2 ON public.command_receipts USING btree (actor_user_id, command_scope, idempotency_key) WHERE (actor_user_id IS NOT NULL);

CREATE UNIQUE INDEX uq_command_receipts_3 ON public.command_receipts USING btree (system_actor, command_scope, idempotency_key) WHERE (system_actor IS NOT NULL);

CREATE UNIQUE INDEX uq_contributions_2 ON public.contributions USING btree (request_id, member_user_id) WHERE ((status)::text <> 'CANCELLED'::text);

CREATE UNIQUE INDEX uq_finance_closures_1 ON public.finance_closures USING btree (fund_id) WHERE ((status)::text = 'PENDING_CONFIRMATIONS'::text);

CREATE UNIQUE INDEX uq_finance_closures_2 ON public.finance_closures USING btree (fund_id) WHERE ((status)::text = 'COMPLETED'::text);

CREATE UNIQUE INDEX uq_fund_transactions_4 ON public.fund_transactions USING btree (contribution_id) WHERE (contribution_id IS NOT NULL);

CREATE UNIQUE INDEX uq_fund_transactions_5 ON public.fund_transactions USING btree (expense_id) WHERE (expense_id IS NOT NULL);

CREATE UNIQUE INDEX uq_fund_transactions_6 ON public.fund_transactions USING btree (refund_id) WHERE (refund_id IS NOT NULL);

CREATE UNIQUE INDEX uq_fund_transactions_7 ON public.fund_transactions USING btree (reversal_of_id) WHERE (reversal_of_id IS NOT NULL);

CREATE UNIQUE INDEX uq_payment_attempts_3 ON public.payment_attempts USING btree (provider, environment, provider_transaction_id) WHERE (provider_transaction_id IS NOT NULL);

CREATE UNIQUE INDEX uq_payment_attempts_4 ON public.payment_attempts USING btree (contribution_id) WHERE (((status)::text = ANY ((ARRAY['CREATED'::character varying, 'PENDING'::character varying])::text[])) OR needs_reconciliation);

CREATE UNIQUE INDEX uq_payment_destinations_1 ON public.payment_destinations USING btree (fund_id, destination_type) WHERE (is_default AND active);

CREATE TRIGGER finance_file_history BEFORE DELETE OR UPDATE ON public.finance_files FOR EACH ROW EXECUTE FUNCTION public.protect_finance_file();

CREATE TRIGGER trg_ledger_append_only BEFORE DELETE OR UPDATE ON public.fund_transactions FOR EACH ROW EXECUTE FUNCTION public.reject_ledger_mutation();

ALTER TABLE ONLY public.bank_transfer_receipts
    ADD CONSTRAINT bank_transfer_receipts_fund_id_fkey FOREIGN KEY (fund_id) REFERENCES public.funds(id);

ALTER TABLE ONLY public.finance_files
    ADD CONSTRAINT finance_files_contribution_id_fund_id_fkey FOREIGN KEY (contribution_id, fund_id) REFERENCES public.contributions(id, fund_id);

ALTER TABLE ONLY public.finance_files
    ADD CONSTRAINT finance_files_expense_id_fund_id_fkey FOREIGN KEY (expense_id, fund_id) REFERENCES public.fund_expenses(id, fund_id);

ALTER TABLE ONLY public.finance_files
    ADD CONSTRAINT finance_files_fund_id_fkey FOREIGN KEY (fund_id) REFERENCES public.funds(id);

ALTER TABLE ONLY public.bank_transfer_receipts
    ADD CONSTRAINT fk_bank_transfer_receipts_2 FOREIGN KEY (contribution_id, fund_id) REFERENCES public.contributions(id, fund_id);

ALTER TABLE ONLY public.closure_confirmations
    ADD CONSTRAINT fk_closure_confirmations_1 FOREIGN KEY (closure_id) REFERENCES public.finance_closures(id);

ALTER TABLE ONLY public.contribution_requests
    ADD CONSTRAINT fk_contribution_requests_1 FOREIGN KEY (fund_id) REFERENCES public.funds(id);

ALTER TABLE ONLY public.contributions
    ADD CONSTRAINT fk_contributions_1 FOREIGN KEY (fund_id) REFERENCES public.funds(id);

ALTER TABLE ONLY public.contributions
    ADD CONSTRAINT fk_contributions_2 FOREIGN KEY (request_id, fund_id) REFERENCES public.contribution_requests(id, fund_id);

ALTER TABLE ONLY public.contributions
    ADD CONSTRAINT fk_contributions_3 FOREIGN KEY (replaces_contribution_id, request_id, member_user_id) REFERENCES public.contributions(id, request_id, member_user_id);

ALTER TABLE ONLY public.finance_audit_logs
    ADD CONSTRAINT fk_finance_audit_logs_1 FOREIGN KEY (fund_id) REFERENCES public.funds(id);

ALTER TABLE ONLY public.finance_closures
    ADD CONSTRAINT fk_finance_closures_1 FOREIGN KEY (fund_id) REFERENCES public.funds(id);

ALTER TABLE ONLY public.financial_notes
    ADD CONSTRAINT fk_financial_notes_1 FOREIGN KEY (fund_id) REFERENCES public.funds(id);

ALTER TABLE ONLY public.fund_expenses
    ADD CONSTRAINT fk_fund_expenses_1 FOREIGN KEY (fund_id) REFERENCES public.funds(id);

ALTER TABLE ONLY public.fund_refunds
    ADD CONSTRAINT fk_fund_refunds_1 FOREIGN KEY (fund_id) REFERENCES public.funds(id);

ALTER TABLE ONLY public.fund_transactions
    ADD CONSTRAINT fk_fund_transactions_1 FOREIGN KEY (fund_id) REFERENCES public.funds(id);

ALTER TABLE ONLY public.fund_transactions
    ADD CONSTRAINT fk_fund_transactions_2 FOREIGN KEY (contribution_id, fund_id) REFERENCES public.contributions(id, fund_id);

ALTER TABLE ONLY public.fund_transactions
    ADD CONSTRAINT fk_fund_transactions_3 FOREIGN KEY (expense_id, fund_id) REFERENCES public.fund_expenses(id, fund_id);

ALTER TABLE ONLY public.fund_transactions
    ADD CONSTRAINT fk_fund_transactions_4 FOREIGN KEY (refund_id, fund_id) REFERENCES public.fund_refunds(id, fund_id);

ALTER TABLE ONLY public.fund_transactions
    ADD CONSTRAINT fk_fund_transactions_5 FOREIGN KEY (reversal_of_id, fund_id) REFERENCES public.fund_transactions(id, fund_id);

ALTER TABLE ONLY public.payment_attempts
    ADD CONSTRAINT fk_payment_attempts_1 FOREIGN KEY (contribution_id) REFERENCES public.contributions(id);

ALTER TABLE ONLY public.payment_destinations
    ADD CONSTRAINT fk_payment_destinations_1 FOREIGN KEY (fund_id) REFERENCES public.funds(id);

ALTER TABLE ONLY public.payment_webhook_receipts
    ADD CONSTRAINT fk_payment_webhook_receipts_1 FOREIGN KEY (payment_attempt_id) REFERENCES public.payment_attempts(id);

ALTER TABLE ONLY public.fund_holder_handovers
    ADD CONSTRAINT fund_holder_handovers_fund_id_fkey FOREIGN KEY (fund_id) REFERENCES public.funds(id);

INSERT INTO public.schema_migrations(version) VALUES ('V001');
COMMIT;
