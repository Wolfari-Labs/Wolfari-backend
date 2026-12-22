# Mobile lifecycle, personal reminders and Plan PDF

Implementation and external setup are described in the sibling mobile `docs/mobile-completion.md`.

- New public routes are documented by `docs/api/mobile-completion.openapi.json`.
- Trip-only ownership/archive/delete mutations keep the Trip row lock through a Finance state-only read. No new Finance command can begin until the mutation finishes. Archive/delete require absent or CLOSED Fund. Transfer preserves Holder, checks ACTIVE target identity and blocks closing/handover or outstanding operations.
- Historical initiator receipts are readable after transfer/delete; all writes keep the same operation key on recovery.
- `GetAutomationContext` is implemented for current ACTIVITY/PACKING sources, authorized for Automation only.
- Automation V007 adds personal reminder context and indexes. Apply with `pnpm db:migrate`; original baseline files are unchanged.
- Set `REMINDER_WORKER_ENABLED=true` for the personal scheduler. Set `PUSH_DELIVERY_ENABLED=true` with server-only `EXPO_PUSH_ACCESS_TOKEN` after native Firebase/APNs credentials and Expo enhanced push security are configured. Both flags default false. Reminder list/create return `meta.delivery_enabled` so clients can say when nothing will be sent.
- A reminder is still sent up to 15 minutes after its item's time (`REMINDER_GRACE_MS`: one full retry cycle plus a restart) if the source and access are unchanged; the push for it follows the same rule. Later it is cancelled as `TOO_LATE`. The view maps stored `last_error` codes to `cancel_reason`: `USER_CANCELLED`, `SOURCE_CHANGED`, `SOURCE_UNAVAILABLE`, `TOO_LATE`.
- New workers use PostgreSQL leases; RabbitMQ remains required by the existing source consumers/outbox, not by direct personal reminder delivery.
- The push worker sends generic lock-screen text, rechecks account/Trip/device/preferences, tracks tickets and receipts, retries bounded temporary failures, and deactivates DeviceNotRegistered tokens. At-least-once provider submission may duplicate a push after an ambiguous network failure; inbox creation is deduplicated.
- PDF is on-demand PLAN-only. It uses a repeatable-read snapshot and embedded OFL Nunito font, limits records/bytes/concurrency, rechecks current membership after rendering and returns private/no-store bytes. It does not activate the future asynchronous Export Worker or Finance export. Each packing item names who carries it, using Identity display names only: unassigned items say so, departed members are marked, and an Identity outage prints "assigned, name unavailable" instead of failing the export.
- Existing private expense receipt API is reused by mobile for image/PDF viewing and sharing. MinIO remains private; no bearer token is placed in a file URL.

Run `pnpm mobile:completion:test` for isolated Gateway/Identity/Trip/Finance/Automation/PostgreSQL coverage, including real reminder timers, lifecycle rollback and private PDF. Expo HTTP is fixture-only in that test; do not call it proof of device push delivery. Backend CI runs this suite and uploads the test Plan PDF. Run lint, full tests and contracts checks before merging.
