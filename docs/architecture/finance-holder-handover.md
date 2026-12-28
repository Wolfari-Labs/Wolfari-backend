# Fund Holder handover — SRS v1.2 integration

This additive workflow implements FR-FIN-06 from the supplied SRS v1.2 following the user's authorization to resolve the Finance integration gaps. It changes the older SRS v2.3/QD09 convention that held one Holder fixed until closure. The new endpoints are not an assertion that all Finance requirements or all client screens are accepted.

## Workflow and HTTP contract

- `GET /api/v1/funds/{fundId}/holder-handovers` reads the latest 100 workflows; `GET /api/v1/holder-handovers/{id}` reads a specific workflow. Current readable membership is required.
- `POST /api/v1/funds/{fundId}/holder-handovers` lets the current Owner nominate a different active member, including the Owner. Body: `new_holder_user_id`, `expected_finance_version`.
- `POST /api/v1/holder-handovers/{id}/accept` lets only the nominated successor accept. Body: `expected_version`, `expected_finance_version`.
- `POST /api/v1/holder-handovers/{id}/refresh-snapshot` captures a fresh snapshot and clears both confirmations. Owner or either party may request this while ACCEPTED.
- `POST /api/v1/holder-handovers/{id}/confirm` records one party's confirmation. Body adds `expected_snapshot_finance_version`. Both confirmations must refer to the same currently valid snapshot.
- `POST /api/v1/holder-handovers/{id}/cancel` lets Owner or either party cancel, only while nobody has confirmed. Body adds a nonblank `reason` (up to 1024 characters). The reason is shown in the Fund history.
- `POST /api/v1/holder-handovers/{id}/dispute` lets the old or new Holder withdraw a wrong confirmation. Same body as cancel. It clears both confirmations and stays ACCEPTED; Holder, ledger, balance and Finance version do not change.

Once a party has confirmed, the cash may already have moved, so nobody can cancel: `STATE_CONFLICT`, reason `HANDOVER_CONFIRMED`. The view reports this as `confirmation_outstanding`. It stays true when the snapshot goes stale or is refreshed; only a dispute lifts it. It is read from `finance_audit_logs` (latest confirm against latest dispute of this handover, ordered by its own version), because a refresh clears the confirmation timestamps.

Writes require the existing idempotency key and Trip finance guard. A pending operation returns HTTP202 for polling/replay. Mutation responses include the workflow ID, old/new Holder IDs, status, workflow version, current Finance version, snapshot version/data, staleness and confirmation timestamps. Status transitions: NOMINATED → ACCEPTED → COMPLETED; NOMINATED/ACCEPTED → CANCELLED. One partial unique index guarantees at most one active workflow per Fund.

## Snapshot, concurrency and recovery

The Finance row lock serializes capture, confirmation and money writers. Snapshot includes balance, reserved refunds, available balance, last ledger sequence, pending contribution/refund/expense/payment/exception IDs and active destination IDs. The snapshot also states what to count by hand: `cash_to_hand_over` (balance minus refunds the Holder reported as paid and nobody denied), `reported_refund_amount`, and `reported_contribution_amount` (reported transfers, never part of the cash; they are settled separately). A handover accepted before these fields existed becomes stale once and needs a refresh. A SHA-256 fingerprint also covers the status/version/update data of contributions, refunds, expenses and destinations, the status, amount, reconciliation flag, error code, provider transaction and phase of provider attempts (not their retry timestamps, which reconciliation rewrites every pass), and attributable webhook receipts. This detects provider state changes even when a Fund version has not advanced. Deleted draft expenses are excluded from the pending list; refunds with a pending reversal request count as pending obligations.

GET reports `snapshot_stale=true` and hides both confirmation timestamps if Finance version or fingerprint differs. Confirm rechecks both under the Fund lock; stale confirmation is rejected with VERSION_CONFLICT. Refresh clears confirmations and captures current values. A new handover version is returned even if the Finance version is unchanged. Workflow metadata actions increment only workflow version; completed transfer increments Finance version once.

The second valid confirmation changes Holder and completes the workflow in one transaction with audit and command receipt. It creates no ledger entry and does not claim that Wolfari transferred real money. All existing payment destinations are deactivated, unconfirmed and made nondefault; historical contribution/payment snapshots remain unchanged for later reconciliation. The new Holder must confirm a valid new receiving configuration before new payment instructions are issued.

Current active status of both parties is rechecked by every non-cancellation mutation using Trip's guarded authority. While ACCEPTED, new expenses and new contribution requests are refused with `HANDOVER_IN_PROGRESS`; NOMINATED blocks neither. Closure and membership/expense restrictions are enforced by the corresponding writers, not by frontend visibility. The old Holder remains responsible through ACCEPTED. Cancellation preserves that Holder. Legitimate incoming money and existing obligations continue through the existing reconciliation flows and invalidate stale snapshot consent. Provider money that reaches a previous Holder's destination after completion is never posted automatically: the attempt is parked with `PREVIOUS_HOLDER_REVIEW_REQUIRED`, a bank webhook receipt becomes `NEEDS_REVIEW` with the same reason; exactly one review receipt is kept per provider fact and reason, the reconciliation worker stops re-querying it, and only the current Holder can settle it with `previous_holder_transfer_confirmed=true`.

The workflow reuses durable Finance command receipts and Trip recovery; retry with the same key/normalized body returns the original acknowledgement without repeating transfer. The former Holder may read their completed acknowledgement if still a current readable member. A changed request with the same key is an idempotency conflict.

## Contributions left open by a handover

Completion never rewrites a contribution. Each one can still be finished:

| Contribution | Who acts | How |
| --- | --- | --- |
| `TRANSFER_REPORTED` to the former Holder | current Holder | Verify that the money was handed over, then `confirm-received` with `previous_holder_transfer_confirmed=true`. Without the flag: `STATE_CONFLICT`, reason `PREVIOUS_HOLDER_CONFIRMATION_REQUIRED`. Or `reject-transfer`. |
| `PENDING` | Owner | `POST /api/v1/contributions/{id}/reissue` once the new Holder has confirmed a default destination. Or `waive`/`cancel`. |

A contribution issued before the latest completed handover is never payable again, even when the same person holds the Fund a second time (A → B → A): its instruction is invalid with `DESTINATION_HOLDER_CHANGED`, no new payment attempt or old payOS link is given out, and the closure checklist points at the Owner. Money that still arrives for an existing attempt follows the unchanged settlement rules.

`GET /api/v1/contributions/{id}/evidence` streams the attached proof of transfer to the contributing member and the current Holder. The former Holder loses access when the handover completes.

Reissue is one transaction: the old row becomes `CANCELLED` with the reason, and a new `PENDING` row in the same request gets the same member and amount, the new Holder's snapshot and a new reference. `replaces_contribution_id` (Finance V010) links them; the old snapshot is not touched. It is refused with a reason while a payment attempt is live, succeeded or unreconciled (`PAYMENT_IN_PROGRESS`), when the request is not open, when no default destination is confirmed (`DEFAULT_DESTINATION_NOT_READY`), or when the contribution already names that same destination (`INSTRUCTION_STILL_VALID`). A VietQR contribution is never moved to the MoMo sandbox.

Contribution reads name the snapshot's Holder (`recipient_holder_user_id`), say whether instructions are valid and why not, whether the acknowledgement is required, and list `available_actions` for the viewer. Account numbers are never part of them.

## Known limitations

- A reissue does not know about money the member already sent on the old reference without reporting it. The Owner should ask first; money that arrives later for the cancelled contribution is kept for review and never posted automatically.
- The member is told once per reissued contribution (`CONTRIBUTION_REISSUED`). The notice carries no account or amount.
- MoMo attempts still CREATED (not yet dispatched) at completion are not expired; if dispatched later they target the old destination and are then parked as described above.
- The snapshot, including pending payment and exception IDs, is readable by every current member through the handover endpoints, while listing payment exceptions themselves stays Owner/Holder only.
- Each unresolved review receipt still blocks closure and must be resolved individually.

## Verification

`corepack pnpm finance:handovers:test` runs isolated PostgreSQL and real HTTP/gRPC services. Its cases cover authority, duplicate active workflow, repeat request, outsider masking, new expense/closure guards, both confirmations, version and provider-state staleness, refresh, atomic transfer, destination resets, unchanged ledger, cancellation and recovery after Finance commit before Trip completion. It also hands over a Fund with two requests and four people, settles every open contribution once and creates a closure. It must be run successfully before claiming integration acceptance. The targeted domain/HTTP unit suite exercises authorization and transition boundaries; these unit checks alone do not prove database atomicity or client integration.

Web/Android/iOS integration and real external money/provider delivery are separate acceptance work. Financial responsibility is acknowledged by the users; Wolfari neither moves money nor independently verifies a bank transfer.
