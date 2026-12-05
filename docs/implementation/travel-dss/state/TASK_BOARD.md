# Task board

checkpoint_id: CP-20261205T101104Z-05

Dependencies và acceptance đầy đủ ở tài liệu phase tương ứng. Worker/task record dùng templates/TASK.md. Chỉ integrator sửa shared board.

| Task | Nội dung | State | Owner / worktree | Output / evidence | Blocker / next action |
|---|---|---|---|---|---|
| P1-01 | Baseline, môi trường, input inventory và state bootstrap | DONE | integrator + workers | 15fbbab / verification-p1-01 | verify hashes when resuming |
| P1-02 | Contract/domain/policy freeze | DONE | integrator | f1d8ec9 / 142b74f | typed receipt consumer passed |
| P1-03 | Additive schema và compatibility mapping | DONE | integrator | e2b7852 / MIG-P1-001 | old values and idempotent migrations verified |
| P1-04 | Full-scope source intake và canonical reconciliation | DONE | data | 0cc8233 / a5f6784 | 752011 unique scoped keys |
| P1-05 | Planning-fact enrichment và region resolver | DONE | data + integrator | 7fe680a / ea1f2a4 / 318fa2f | 8 source receipts, zero eligible official updates |
| P1-06 | Composite snapshot, strict gate và activation guard | IN_PROGRESS | data + integrator | a6efe95 / 2319ed6 / f34dc8c | guard exact sourced in-scope values |
| P1-07 | Route matrix/leg adapter và cache | IN_PROGRESS | verifier | 25e65d5 / P1-07-provider.md | fix distinct-node limit; revalidate self-host |
| P1-08 | Propagate facts qua Places/selection/snapshot resolver | DONE | integrator | fb3495e / 0937053 / ea1f2a4 | SQL and trusted snapshot accepted |
| P1-09 | Fixtures/checker nền và regression | IN_PROGRESS | integration + regression | d7ba809 / c134401 | final candidate retest after guard/matrix changes |
| P1-10 | Chạy pipeline toàn phạm vi, kiểm G1 và bàn giao | IN_PROGRESS | integrator | 75a0e35 / composite-candidate.md | final technical package pending |
| P2-01 | Reconcile G1, HEAD, working tree và frozen contracts | TODO | UNASSIGNED | NONE | NONE |
| P2-02 | Temporal model, duration policy, normalized windows, domain validation | TODO | UNASSIGNED | NONE | NONE |
| P2-03 | Evaluator PASS/FAIL/UNKNOWN, reservations, feasibility/completeness | TODO | UNASSIGNED | NONE | NONE |
| P2-04 | Replay, nearest-feasible, regret-2, relocate/swap, objective/cutoff | TODO | UNASSIGNED | NONE | NONE |
| P2-05 | Travel orchestration, worker pool, matrix/evidence/deadline | TODO | UNASSIGNED | NONE | NONE |
| P2-06 | Trip trusted snapshot, preview receipts và hash/version race | TODO | UNASSIGNED | NONE | NONE |
| P2-07 | Logical Apply groups, dependency closure, resulting Plan projection | TODO | UNASSIGNED | NONE | NONE |
| P2-08 | Transaction Apply, replay, permissions, NO_CHANGE, retention | TODO | UNASSIGNED | NONE | NONE |
| P2-09 | DS04 Plan/draft, pinned pagination, mode/adjacency, temporal fallback | TODO | UNASSIGNED | NONE | NONE |
| P2-10 | Gateway/RPC/OpenAPI/runtime inventory và backwards compatibility | TODO | UNASSIGNED | NONE | NONE |
| P2-11 | Independent verification, meaningful property tests, defect repair | TODO | UNASSIGNED | NONE | NONE |
| P2-12 | G2 review, handoff giai đoạn 3 | TODO | UNASSIGNED | NONE | NONE |
| P3-01 | Reconcile HEAD, trạng thái P1/P2 và environment | TODO | UNASSIGNED | NONE | NONE |
| P3-02 | Đối soát full catalog và khả năng phát hành candidate | TODO | UNASSIGNED | NONE | NONE |
| P3-03 | Kiểm chứng engine độc lập và hợp đồng | TODO | UNASSIGNED | NONE | NONE |
| P3-04 | Kiểm giao dịch và lifecycle recommendation | TODO | UNASSIGNED | NONE | NONE |
| P3-05 | Acceptance dữ liệu và route thật cho sáu địa bàn | TODO | UNASSIGNED | NONE | NONE |
| P3-06 | Đo tải, budget, payload và cancellation | TODO | UNASSIGNED | NONE | NONE |
| P3-07 | Failure/degradation và khả năng tiếp tục | TODO | UNASSIGNED | NONE | NONE |
| P3-08 | Kiểm jobs cập nhật và telemetry | TODO | UNASSIGNED | NONE | NONE |
| P3-09 | Diễn tập migrate/activate/rollback/recovery | TODO | UNASSIGNED | NONE | NONE |
| P3-10 | Hoàn thiện CI và release manifest | TODO | UNASSIGNED | NONE | NONE |
| P3-11 | Chuẩn bị gói duyệt, phát hành khi đã có quyền | TODO | UNASSIGNED | NONE | NONE |
| P3-12 | Bàn giao vận hành và checkpoint cuối | TODO | UNASSIGNED | NONE | NONE |

Task DONE cần evidence; phase gate và approval được quản lý riêng ở STATUS, reports và APPROVALS. Task mới/nhỏ hơn giữ parent ID và dependencies. Không tái dùng ID cho nội dung khác.
