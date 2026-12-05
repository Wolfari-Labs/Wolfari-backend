# Chỉ mục bằng chứng

checkpoint_id: CP-20261205T145817Z-10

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
