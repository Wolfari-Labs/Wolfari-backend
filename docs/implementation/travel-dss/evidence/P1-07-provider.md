# P1-07 provider evidence, 2026-12-05

Run P1-07-DRIVE-01, LOCAL_ONLY, source base ac3d566. Source, config, policy, runner and executable fingerprint before/after 5d63a7be407dec2ec6ba7f36ed1ab90403b05f5d5631ccc5aa4f6ee4d4b6f417. Full fingerprint list in .local/dss/artifacts/route/inputs-start.sha256. Graph file manifest before/after 376b39165c6e937364f238444dcc3b07a7ebe270ff88318aacc719f2d49150a1. Files were mounted read-only and all 26 rehashed after the run. Total 4,137,607,800 bytes. Files and report under .local/dss/artifacts/route/ are local; [graph manifest](P1-07-graph.sha256) and [sanitized result](P1-07-smoke.json) are tracked.

| Check | Result |
|---|---|
| Vitest dss-route.test.ts, foundation.test.ts, demo.test.ts | PASS, 32/32, Node 24.19.0 Vitest 5.0.4 |
| eslint on changed Travel and config files | PASS, exit 0 |
| tsc --noEmit --strict --module Node16 --target es2022 --types node --skipLibCheck on adapter, config and adapter test | PASS, exit 0 |
| Live DRIVING | PASS, 6 regions, 12 Overture locations, 6 directed matrices, 6 single legs, 6 immediate PostgreSQL cache hits, 12 HTTP table calls and 6 profile step checks |
| Six live WALKING/CYCLING smokes | NOT_RUN, dedicated graph builds unavailable |
| DS02/DS04, production, deploy | NOT_RUN in P1-07 |

| Region | Forward / reverse seconds | Forward / reverse metres |
|---|---:|---:|
| 01 | 194.6 / 174.5 | 2066.5 / 1756.7 |
| 22 | 114.7 / 114.9 | 1061.6 / 1061.6 |
| 31 | 215.6 / 203.5 | 1999.9 / 1663.3 |
| 46 | 109.5 / 83.6 | 1300 / 1015.2 |
| 48 | 101 / 85.6 | 862.4 / 818.9 |
| 79 | 129.2 / 117.5 | 1251.4 / 1114.7 |

Overture release 2026-10-21.0, raw SHA-256 5bab084d1c3419536d87e408fca20694178280322724448b9e2cdf7c9ef716ba. The script reads the actual WKB point and two distinct source IDs per urban centre. City-centre selection is for provider smoke. The full-catalog classification and assignment report belongs to P1-04. Archived JSON SHA-256 b410bd799223c5c9e53a9f29d79b1fb5942560a91986fe1ccd2c960571353756.

Self-host image ghcr.io/project-osrm/osrm-backend:v5.27.1 ID sha256:855614a38f464b0558a2ad6eaa7cb8c139f39887da9b38b485ce453c6e6e6124, engine v5.27.1 algorithm MLD. Invocation osrm-routed --algorithm mld /data/vietnam-latest.osrm. All six routes returned only driving step modes. Profile revision label osrm-5.27.1-mld-driving-376b3916 binds observed mode to the pinned deployed graph. Original PBF/extraction command and exact Lua recipe revision are unverified. Reproduce this exact build using artifacts matching the manifest. A fresh graph build requires its own fingerprint and smoke.

Isolated loopback container 60bf4549 was started, stopped and removed. Existing stopped Wolfari containers were left alone. The smoke wrote twelve keys under OSRM/DSS_TABLE_V1 in the isolated P1 travel_db and did not touch Plans. Source/schema/fixture evidence must be rechecked if policy, adapter, graph, profile or build changes. No remote backup verified.

Reproduce from a checkout containing the integrated DSS core and the pinned graph/raw files. Use a new task-owned container with OSRM 5.27.1 and the graph directory mounted read-only at /data, bound to 127.0.0.1 on a free local port. Verify the graph hash and serving image. Pass an isolated travel_db env file if PostgreSQL cache evidence is required. A warm cache can reduce tableCalls; run against a fresh isolated DB to measure cold calls. Only the smoke reads source coordinates. It emits no credentials.

```text
corepack pnpm exec vitest run apps/travel-intelligence-service/src/dss-route.test.ts scripts/foundation.test.ts scripts/demo.test.ts
corepack pnpm exec tsx docs/implementation/travel-dss/evidence/P1-07-smoke.mts <raw.parquet> http://127.0.0.1:<port>/ <graph-manifest-sha256> <profile-revision> packages/dss-core/src/index.ts <isolated-travel-env>
```

Worker task card [P1-07](P1-07-task.md). Integration/phase decision belongs to the integrator.
