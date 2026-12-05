# Task board

checkpoint_id: NONE. Tất cả statuses dưới là khởi tạo, chưa phản ánh một implementation run. Integrator phải reconcile code/artifacts thực trước khi nhận task; không dùng bảng này để làm lại công việc đã có evidence hợp lệ.

Dependencies và acceptance đầy đủ ở tài liệu phase tương ứng. Worker/task record dùng templates/TASK.md. Chỉ integrator sửa shared board.

| Task | Nội dung | State | Owner / worktree | Output / evidence | Blocker / next action |
|---|---|---|---|---|---|
| P1-01 | Baseline, môi trường, input inventory và state bootstrap | TODO | UNASSIGNED | NONE | NONE |
| P1-02 | Contract/domain/policy freeze | TODO | UNASSIGNED | NONE | NONE |
| P1-03 | Additive schema và compatibility mapping | TODO | UNASSIGNED | NONE | NONE |
| P1-04 | Full-scope source intake và canonical reconciliation | TODO | UNASSIGNED | NONE | NONE |
| P1-05 | Planning-fact enrichment và region resolver | TODO | UNASSIGNED | NONE | NONE |
| P1-06 | Composite snapshot, strict gate và activation guard | TODO | UNASSIGNED | NONE | NONE |
| P1-07 | Route matrix/leg adapter và cache | TODO | UNASSIGNED | NONE | NONE |
| P1-08 | Propagate facts qua Places/selection/snapshot resolver | TODO | UNASSIGNED | NONE | NONE |
| P1-09 | Fixtures/checker nền và regression | TODO | UNASSIGNED | NONE | NONE |
| P1-10 | Chạy pipeline toàn phạm vi, kiểm G1 và bàn giao | TODO | UNASSIGNED | NONE | NONE |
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
