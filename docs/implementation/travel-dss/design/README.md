# Design outputs sẽ được tạo trong quá trình implementation

Các file dưới là deliverables của phases, **chưa được pack điền như thể đã triển khai**. Agent tạo chúng từ code/contracts/data thực và giữ version/source SHA.

| File đích trong thư mục này | Owner | Nội dung phải có |
|---|---|---|
| `CONTRACT_FREEZE.md` | P1, P2 cập nhật additive có kiểm | Domain/wire fields, status/reasons, apply/group semantics, DTO mapping, examples, shared caps, RPC/HTTP/deadlines, planned vs implemented |
| `DATA_MODEL.md` | P1 | Schema/migration ownership, null/legacy/provenance/identity, snapshot and field revisions, constraints/indices/retention |
| `PROVIDER_CAPABILITIES.md` | P1 | Actual modes/endpoints/graph/profile/deadline/cache/snap support, smoke evidence, unsupported/missing semantics |
| `OPERATIONS_RUNBOOK.md` | P3 | Actual build/update/enrich/resume/migrate/activate/deploy/verify/disable/rollback commands, target guards, receipts, retention, capacity and refresh jobs |

Không hardcode secret hoặc target chưa được giao. Contract freeze có thể chốt chi tiết mapping mà master chưa ghi ở mức wire, nhưng không đổi behavior đã được chấp thuận. Các design files không là nguồn chứng minh test PASS; evidence nằm ở reports/index.
