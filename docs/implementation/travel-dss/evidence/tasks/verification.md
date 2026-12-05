# Independent verification task card

P1-01 and P1-09. Worker verification, integrator root. Base ac3d5664035a33aa5575cdb15244173931e33a96, branch task/dss-verification, worktree .local/dss/check. Checkpoint CP-20261205T021029Z-01.

Own scripts/dss/verification and verification evidence. The integrator owns contracts, schema, activation and shared state. Master 1.0, P1 §§5, 11, G1. P1-01 accepts an accessible isolated PG target and a competing-writer/stale-owner test. P1-09 accepts labeled positive/negative cases, six-region coverage and an independent checker. Revert fixture/checker commits to undo tracked changes.

Run PG-P1-001 will create a new PostgreSQL 17 container, isolated volume and loopback-only port 35432 using the image digest and init script in infrastructure/docker-compose.yml. No existing container named wolfari-dss-p1-postgres was listed in the initial inventory. Check image ID, port binding, current database/user and schema history before a retry. Stop only this container when no consumer is using it. Retain its volume for resume. No data/production activation. Credentials stay under ignored .local/dss/pg17 in the integration checkout.