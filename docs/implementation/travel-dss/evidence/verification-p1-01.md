# P1-01 verification, 2026-12-05 UTC

Worker base ac3d5664035a33aa5575cdb15244173931e33a96 on task/dss-verification, LOCAL_ONLY. Win x64, Node 24.19.0 (executable SHA256 3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237), Python 3.13.15 (85b71d8c6ec1905935f74be0c9869aae198d00e98f39df699ec66f9c5a84cecd).

## PG-P1-001

`node scripts/dss/verification/init-postgres.mjs ../../..` from the verification worktree started wolfari-dss-p1-postgres at 02:12:21Z with an empty dedicated volume. On the integration checkout omit the positional argument. Resume after formatting returned 0 and validated the run label, config image, init hash, database ownership, process and binding. Container image ID sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24. Init shell SHA256 f0e5c9814681c58d01df5c273e7d2cefd5a6ed89acbf07b8e890c9300f439553. Final resume command began/ended with that hash and script SHA256 75378ff03189929b3788ebefdb03afb8f7e40c1f04d5c01b8085d44eccb073d2.

Binding 127.0.0.1:35432 only. Separate authenticated connections through the published port returned trip_db/trip_app and travel_db/travel_app. Python tests do not access this DB. Migration/SQL gates are owned by the integrator. Connection URLs are in ignored .local/dss/pg17/connections.env, keys TRIP_DATABASE_URL and TRAVEL_DATABASE_URL. Keep that file on the host; stage only code and redacted evidence.

## WR-P1-001

`$env:DSS_CHECKPOINT_SOURCE=(Resolve-Path ../../../scripts/dss/checkpoint.py); python -B scripts/dss/verification/test_checkpoint.py -v` executed in the verification worktree. After integration, the production relative path is the default. Exercised a copy of the production module in a fresh temporary directory for each test. Source SHA256 48561fe739da11aad5584c511de3c4729b918c719635f08bf73c8bdf315a82cf and test SHA256 eee29dfaaabb988653387a13ab4d37095f73ac5cd4fb92de26c832fb88733244 matched before and after.

Three tests passed with exit 0. A competing process could not take the live OS lock or publish. Forced termination of that isolated child released the OS lock and the recovery checkpoint retained the prior owner identity. A stale parent and loss of ownership before the commit marker each prevented STATUS publication. The latter left the expected immutable orphan for reconciliation. Tested a local common directory on Windows only. Revalidate on changes to the writer, Python platform or test fixture.