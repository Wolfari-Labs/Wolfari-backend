[![Wolfari Backend · a sailboat crossing Hạ Long Bay](docs/readme/assets/hero.gif)](docs/readme/assets/hero.png)

**Wolfari Backend** provides APIs for planning itineraries, managing shared trip funds and notifying group members of changes.

[Quick start](#quick-start) · [API](docs/api) · [Web](https://github.com/Wolfari-Labs/Wolfari-web-new) · [Visit Wolfari](https://wolfari.thepiece.io.vn/) · [Docs](docs/README.md)

[![Backend stack · NestJS, TypeScript, Node.js, PostgreSQL, RabbitMQ and Docker](docs/readme/assets/stack.gif)](docs/readme/assets/stack.png)

[![Web and mobile clients call the Gateway over REST. Five services own separate databases. Finance sends events to Automation through RabbitMQ.](docs/readme/assets/architecture.png)](docs/readme/assets/architecture.png)

[Full-size diagram](docs/readme/assets/architecture.png) · [Static banner](docs/readme/assets/hero.png) · [Architecture notes](docs/readme/ARCHITECTURE.md)

## How the services work together

This monorepo contains **seven NestJS applications**. The Gateway accepts REST requests at `/api/v1`. Each of the five domain services owns a PostgreSQL database and writes only to its own data store.

| Application | Responsibilities |
| --- | --- |
| [API Gateway](apps/api-gateway) | Checks sessions and forwards requests over internal HTTP or gRPC. |
| [Identity](apps/identity-service) | Manages accounts, email verification, sessions and profiles. |
| [Trip Workspace](apps/trip-workspace-service) | Manages trip members, invitations, plan versions and [PDF exports](apps/trip-workspace-service/src/plan-pdf.service.ts). |
| [Travel Intelligence](apps/travel-intelligence-service) | Finds places, calculates routes and suggests an order for stops. |
| [Finance](apps/finance-service) | Tracks trip funds, contribution requests, expenses and ledger entries. |
| [Automation](apps/automation-service) | Processes events, delivers notifications and email, and monitors fares. |
| [Export Worker](apps/export-worker) | Provides the application scaffold. Trip Workspace currently generates PDFs. |

## From a contribution request to an in-app notification

When the fund is open, the trip owner can ask members to contribute. **Creating a request leaves the balance unchanged.** With event delivery enabled, eligible members receive an in-app notification.

[![The Gateway passes a request to Finance. Once the transaction commits, RabbitMQ delivers the event to Automation, which saves the notification in the member’s inbox.](docs/readme/assets/contribution-flow.gif)](docs/readme/assets/contribution-flow.png)

_This animation follows the successful delivery path in the source code. It uses illustrative timing._ [Static flow](docs/readme/assets/contribution-flow.png)

1. The Gateway authenticates `POST /api/v1/funds/{fund_id}/contribution-requests` and calls Finance over gRPC. Clients retry the same request with the original `Idempotency-Key` and body.
2. Finance checks permissions and trip status. In one PostgreSQL transaction, it saves the request, records what each member owes and writes a `ContributionRequested` event to the outbox.
3. After the transaction commits, the [outbox publisher](docs/architecture/finance-outbox.md) sends the event through RabbitMQ. [Automation](docs/architecture/finance-notification-inbox.md) filters out duplicates, checks recipients with Finance and Identity, and saves the notifications before acknowledging the message.
4. Members read their inbox through `GET /api/v1/me/notifications`. The client may receive the response to the original request before notifications appear.

Delivery requires a queue, a binding and both feature flags, `FINANCE_OUTBOX_ENABLED` and `AUTOMATION_FINANCE_NOTIFICATION_ENABLED`. Review the [delivery requirements](docs/readme/ARCHITECTURE.md) and the [contribution API](docs/api/finance-contributions.openapi.json) before running an integration test.

## Route suggestions

[Travel DSS](docs/api/travel-dss.openapi.json) takes a plan version, stops grouped by day, time windows and a travel mode. [Travel Intelligence](apps/travel-intelligence-service/src/dss/dss.service.ts) combines place data with travel times from OSRM to evaluate stop order and scheduling constraints.

- **Preview.** `route-order` suggests an order for each day. `schedule-validation` checks the schedule. Results depend on available opening hours, coordinates and routes. Previewing leaves the plan unchanged.
- **Apply.** Editors have 30 minutes to select groups of suggestions. [Trip Workspace](apps/trip-workspace-service/src/planning/dss-route.service.ts) rechecks permissions, the plan version and dependencies between groups before saving any changes.

## Quick start

Use **Node.js 24**, Corepack, **pnpm 10.34.5** as pinned in [package.json](package.json), and Docker with Compose. Run these commands from the repository root in a dedicated development environment. Check that the connection settings point to your local databases before running migrations.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm env:init
corepack pnpm infra:up
corepack pnpm infra:check
corepack pnpm db:migrate
corepack pnpm db:status
corepack pnpm dev
```

In a second terminal, run `corepack pnpm dev:check`. The Gateway defaults to `http://127.0.0.1:3000`. Set `WEB_ORIGIN` to the exact Web origin when testing sign-in. Press Ctrl+C to stop the applications, then run `corepack pnpm infra:down` to stop the infrastructure and keep the volumes.

`env:init` creates configuration files from templates and preserves existing values. Tooling and Compose use the root `.env`. Each application reads `apps/<app>/.env`. The [development guide](docs/architecture/development-environment.md) covers PostgreSQL, RabbitMQ, MinIO and Mailpit checks.

## APIs and tests

Start with the [Identity](docs/api/identity.openapi.yaml), [Trip](docs/api/trip-core.openapi.yaml), [Plan](docs/api/plan.openapi.json) and [Notification](docs/api/notification.openapi.yaml) contracts. Web keeps the access token in memory, uses an HttpOnly cookie to refresh the session and sends `X-CSRF-Token` on refresh. [Shared contracts](packages/contracts) define internal calls and events.

Build before running the tests. Shared packages load from `dist`.

```sh
corepack pnpm build
corepack pnpm lint
corepack pnpm test
corepack pnpm contracts:lint
corepack pnpm contracts:check
corepack pnpm contracts:rest
```

See [contract checks](docs/architecture/contracts.md), [local demo acceptance](docs/architecture/local-demo-acceptance.md) and [Web and Gateway checks](docs/architecture/web-new-readiness.md) for the scope of each test. Run integration tests only against isolated infrastructure.

## Development and operations

- The [local demo](docs/architecture/local-demo.md) and the [full Docker Compose stack](docs/architecture/docker-compose-stack.md) offer two alternative ways to run Wolfari.
- [Place data and OSRM](docs/readme/LOCAL-DATA.md), [fare monitoring](docs/architecture/price-watch-core.md) and [payOS](docs/architecture/finance-payos.md) have separate configuration guides.
- [Paired releases](deployment/PAIRED_RELEASE.md) package Backend and Web at two selected commits. Deployment requires separate approval. See the [Windows CLI](deployment/WINDOWS_CLI.md), [environment checks](deployment/ENVIRONMENT.md) and [server diagnostics](deployment/WOLFARI_OPS.md).

## Contribution log

From **29 November to 19 December 2026**, the Backend repository recorded **55 commits** across **12 active days**. The busiest day was 19 December with 15 commits.

[![Backend commits per day with a moving marker and a row of contribution squares](docs/readme/assets/activity.gif)](docs/readme/assets/activity.png)

Each square represents one day. Brighter green means more commits. This snapshot uses committer dates in UTC+7 through `d2013fe` and excludes merges.

[Static chart](docs/readme/assets/activity.png) · [Daily counts](docs/readme/source/activity.csv) · [GitHub activity](https://github.com/Wolfari-Labs/Wolfari-backend/graphs/commit-activity) · [Code frequency](https://github.com/Wolfari-Labs/Wolfari-backend/graphs/code-frequency)

[Contributors](https://github.com/Wolfari-Labs/Wolfari-backend/graphs/contributors) · [MIT license](LICENSE) · [README media](docs/readme/MAINTENANCE.md)

### Admin monitoring and sessions

Apply Identity migration V004 before deploying the updated services. New sign-ins store only a coarse client/OS label on the first refresh row. The session list groups token rotations by family. Older sessions have no label.

Health reports CPU over the last 5 seconds, RAM and the gateway working filesystem as seen by Node. Latency and 5xx rate cover completed requests at that gateway over 60 seconds. PostgreSQL totals cover non-template databases accessible to Automation (excluding postgres). Queue depth counts ready messages across the five Automation queues, excluding dead letters.

For MinIO usage configure ADMIN_MINIO_METRICS_URL in automation-service with the internal MinIO endpoint ending in /minio/metrics/v3/cluster/usage/objects and ADMIN_MINIO_METRICS_TOKEN with a metrics bearer token via the runtime secret store. Missing measurements display as unavailable. See [MinIO metrics](https://docs.min.io/aistor/operations/monitoring/metrics-and-alerts/metrics-v3/).
