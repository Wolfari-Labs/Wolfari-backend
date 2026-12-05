# Checkpoints bất biến

Chưa có checkpoint execution trong bản cài ban đầu. Integrator tạo checkpoint đầu tiên sau preflight/reconcile, theo `../../templates/CHECKPOINT.md` và `../../RESUME_PROTOCOL.md`.

Đặt tên `CP-<UTC timestamp>-<sequence>.md`, ghi parent ID, không sửa file đã phát hành. STATUS chỉ được trỏ tới file đã ghi hoàn tất và hash đúng. Checkpoint không chứa raw secrets, DB dump hoặc toàn bộ source dataset.

Khi có Git commit chỉ cập nhật state, không tự vô hiệu runtime evidence; xem affected input hashes. Nếu đang có dirty code chưa commit, checkpoint ghi rõ scope/fingerprint và bảo toàn thay đổi.
