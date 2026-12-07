# Task board

checkpoint_id: CP-20261206T155042Z-33

Dependencies và acceptance đầy đủ ở tài liệu phase tương ứng. Worker/task record dùng templates/TASK.md. Chỉ integrator sửa shared board.

| Task | Nội dung | State | Owner / worktree | Output / evidence | Blocker / next action |
|---|---|---|---|---|---|
| P1-01 | Baseline, môi trường, input inventory và state bootstrap | DONE | integrator + workers | 15fbbab / verification-p1-01 | verify hashes when resuming |
| P1-02 | Contract/domain/policy freeze | DONE | integrator | f1d8ec9 / 142b74f | typed receipt consumer passed |
| P1-03 | Additive schema và compatibility mapping | DONE | integrator | e2b7852 / MIG-P1-001 | old values and idempotent migrations verified |
| P1-04 | Full-scope source intake và canonical reconciliation | DONE | data | 0cc8233 / a5f6784 | 752011 unique scoped keys |
| P1-05 | Planning-fact enrichment và region resolver | DONE | data + integrator | 7fe680a / ea1f2a4 / 318fa2f | 8 source receipts, zero eligible official updates |
| P1-06 | Composite snapshot, strict gate và activation guard | DONE | integrator + data | df7b3e4 / d12d5de | strict scoped facts, preservation, CAS and rollback passed |
| P1-07 | Route matrix/leg adapter và cache | DONE | verifier + integrator | 713221c / P1-07-occurrence-cap.md | DRIVING verified on final algorithm |
| P1-08 | Propagate facts qua Places/selection/snapshot resolver | DONE | integrator | fb3495e / 0937053 / ea1f2a4 | SQL and trusted snapshot accepted |
| P1-09 | Fixtures/checker nền và regression | DONE | integrator + regression | df7b3e4 / 1e2654b | 41 DB, 53 Trip, 2783 unit and contract/build/lint passed |
| P1-10 | Chạy pipeline toàn phạm vi, kiểm G1 và bàn giao | DONE | integrator | df7b3e4 / d12d5de | G1 ready for owner review |
| P2-01 | Reconcile G1, HEAD, working tree và frozen contracts | DONE | integrator | fca242e | [G2](../evidence/P2-G2-review.md) |
| P2-02 | Temporal model, duration policy, normalized windows, domain validation | DONE | core | fca242e | [G2](../evidence/P2-G2-review.md) |
| P2-03 | Evaluator PASS/FAIL/UNKNOWN, reservations, feasibility/completeness | DONE | core | fca242e | [G2](../evidence/P2-G2-review.md) |
| P2-04 | Replay, nearest-feasible, regret-2, relocate/swap, objective/cutoff | DONE | core | b756907 | [G2](../evidence/P2-G2-review.md) |
| P2-05 | Travel orchestration, worker pool, matrix/evidence/deadline | DONE | Travel | 6148d02 | [G2](../evidence/P2-G2-review.md) |
| P2-06 | Trip trusted snapshot, preview receipts và hash/version race | DONE | Trip | d9a6132 | [G2](../evidence/P2-G2-review.md) |
| P2-07 | Logical Apply groups, dependency closure, resulting Plan projection | DONE | Trip | d9a6132 | [G2](../evidence/P2-G2-review.md) |
| P2-08 | Transaction Apply, replay, permissions, NO_CHANGE, retention | DONE | Trip | d9a6132 | [G2](../evidence/P2-G2-review.md) |
| P2-09 | DS04 Plan/draft, pinned pagination, mode/adjacency, temporal fallback | DONE | core / Trip | ea7592d + d9a6132 | [G2](../evidence/P2-G2-review.md) |
| P2-10 | Gateway/RPC/OpenAPI/runtime inventory và backwards compatibility | DONE | Gateway / Trip | d9a6132 + M7 tree 1440196 | [G2](../evidence/P2-G2-review.md) |
| P2-11 | Independent verification, meaningful property tests, defect repair | DONE | verifier | ce3dd07 + M7 tree 1440196 | [G2](../evidence/P2-G2-review.md) |
| P2-12 | G2 review, handoff giai đoạn 3 | DONE | integrator | CP-20261205T201637Z-23 | [G2](../evidence/P2-G2-review.md) |
| P3-01 | Reconcile HEAD, trạng thái P1/P2 và environment | DONE | root / integrated | [evidence](../evidence/P3-baseline.md) | Pinned candidate 3bba56e |
| P3-02 | Đối soát full catalog và khả năng phát hành candidate | DONE | root / integrated | [evidence](../evidence/P3-02-database.md) | Pinned candidate 3bba56e |
| P3-03 | Kiểm chứng engine độc lập và hợp đồng | DONE | root / integrated | [evidence](../evidence/P3-load/independent-check.json) | Pinned candidate 3bba56e |
| P3-04 | Kiểm giao dịch và lifecycle recommendation | DONE | root / integrated | [evidence](../evidence/P3-release/postgres-assertions.json) | Pinned candidate 3bba56e |
| P3-05 | Acceptance dữ liệu và route thật cho sáu địa bàn | DONE | root / integrated | [evidence](../evidence/P3-05-live-note.md) | Pinned candidate 3bba56e |
| P3-06 | Đo tải, budget, payload và cancellation | DONE | root / integrated | [evidence](../evidence/P3-CAPACITY.md) | Pinned candidate 3bba56e |
| P3-07 | Failure/degradation và khả năng tiếp tục | DONE | root / integrated | [evidence](../evidence/P3-release/degradation-receipt.json) | Pinned candidate 3bba56e |
| P3-08 | Kiểm jobs cập nhật và telemetry | DONE | root / integrated | [evidence](../evidence/P3-OPS-REHEARSAL.md) | Pinned candidate 3bba56e |
| P3-09 | Diễn tập migrate/activate/rollback/recovery | DONE | root / integrated | [evidence](../evidence/P3-release/recovery.json) | Pinned candidate 3bba56e |
| P3-10 | Hoàn thiện CI và release manifest | DONE | root / integrated | [evidence](../evidence/P3-release/manifest.json) | Pinned candidate 3bba56e |
| P3-11 | Chuẩn bị gói duyệt, phát hành khi đã có quyền | DONE | root / integrated | [evidence](../evidence/P3-G3-review.md) | Pinned candidate 3bba56e |
| P3-12 | Bàn giao vận hành và checkpoint cuối | DONE | root / integrated | [evidence](../evidence/P3-G3-review.md) | Owner review |

Task DONE cần evidence; phase gate và approval được quản lý riêng ở STATUS, reports và APPROVALS. Task mới/nhỏ hơn giữ parent ID và dependencies. Không tái dùng ID cho nội dung khác.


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


CP-20261205T200520Z-19 · G2 regression

M6 ce3dd07: 9 of 10 canonical commands passed, including trip:test. PostgreSQL DSS integration passed 16 groups. Full test run failed 1/2818: generic VALIDATION_FAILED forwarded FUND_NOT_OPEN details from an unrelated domain. Preserve legacy mapping, verify the DSS details contract, regenerate the runtime inventory and pin the corrective diff for the final gates. All workers completed.


CP-20261205T200713Z-20 · Final candidate verification

G2 pinned base ce3dd07 + staged tree d70210f3144a67ee7a8a3ca4dea5aebd19d8a433, binary diff SHA256 ceab635dc63706b5f3ded8df1ae98f13b54ac7d367ac3546a354dcd64b75238b (two Gateway files, REST inventory, HTTP scenarios). Legacy mapping regression now passes 8/8. Added HTTP assertions for duplicate visits and partial groups. Running canonical gates sequentially with isolated PostgreSQL fixture scenarios. Receipts under .local/dss/artifacts/p2-gates. Reconcile before any retry.


CP-20261205T201159Z-21 · Expiry gate reconciliation

Candidate d70210f: 10 canonical commands passed, including 2818 unit tests and 53 Trip groups. DSS PostgreSQL run failed E2-19, expected 409 EXPIRED but received 200. The fixture sets expires_at to DB now; production compared to the Node clock. Both new Gateway reason assertions already passed. All jobs finished and isolated Compose resources were removed. Use DB clock for Apply and validation cursors, rerun without weakening the boundary test.


CP-20261205T201227Z-22 · Pinned G2 rerun

Composite candidate ce3dd07 + reviewed index tree 1440196487710deee0741bfeed5a4935a3fce84e, binary diff SHA256 56322a58df691b47b79abd0d724d7c8d1c5553c2a74e1590bd54cfff032d9ca6. Three added changes directly address the E2-19 failure: read TTL from PostgreSQL, require an unexpired receipt on the final transactional UPDATE, compare DS04 cursor expiry using DB clock. The integration harness asserts both specific HTTP 409 reasons. Run 11 canonical commands; new raw logs under .local/dss/artifacts/p2-gates after CP-22. No provider or dataset changes.

CP-20261205T203354Z-25 | APR-G2-20261206: P2-01..12 DONE and G2 ACCEPTED on `c85c8410fb45165c96785d7031bf40c866b3e60d`. P3-01..12 remain TODO until the official Phase 3 prompt.

CP-20261206T155042Z-33 | G3 implementation approved. P3 tasks remain DONE. Merge execution and production actions are owned by Project Owner; required GitHub review pending.
