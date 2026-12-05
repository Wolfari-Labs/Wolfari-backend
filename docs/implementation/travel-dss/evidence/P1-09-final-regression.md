# P1-09 final candidate regression

The exact P1 implementation candidate `df7b3e4b74fc2f33795719923f823ccff8a882be`, Git tree `250c21d671141c5d8dd16d5da0021c8c82225dde`, passed both regression suites on 2026-12-05. A fresh detached worktree at `.local/dss/reg-final` had a clean Git status before and after each command. The worktree has its own workspace package links, compiler outputs and newly initialized fixture databases.

| Command | Start–end UTC | Outcome | Local log SHA-256 |
|---|---|---|---|
| `corepack pnpm db:test` | 10:16:34–10:17:51 | 41/41 database groups, exit 0 | `879de34d55502e10b748929f6a94919517ef322827a1b0bb97d14490b4e36b69` |
| `corepack pnpm trip:test` | 10:18:11–10:19:23 | 53/53 Trip groups, exit 0 | `81c32e3781852d993be9647ec6c553fd6a487243141046e828834816918d7b7b` |

The database suite exercised migrations, readiness, PostgreSQL outage/recovery, legacy Golden publication and refusal to replace an active DSS composite. Its external provider scenarios used the runner's HTTP mocks. Trip exercised its Gateway and service flows with PostgreSQL and MinIO. The suites used disposable Compose projects `wolfari-test-8fb5c7ec53bb` and `wolfari-trip-test-e5c9ccb0f8`. Cleanup receipts show removal of their containers, named volumes and networks. The candidate at port 35432 and user Plans were outside both runners' targets.

## Input and runtime verification

The worker installed via `corepack pnpm install --offline --frozen-lockfile --store-dir ../../../.pnpm-store`. A preliminary attempt using the new worktree's empty store stopped before dependency installation completed. The successful install reused the primary checkout's local store. Each suite executed its normal build before loading its integration scenario. Node's preload captured the input fingerprint on scenario entry and exit. Workspace concurrency was 1 with `--max-old-space-size=640 --max-semi-space-size=8`.

| Verified input | SHA-256 |
|---|---|
| Tracked runtime source/config plus all `apps/*/dist` and `packages/*/dist` files at both boundaries of both suites | `eec7aa9e49f948043d5e8caffee9b2f3e4cab74770c2e4df22036bfaae7281d5` |
| Emitted dist at the same four boundaries | `198bd2f1d0f0e468539a283c7ab120e1bc578b2f35a482d42bdfc1fdfa2fc3e0` |
| Four identical start/end JSON receipt files | `09ede3bcd73c5295a090991d46462868da172f9a2cc4d3046c7e9b941849444c` |
| Preload script | `0538a0d2302cfd157a967f711ba03dd9faa9b8ecf63d9ba7a6b416826128b3d2` |
| pnpm lockfile | `01e09255fad1e409a8420dcc27f6f146812e6bd6f84ce0241193d1dbe56f8479` |
| Node executable | `3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237` |
| TypeScript compiler entry | `2cffde0b8c6760dfb0b5b0382bbb7e00ba6a8b2d981b9205b256a700a481d983` |
| Running Trip PostgreSQL image | `b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24` |
| Running Trip MinIO image | `689afc55112fedd0c3f89d01b4d4e870b75f80c28ade301ecd35017d5647700f` |

Local artifact directory `.local/dss/reg-final/.local/p1-regression/` contains `db-final.log`, `trip-final.log`, `{db,trip}-command.json`, `{database,trip}-integration-{start,end}.json` and `pin.cjs`. Durability is LOCAL_ONLY. Full-catalog strict checks, six-region routing evidence and user review have separate records.
