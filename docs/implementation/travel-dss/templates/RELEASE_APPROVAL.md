# Gói duyệt phát hành — template

## Candidate và target

- release_id / G3 review_id / checkpoint_id:
- code artifact + commit/hash:
- contract/config/schema/migration versions:
- catalog/enrichment candidate/base/source revisions:
- graph/profile build + cache namespace:
- target environment/host/service identity không secret:
- current target before state / reference rollback versions:

## Bằng chứng sẵn phát hành

G3 subgates, CI run IDs, six-region live acceptance, capacity measurements, migration/activation/rollback rehearsal, compatibility và known limitations. Gate bắt buộc chưa chạy thì chưa đề nghị READY_FOR_APPROVAL.

## Hành động đề nghị duyệt

Exact steps/commands theo actual runbook và đúng target; migration nếu cần; deploy/configure; activate data với base CAS; provider graph switch nếu cần; verification và stop conditions. Không ghi generic “cho phép mọi thao tác” thay phạm vi cụ thể.

## Rollback và giữ dữ liệu

Điều kiện dừng; command/code/data/graph rollback; quyền đã có; cách giữ Plan/receipt/evidence; không tự undo Plan đã Apply; retention và prune policy.

## Quyết định thật

- decision PENDING / APPROVED / REJECTED:
- người quyết định / thời gian / source reference:
- phạm vi approved actions/target/candidate:
- giới hạn còn lại:

## Sau thực thi

Deployment/activation receipts, actual running artifact/hash, HTTP + gRPC + DSS verification, jobs đã cài thật, outcome DEPLOYED_VERIFIED/ROLLED_BACK/BLOCKED, next safe action. Không điền kết quả này trước khi thực hiện.
