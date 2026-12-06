# Chỉ mục bằng chứng

checkpoint_id: CP-20261206T155042Z-33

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


CP-20261205T200520Z-19 · G2 regression

M6 ce3dd07: 9 of 10 canonical commands passed, including trip:test. PostgreSQL DSS integration passed 16 groups. Full test run failed 1/2818: generic VALIDATION_FAILED forwarded FUND_NOT_OPEN details from an unrelated domain. Preserve legacy mapping, verify the DSS details contract, regenerate the runtime inventory and pin the corrective diff for the final gates. All workers completed.


CP-20261205T200713Z-20 · Final candidate verification

G2 pinned base ce3dd07 + staged tree d70210f3144a67ee7a8a3ca4dea5aebd19d8a433, binary diff SHA256 ceab635dc63706b5f3ded8df1ae98f13b54ac7d367ac3546a354dcd64b75238b (two Gateway files, REST inventory, HTTP scenarios). Legacy mapping regression now passes 8/8. Added HTTP assertions for duplicate visits and partial groups. Running canonical gates sequentially with isolated PostgreSQL fixture scenarios. Receipts under .local/dss/artifacts/p2-gates. Reconcile before any retry.


CP-20261205T201159Z-21 · Expiry gate reconciliation

Candidate d70210f: 10 canonical commands passed, including 2818 unit tests and 53 Trip groups. DSS PostgreSQL run failed E2-19, expected 409 EXPIRED but received 200. The fixture sets expires_at to DB now; production compared to the Node clock. Both new Gateway reason assertions already passed. All jobs finished and isolated Compose resources were removed. Use DB clock for Apply and validation cursors, rerun without weakening the boundary test.


CP-20261205T201227Z-22 · Pinned G2 rerun

Composite candidate ce3dd07 + reviewed index tree 1440196487710deee0741bfeed5a4935a3fce84e, binary diff SHA256 56322a58df691b47b79abd0d724d7c8d1c5553c2a74e1590bd54cfff032d9ca6. Three added changes directly address the E2-19 failure: read TTL from PostgreSQL, require an unexpired receipt on the final transactional UPDATE, compare DS04 cursor expiry using DB clock. The integration harness asserts both specific HTTP 409 reasons. Run 11 canonical commands; new raw logs under .local/dss/artifacts/p2-gates after CP-22. No provider or dataset changes.

CP-20261205T201637Z-23 · G2 PASS trên Git tree `1440196487710deee0741bfeed5a4935a3fce84e` (base `ce3dd07ba106345692058467c6daf4e0b8a0eecc` + bản sửa Gateway và Trip). Cả 11 lệnh trên cùng source/dist đã có biên nhận; riêng build tạo dist được ghim. P2 READY_FOR_REVIEW, chờ chủ dự án duyệt. [Gói G2](../evidence/P2-G2-review.md) · [Biên nhận](../evidence/P2-G2-runs.json)

CP-20261205T201729Z-24 · Final review Markdown passes the staged whitespace check after removing a trailing blank line. Candidate tree 1440196487710deee0741bfeed5a4935a3fce84e, 11 gate receipts and G2 decision unchanged. Final report SHA-256 0afb6b58db53193b01489c42375d8f677ecd30c3a75be2244f41237725321617.

CP-20261205T203354Z-25 | APR-G2-20261206 | owner approval `c85c8410fb45165c96785d7031bf40c866b3e60d`, remote HEAD verified; 11 G2 receipts/logs và `G2-20261206` giữ nguyên hash. Đọc/hash lại 42 input, 4 Parquet, coverage và manifest; 26 file graph (4.137.607.800 byte), 1.183 file dist và 11 raw gate logs đều khớp. PostgreSQL G1 container exited, volume `wolfari-dss-p1-postgres-data` còn; OSRM image `sha256:855614a38f464b0558a2ad6eaa7cb8c139f39887da9b38b485ce453c6e6e6124` còn. Chưa mở DB để truy vấn lại trong handoff này. Raw data, graph, DB volume, dist và logs vẫn LOCAL_ONLY. Graph exact-build recipe và backup off-host chưa được xác minh. [G2 review](../evidence/P2-G2-review.md) · [G2 receipts](../evidence/P2-G2-runs.json) · [G1 manifest](../evidence/P1-DATA-MANIFEST.json) · [P1 data recovery recipe](../evidence/P1-DATA-RUNBOOK.md).

CP-20261205T204146Z-26 | Phase 3 authorized by attachments 5d1a515e and 66bf3d4d. Local and remote branch 38fdf4f; main 2231034; eight P2 commits after baseline a6928a6. Previous checkpoint and G2 report/receipt hashes verified. G3 NOT_RUN.

CP-20261205T205019Z-27 | P3-01 complete. Source reconciliation found zero discrepancies across 2,383,635 dispositions and 752,011 canonical POIs. Isolated 38fdf4f baseline build, PostgreSQL DSS (16 groups) and db:test passed. dev:test timed out waiting for liveness. [Baseline results](../evidence/P3-baseline.md).

CP-20261205T205608Z-28 | Milestone 620375033cd5e02ebc504fe5385e650b883a6e72 confirmed on remote. Baseline 38fdf4f CI run 47566265421 succeeded. Local dev:test reproduced DEV_START_TIMEOUT during compilation. Split build/fork and seven liveness checks; rerun isolated. Release/acceptance/load/ops source being assembled.

CP-20261206T010139Z-29 | Resume authorization 17cd471a matches initial task SHA256 byte for byte. CP28 hash verified. Milestone 6203750 confirmed on remote. Database strict/CAS exit 0; private clone active bd86c923. Baseline Plan DB unchanged. Actual outside-scope 507053 POIs and 507869 links both match semantic digest 0cc0cbb2ac21c255900114225155eccf4e76b802d929ead0011777ecb3303999. Null-region counts 0/0. Launcher repair replay exit 0 on the isolated baseline.

CP-20261206T010753Z-30 | Six-region actual acceptance passed on isolated activated clone with 2/2 conditional scheduled per region and APPLIED receipts/readbacks. First Hanoi cold DB query timed out; preserve failure and subsequent identical successful search. Real OSRM legs (seconds) 01 159, 22 116.1, 31 203.1, 46 73.6, 48 101.2, 79 117. E8dc767 milestone remote verified. Full G3 release decision pending.

CP-20261206T011806Z-31 | Release snapshot eba6873. Fresh build (1186 files) dist 243e4c6c and source 7ec78776 reproduced byte-for-byte in independent checkout. Actual 6/6 region Apply, verifier, load, Trip and PG tests passed. Both REST checks found one old digest of recommendation-proxy.ts with all 167 endpoint definitions identical. CI 47591498255 failed both contract legs and an invitation test at Docker restart. Launcher rerun and restored OSRM collided with limited host memory; rerun affected steps sequentially after fixture stop.

CP-20261206T143802Z-32 | G3-20261206 · PASS 7/7 for 3bba56e627902b9897bb0e6cc7b9a649d90bf8d4. [Gói nghiệm thu](../evidence/P3-G3-review.md) · [Manifest](../evidence/P3-release/manifest.json) · [CI 14/14](https://github.com/Wolfari-Labs/Wolfari-backend/actions/runs/47592631351). Project Owner review pending; production deployment NOT_RUN.

CP-20261206T155042Z-33 | G3 implementation ACCEPTED APR-G3-20261206, 7/7. GitHub merge review 0/1, mergeable=true/blocked. PR dự kiến 15 commit sau đúng một commit approval. [Bàn giao cuối](../evidence/P3-FINAL-HANDOFF.md). Production approval NONE.
