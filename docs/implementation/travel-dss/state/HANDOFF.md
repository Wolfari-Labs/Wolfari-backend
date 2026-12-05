# Bàn giao cho phiên tiếp theo

checkpoint_id: NONE — execution chưa khởi tạo.

## Mục tiêu đang được giao

Hoàn thiện FR-DS02/FR-DS04 theo MASTER_STRATEGY trong ba phase. File này ban đầu là hướng dẫn bắt đầu, chưa có implementation results.

## Đã có

- Master đã được chủ dự án chấp thuận, được giữ nguyên trong pack.
- Context và prompt đủ cho P1/P2/P3, quy tắc state/evidence/approval.
- Baseline repo đã được tác giả pack kiểm; source và runtime ở phiên triển khai vẫn phải reconcile.

## Chưa được thực hiện theo pack

G1/G2/G3, jobs dữ liệu mới, implementation mới, tests runtime mới và release. Không diễn giải việc đọc repo/soạn tài liệu thành PASS cho các mục này.

## Next safe action

Khi nhận prompt P1, chạy preflight đọc-only, tìm công việc/dirty changes đang có, ghi checkpoint đầu tiên và bắt đầu task nhỏ nhất còn thiếu. Khi resume, đọc checkpoint được STATUS trỏ tới trước, không dùng phần mặc định này làm kế hoạch mới.

## Bắt buộc điền khi bàn giao thật

Current phase/task; last durable completed step; outputs/evidence; input revisions; current dirty/worktree ownership; running processes/unknown outcomes; blocker; exact next action; những bước không cần lặp và căn cứ; quyết định/approval đang có; vị trí artifacts để máy/agent khác truy cập.
