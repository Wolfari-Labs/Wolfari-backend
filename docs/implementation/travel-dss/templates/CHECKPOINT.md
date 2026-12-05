# Checkpoint template — chưa phải checkpoint thực thi

## Identity

- checkpoint_id:
- parent_checkpoint_id:
- created_at_utc / timezone hiển thị:
- phase / task_current / integrator:
- writer owner/session token / expected parent / claim mechanism:
- pack/master/decision revisions:

## Workspace và inputs

- repo_root / branch / worktree / actual_head / task_base_sha:
- dirty tracked paths + diff fingerprint:
- untracked in-scope paths + content hashes:
- thay đổi của người dùng/agent khác cần bảo toàn:
- contract/policy/parser/taxonomy/boundary revisions:
- build/executable artifact hash và run input stability:
- durability_status LOCAL_ONLY / REMOTE_VERIFIED, durable source/checkpoint/artifact locators:
- migration versions/checksums / target fingerprint không secret:
- active_snapshot / candidate / base_active_snapshot / source releases:
- graph/profile/cache namespace / config hash:

## Progress tự đủ

| Task | State | Owner | Output/evidence | Cần làm tiếp |
|---|---|---|---|---|
| Điền dữ kiện thật | — | — | — | — |

## Commands và evidence

- Last completed durable step:
- Actual command/run IDs, outcomes và report refs:
- Tests không chạy/blocked và lý do:
- Reused artifacts/evidence và kiểm hash/relevance đã làm:
- Invalidated evidence và replacement cần có:
- gate_input_fingerprint / gate_report_ref / revalidation_required / invalidated_by theo từng phase:

## Đang chạy / outcome chưa rõ

| Job/action | Host/target | Process start/lease/tool session | Input/command fingerprint | Heartbeat/output | Outcome/receipt |
|---|---|---|---|---|---|
| NONE nếu đã kiểm không còn | — | — | — | — | — |

Mutation journal: intent; before state; authorized actions; operation/idempotency ID; expected effect; observed receipt hoặc UNKNOWN_OUTCOME; truy vấn read-only để reconcile.

## Decisions/approvals

- IDs còn hiệu lực và scope:
- Câu hỏi chưa giải quyết / proposal cần chủ dự án duyệt:
- Approval không được suy ra từ template:

## Next safe action

- Bước kế tiếp chính xác, dependencies trước bước:
- Command hoặc task phải thực hiện:
- Những việc không cần lặp và evidence cho phép bỏ qua:
- Nếu input đã đổi thì invalidate/reconcile gì:
- Artifact locator/recipe để máy khác phục hồi:

Checkpoint được ghi immutable; STATUS cập nhật cuối theo RESUME_PROTOCOL. Các chỗ trống trong template chỉ được điền bằng dữ kiện đã quan sát; unknown ghi rõ unknown.
