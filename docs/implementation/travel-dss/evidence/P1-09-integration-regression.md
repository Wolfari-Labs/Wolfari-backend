# P1-09 DB and Trip integration regression

Run date 2026-12-05 on Windows, Node 24.19.0, pnpm 10.34.5 and Docker Desktop. Owner is the regression worker in .local/dss/regression on task/dss-integration-check. The initial integration base was 5ec301a plus catalog commit 929e7e8. Final validation used integration 0b064b5 with the two corrections below. LOCAL_ONLY.

| Entry point | Environment and outcome |
|---|---|
| corepack pnpm db:test | PASS, 41 assertion groups. Real PostgreSQL 17, real migrations/constraints, cache database, inactive snapshot load/activation/rollback, service restart and outage recovery. HTTP provider calls in the provider-cache scenarios use their declared mocks. |
| corepack pnpm trip:test | PASS, 53 groups. Isolated PostgreSQL/MinIO, Gateway, Identity and Trip processes, RPC/auth, Plan permissions, location selection and outage/recovery. |
| main 06c3248, corepack pnpm db:test | PASS, 41 groups. Separate detached baseline worktree and random test project. |

The runner owns a randomly named Docker Compose project, dynamically assigned loopback ports and newly initialized service credentials. Only this invocation's project volumes/containers are removed by the runner on exit. Both final runners exited 0. A post-run Docker listing found no remaining wolfari-test-* or wolfari-trip-test-* containers. No production target, Plan or real external provider was used.

## Inputs and reproducibility

Exact implementation tree 452a9e0d31a3945534c9c2b1cb069799c84dacaf at a7cc8568e4a672978be909b2067337991e7d1ac3. This is the worktree tree after committing the exact three previously tested files. The run began on parent b73caceae11d6b9a6e8601d1f12d77f4763fbc5e, with tracked edits only in scripts/database-integration.mjs, scripts/poi/poi-db.mjs and scripts/poi/snapshots.mjs. The ordered fixes are a144ad1 (P1-03) and a7cc856 (P1-06).

pnpm install --offline --frozen-lockfile reused the existing content-addressed store into a dedicated worktree node_modules. Its package links point to the worktree. Each package entrypoint built its own dist before launching its integration scenario. We set npm_config_workspace_concurrency=1 and bounded Node heap sizes for available physical memory. An earlier parallel build exhausted host memory before invoking the suite. A Node preload captured the SHA-256 of the executable, compiler, tracked input files and every emitted dist file after the build and rechecked them before the scenario process exited. Both final suite fingerprints were equal at each boundary. Logs and the preload are in the ignored .local/dss/regression/.local/p1-regression directory of the primary checkout.

| Item | SHA-256 |
|---|---|
| Source/config + emitted build at start/end, both suites | 4e365c6a174d90268f476f53def6b19043110f2010c73d12f096b167ef6faa59 |
| Emitted dist at start/end, both suites | 68f91eb784da14259143006c62fd3d2defc607b611ac578c0949af3970b35f95 |
| node.exe | 3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237 |
| TypeScript compiler entry | 2cffde0b8c6760dfb0b5b0382bbb7e00ba6a8b2d981b9205b256a700a481d983 |
| PostgreSQL image ID | b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24 |
| MinIO image ID | 689afc55112fedd0c3f89d01b4d4e870b75f80c28ade301ecd35017d5647700f |
| db.log | 602709144cef23eca525b178527ad9513dfbbe532b23550b25fb9d0726dd6cbf |
| trip.log | 57ba3714989aa08591c7b19dd6882ff059465d4ed8a919250030240e844ef630 |
| Baseline db.log in sibling db-baseline worktree | 9a352d520f507b9ee784561613573fe9c3ed3ccddd30b96f5a591f363d2dd36e |

## Corrections and limits

1. The database suite initially expected 19 Trip tables and failed on the twentieth after the additive P1 schema. The fixed assertions verify all 78 tables including five schema histories, 63 FKs and complete Travel V001–V008 rollback history.
2. An intermediate run reached PriceAlertRepository and stopped at SEARCHAPI_PRICE_ALERT. The entrypoint passed this scenario on retry, on unchanged main, and on the final integration candidate. No Automation source changed. Root cause of the transient failure is unconfirmed.
3. The existing Overture integration caught a missing legacy CLI rollback command. The restored CLI prints the original actionable command on a legacy activation. On DSS composite activation it includes the concrete current snapshot UUID required by the guard. The activation transaction, CAS and strict gate logic are unchanged.
4. Verify later code/config/schema/build changes against affected gates. The full-scope candidate, source refresh, six-region OSRM smoke and production deployment have separate evidence. Full-suite acceptance and phase approval belong to the integrator.
## SearchApi fixture clock correction on 2026-12-05

A controlled two-second clock offset reproduced an input race. The fixture generated provider_found_at on the PostgreSQL host. Its value could be in the future for the worker, which calls referencePriceFresh using Node Date.now(). The delivery check reads PostgreSQL time. With the database clock two seconds ahead, the original input returned false at the worker and true at delivery. A timestamp one minute before the earlier of the two clocks returned true at both. This demonstrates a cause consistent with the intermediate failure; that historical assertion did not capture either clock. Only the fixture timestamp changed. Production freshness rules remain independently enforced.

After correction, corepack pnpm db:test completed all 41 groups, including the actual SearchApi alert repository case. Run parent 243f682, only the fixture was dirty. Start/end source-build SHA-256 0e0e1fd736a32be3175e48a328ff13c40f183326d8634f4ffd24aee761c83b90. Emitted dist matched the previous final suites (68f91eb784da14259143006c62fd3d2defc607b611ac578c0949af3970b35f95). Raw log .local/dss/regression/.local/p1-regression/db-clock.log SHA-256 a010959b72aecb3ad4dcf361de6b01b1047d11930a9680aec45e18379cb984ae. Compose removed the temporary volume and network for wolfari-test-fd0872ed1513. The change is limited to db:test input, so the existing 53-group trip:test result applies.