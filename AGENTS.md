<!-- WOLFARI_DSS_MANAGED_BEGIN v1 -->
## Wolfari Travel DSS — hướng dẫn cho công việc FR-DS02/FR-DS04

Chỉ áp dụng mục này khi task liên quan Travel DSS, dữ liệu POI phục vụ DSS hoặc kiểm thử/phát hành module đó. Giữ mọi hướng dẫn khác đang có trong repository.

- Điểm vào: `docs/implementation/travel-dss/README.md`.
- Quyết định sản phẩm: `MASTER_STRATEGY.md` trong thư mục đó. Giai đoạn và tiêu chí: `PHASE_GATES.md`, `phases/`. Quy tắc làm việc: `AGENT_RULES.md`.
- Đầu phiên, sau compaction hoặc khi tiếp nhận việc: đọc `RESUME_PROTOCOL.md`, `state/STATUS.md`, checkpoint mà STATUS trỏ tới, `state/HANDOFF.md` và task hiện tại. Đối chiếu Git, artifacts và kết quả thực trước khi tiếp tục. Không coi chat cũ hoặc một ô DONE là bằng chứng.
- Chỉ làm giai đoạn được người dùng giao. Chia task độc lập cho workers khi hữu ích; integrator là người duy nhất ghi shared state. Giữ scope files/worktree rõ ràng.
- Duy trì checkpoint trước/sau thao tác dài hoặc có effect ngoài process và khi bàn giao. Chưa rõ outcome thì reconcile trước retry; không reset DB, xóa worktree hoặc rebuild toàn dataset để khởi động lại cho dễ.
- Sáu mã vùng: `01,22,31,46,48,79`. Không pilot; không bịa giờ/tọa độ/route; không mất occurrence; giữ dữ liệu ngoài scope. Preview không ghi Plan, Apply giữ quyền/version/TTL/idempotency/transaction.
- Chạy local tests và tạo fixtures trong môi trường cách ly theo task mà không hỏi lại từng lệnh. Không dùng Plan của người dùng để nghiệm thu. Ghi lệnh thực chạy và evidence; NOT_RUN/BLOCKED không phải PASS.
- Giữ root hook ngắn; đọc tài liệu theo task, không nạp lại cả repo trước mỗi edit. Nếu hướng dẫn hiện hành mâu thuẫn, ghi rõ nguồn và chuẩn bị quyết định cụ thể; không tự sửa yêu cầu để bỏ gate.

<!-- WOLFARI_DSS_MANAGED_END -->

[Quy trình Git bắt buộc cho Travel DSS](docs/implementation/travel-dss/GIT_WORKFLOW.md).
