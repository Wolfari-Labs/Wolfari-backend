-- FINANCE-HANDOVER-REISSUE: a PENDING contribution that still names a former Holder's account is
-- cancelled and issued again in the same request. The old row keeps its snapshot, so money that
-- arrives late is still reconciled against the account the member was told to pay.
BEGIN;
DO $$ BEGIN IF current_database() <> 'finance_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
SET LOCAL search_path = public;

-- One direction is stored; the replacement of an old row is the unique row that points at it.
ALTER TABLE contributions
  ADD COLUMN replaces_contribution_id uuid,
  ADD CONSTRAINT uq_contributions_3 UNIQUE (id, request_id, member_user_id),
  ADD CONSTRAINT uq_contributions_4 UNIQUE (replaces_contribution_id),
  ADD CONSTRAINT ck_contributions_4 CHECK (replaces_contribution_id IS NULL OR replaces_contribution_id <> id),
  -- A replacement stays with the same member in the same request.
  ADD CONSTRAINT fk_contributions_3 FOREIGN KEY (replaces_contribution_id, request_id, member_user_id)
    REFERENCES contributions (id, request_id, member_user_id);

-- A member still has at most one contribution that counts in a request.
ALTER TABLE contributions DROP CONSTRAINT uq_contributions_2;
CREATE UNIQUE INDEX uq_contributions_2 ON contributions (request_id, member_user_id)
  WHERE status <> 'CANCELLED';

-- The member who paid out of pocket; paid_by_user_id stays the Holder who recorded the Fund payout.
ALTER TABLE fund_expenses ADD COLUMN advanced_by_user_id uuid;

COMMENT ON COLUMN contributions.replaces_contribution_id IS 'The CANCELLED contribution this one was issued again for.';
COMMENT ON COLUMN fund_expenses.advanced_by_user_id IS 'Member who advanced the money; informational, creates no ledger entry.';

INSERT INTO schema_migrations(version) VALUES ('V010');
COMMIT;
