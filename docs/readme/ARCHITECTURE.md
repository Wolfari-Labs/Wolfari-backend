# How the backend works

[System diagram](assets/architecture.png) · [Contribution flow](assets/contribution-flow.gif) · [Static flow](assets/contribution-flow.png) · [Back to the README](../../README.md)

The diagram shows how the Gateway reaches five services. Each row pairs a service with the PostgreSQL database it owns. Solid arrows represent synchronous calls or local writes. Dashed arrows trace one event through RabbitMQ. The overview omits other service-to-service calls, file storage and external providers.

## Why a contribution request leaves the balance unchanged

The trip owner specifies how much each member owes. Finance records those obligations, and Automation handles the notifications. Confirming that the fund received money is a separate action.

1. **Accept the request.** For an active trip with an open fund, the owner sends `POST /api/v1/funds/{fund_id}/contribution-requests`. The [Gateway](../../apps/api-gateway/src/finance-proxy.ts) checks the session, `Idempotency-Key` and request body, then calls [CreateContributionRequest](../../apps/finance-service/src/finance.grpc.ts) over gRPC.
2. **Record the contributions.** Finance checks [permissions and the fund version](../../apps/finance-service/src/domain/contribution-request-creation.ts). In [one transaction](../../apps/finance-service/src/repositories/contribution-command.repository.ts), it saves the request and `PENDING` contributions and writes a `ContributionRequested` event to the outbox. The balance and ledger stay unchanged.
3. **Publish the event.** After the transaction commits, the [outbox service](../../apps/finance-service/src/outbox/finance-outbox.service.ts) passes the event to its [publisher](../../apps/finance-service/src/outbox/finance-outbox.publisher.ts). RabbitMQ delivers it to the [Automation consumer](../../apps/automation-service/src/finance-notification/finance-notification.consumer.ts). This path requires both `FINANCE_OUTBOX_ENABLED` and `AUTOMATION_FINANCE_NOTIFICATION_ENABLED`.
4. **Check recipients.** [Automation](../../apps/automation-service/src/finance-notification/finance-notification.service.ts) skips events it has already processed, reads the current recipient list from Finance, checks accounts with Identity in batches and reads Finance again. If the two reads disagree, the consumer retries according to its retry policy.
5. **Save the notices.** [Automation](../../apps/automation-service/src/finance-notification/finance-notification.repository.ts) records the processing result and creates in-app notifications for eligible recipients in one transaction. The consumer acknowledges the message after processing succeeds. Members can read their inbox via [GET /api/v1/me/notifications](../../apps/api-gateway/src/notification-proxy.ts).

The animation illustrates a successful delivery to an eligible member. Its timing is illustrative. It gives no evidence of production latency, deployment status or push delivery. See the [REST contract](../api/finance-contributions.openapi.json), [outbox design](../architecture/finance-outbox.md) and [inbox rules](../architecture/finance-notification-inbox.md).

## Evidence for the diagrams and README

The source review used commit `d2013fe`. Only the unit tests and rendering checks described below ran during this review.

| Topic | Evidence | Scope |
| --- | --- | --- |
| Seven apps and five service databases | [App configuration](../../scripts/config.mjs), [data ownership](../architecture/repository-bootstrap.md) | Source review, shown in the diagram |
| REST and internal calls | [Identity over HTTP and gRPC](../../apps/api-gateway/src/identity-proxy.ts), [Trip](../../apps/api-gateway/src/trip-client.ts), [Travel](../../apps/api-gateway/src/travel-proxy.ts), [Finance](../../apps/api-gateway/src/finance-client.ts), [Automation](../../apps/api-gateway/src/notification-proxy.ts) | Protocols verified in source |
| Plan PDFs | [Trip PDF service](../../apps/trip-workspace-service/src/plan-pdf.service.ts), [Export Worker module](../../apps/export-worker/src/app.module.ts) | Trip generates PDFs. Export Worker is a scaffold. |
| Route suggestions | [API](../api/travel-dss.openapi.json), [Travel](../../apps/travel-intelligence-service/src/dss/dss.service.ts), [day planner](../../packages/dss-core/src/solve-day.ts), [Trip validation and apply](../../apps/trip-workspace-service/src/planning/dss-route.service.ts) | Source review of preview and apply as separate operations |
| Files, fares and payments | [MinIO](../../apps/finance-service/src/receipts/receipt-storage.ts), [fare monitoring](../../apps/automation-service/src/price-watch/price-watch-worker.service.ts), [payOS](../../apps/finance-service/src/providers/payos.provider.ts) | Source review only. Providers require configuration. |
| Contribution notifications | Five steps above and four unit suites below | Illustration backed by source and local unit tests |
| Development and operations | [Scripts](../../package.json), [local CLI](../../scripts/cli.mjs), [operations CLI](../../scripts/wolfari-ops.mjs), [paired releases](../../deployment/PAIRED_RELEASE.md) | Commands reviewed in source. No infrastructure started. |
| Production status, latency and delivery rates | No live measurements | Excluded from the README |

## Rebuild and verify

Run from the repository root in an isolated Python environment. The reference build used Python 3.13, Pillow 12.3.0, Playwright 1.62.0 and its matching Chromium. For a fresh environment, run `python -m pip install Pillow==12.3.0 playwright==1.62.0` followed by `python -m playwright install chromium`.

```sh
python docs/readme/scripts/architecture.py
```

The [generator](scripts/architecture.py) draws the diagrams offline in Chromium, exports two PNGs at twice the drawing resolution and encodes the GIF with a shared palette. By default it replaces only the three images linked above. Use `--out` for a different output directory. Edit `services` to change service or database names. When the flow changes, update `titles`, `nodes`, `edges` and the corresponding explanation together.

The reference font is [Be Vietnam Pro](https://github.com/bettergui/BeVietnamPro) by The Be Vietnam Pro Project Authors, licensed under SIL OFL 1.1. The generator reads Latin and Vietnamese WOFF2 subsets at weights 500 and 700 from `@fontsource/be-vietnam-pro` 5.3.0 in the adjacent Web checkout. Alternatively, point `--font-dir` at the package’s `files` directory. If the directory is missing, the generator falls back to a system sans-serif font. Text widths may change. The output images contain no font files.

The local rendering check decoded all 80 frames over 12 seconds, inspected both PNGs and observed a complete GIF loop in an `img` element in Chromium. On a narrow screen, open the full-size images to read database and event names. After rebuilding, check all five steps, arrow directions, label spacing and the transition back to step one.

All 115 unit tests in the four files below passed locally with Vitest 5.0.4. These suites use fixtures and test doubles. They do not exercise a live PostgreSQL database, RabbitMQ broker or integrated API.

```sh
corepack pnpm exec vitest run --project unit --no-cache apps/finance-service/src/domain/contribution-request-creation.test.ts apps/finance-service/src/outbox/finance-outbox.service.test.ts apps/automation-service/src/finance-notification/finance-notification.service.test.ts apps/automation-service/src/finance-notification/finance-notification.consumer.test.ts
```
