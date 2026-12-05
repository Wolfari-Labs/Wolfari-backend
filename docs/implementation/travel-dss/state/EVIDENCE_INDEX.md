# Chỉ mục bằng chứng

checkpoint_id: CP-20261205T200015Z-18

| Evidence/run ID | Phase/task/gate | Result | Code/input fingerprint | Data/graph/config revision | Report/artifact locator + checksum | Reuse/invalidation |
|---|---|---|---|---|---|---|
| NONE | — | NOT_RUN | — | — | — | Không phải kết quả implementation |

Entry thật dùng `templates/EVIDENCE.md`. Giữ report cũ và thêm entry superseding nếu rerun. Reports lịch sử repo hoặc original context phải ghi HISTORICAL khi tham chiếu; không tự nâng thành PASS cho revision mới.

Nếu artifact là `.local/` cần ghi khả năng truy cập qua máy/runner và nơi sao lưu bền vững hoặc rebuild recipe; local path đơn lẻ không đủ để người khác resume. Không lưu secrets/sensitive raw payload trong report/index.

P1-BOOT / ac3d566 / bootstrap only / pack 1.0, 31 payloads installed and rechecked.

verification-p1-01.md | 3 writer checks and real isolated DB ownership pinned in 15fbbab.

18 policy/foundation and 46 Places/catalog/Gateway checks passed in targeted runs. Full gate remains pending. P1-04 full intake report in a5f6784, real DRIVING in 25e65d5.

CP-04 records run-04 audit, scoped queries on worker 6f20e26 and earlier integration regressions at 5ac2f0a.

CP-05 | Strict baseline a6efe95; full-scan audit d4b92c9; overlay/scope ea1f2a4; selection fb3495e; local regression c134401. In-scope integrity and updated distinct-node limit require independent final gates.

CP-06 records final unit/build/contract, CAS, propagation and scope receipts, exact SHA and pending gate identity.

P1-09-final-regression.md | exact candidate db:test/trip:test, verified log hashes, cleanup. P1-G1-local-runs.json in preparation includes integration checks and a separate strict acceptance receipt.

G1-20261205 | df7b3e4 | d12d5de | evidence/P1-G1-review.md and evidence/P1-G1-local-runs.json | PASS, isolated full-scope and regression. Source of run facts, start/end fingerprints, post-gate pointer. Evidence/P1-09-final-regression.md holds DB and Trip receipts.

BASELINE-P2-P3 | Kiểm tra khả năng truy cập artifact và DB, xem [checkpoint](checkpoints/CP-20261205T145817Z-10.md).


CP-20261205T150528Z-11 · P2-01

Fetched origin/main 2231034 and archive 7827be9 (identical tree fd975d7); candidate df7b3e4 differs only in documentation/evidence. P2 baseline a6928a6 is remote verified. CP-10 SHA and run-04 manifest match. Isolated G1 PostgreSQL stopped, no ingest or activation needed. Four detached workers based at a6928a6 under original checkout .local/dss/p2-{core,trip,check,runtime}; new work local. Dependency installation running for runtime. Root owns contracts/Gateway/Travel and state; core owns evaluator/DS04; Trip owns preview/Apply/snapshots; independent verifier owns witness/PG scenario. Next: implement, verify isolated milestones; G2 NOT_RUN.


CP-20261205T151705Z-12 · P2-01 P2-02 P2-03

M1 integrated working tree: P2-01 confirms hashes of 42 source inputs, 4 Parquet outputs, coverage.json, run-04 manifest and 26 graph files. Read-only trip_db/travel_db both V008, active fa5b7850-cfcc-4c55-b3c0-1fa5ef8c8a14 and complete inactive bd86c923-b63b-4d2f-89f8-7d350a05b483. PG17 restored exited(0). On shared branch core build exit 0 and vitest run packages/dss-core 6/6 PASS. Engine includes domain validation, duration, normalized local access/admission windows, evaluation and reservations. G2 integration not yet verified. Next milestone P2-04.


CP-20261205T151806Z-13 · P2-04

M1 integrated fca242e. M2 adds current replay, nearest feasible, regret-2 and bounded relocate/swap on frozen evidence, with reproducible deterministic cutoff. Core build and vitest package suite passed on assembled M2. PG/HTTP verification runs separately; G2 NOT_RUN. Next integrate DS04 temporal checker.


CP-20261205T151831Z-14 · P2-09 core only

M2 integrated. DS04 core scans every intersecting half-open interval, preserves ambiguous adjacency, computes all counts, renders one page and reports directed travel deficits. Core tests on branch include nested overlaps, 35 minute deficit and 500 intervals. Trip snapshot/paging remains in M5. Next Travel worker pool and RPCs.


CP-20261205T152238Z-15 · P2-05

M3 ea7592d: 19/19 core checks including streaming every warning into a digest, distinct mock/stale route evidence. M4 pins catalog, batches bounded OSRM IO and runs the search off the event loop with one worker/16 waiters; DS04 requests only comparable directed legs. Travel build, contracts:lint/check passed (155-RPC intermediate catalog); 18 adapter/pool tests and four orchestration tests passed. Next integrate Trip and Gateway on branch; isolated worker HTTP/PostgreSQL run passed at a different prior source state.


CP-20261205T152405Z-16 · P2-06 P2-07 P2-08 P2-09 P2-10

M4 integrated 6148d02. M5 delivers Gateway/Trip entry points, stored semantic groups, hash-bound selected projections, atomic version/receipt/outbox and pinned DS04 pages. Integrated full build exit 0, contracts:check reproduced 157 RPCs/167 REST inventory entries, Trip plus recommendation Gateway tests 56/56. PostgreSQL fixture package previously exercised version race, rollback, subset, provider refresh and stopped Travel; final candidate run pending. Next pin candidate for P2-11/E2 and full G2 regression.


CP-20261205T195713Z-17 · Resume M6 verification

Owner renewed P2 with attachment 2d1c8be0 (identical SHA to original). CP16 hash verified. Five local milestones through d9a6132. Core and Trip handed off; verifier completed PG05 on earlier sources and awaits final candidate. No live gate detected. Recover latest routing-node cap fix, fixture provenance, OpenAPI and verification paths from named worker worktrees. Preserve G1 inputs/checkpoints; G2 not yet proven.


CP-20261205T200015Z-18 · P2-11 candidate

M5 integrated d9a6132. M6 staged and reviewed, with a cap across actual per-day matrices and separate mock provenance. Verified six Travel scenarios, independent reference cases, DSS suite, reproducible contracts and lint. Next: clean-candidate build, contracts:lint/check/test/rest/breaking, test, lint, dss:test, trip:test and independent dss:integration:test with stable fingerprints. Additional HTTP assertions exercise repeated ignore and missing routing profile. G2 pending.
